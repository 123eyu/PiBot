package space.pibot.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.Base64
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Screenshot capture backed by Android `MediaProjection`.
 *
 * Strictly requires the person's explicit runtime consent via `createScreenCaptureIntent()`.
 * Never captures silently: when consent has not been granted or has been revoked by the OS/user,
 * `captureJpegBase64` returns null so the caller falls back to the accessibility tree.
 */
object PhoneScreenCapture {
  private const val MAX_EDGE = 960
  private const val MAX_BASE64_BYTES = 550_000
  private const val FRAME_TIMEOUT_MS = 1_500L

  private val lock = Any()
  private val captureLock = Any()
  @Volatile private var projection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var pendingResult: Triple<Int, Intent, (Boolean) -> Unit>? = null
  private var captureThread: HandlerThread? = null
  private var captureHandler: Handler? = null

  fun hasConsent(): Boolean = projection != null

  fun createConsentIntent(context: Context): Intent? {
    val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
    return manager?.createScreenCaptureIntent()
  }

  fun handleConsentResult(
    context: Context,
    resultCode: Int,
    data: Intent?,
    title: String,
    body: String,
    stopLabel: String,
    onSettled: (Boolean) -> Unit,
  ) {
    if (resultCode != Activity.RESULT_OK || data == null) {
      onSettled(false)
      return
    }
    release(context)
    synchronized(lock) {
      pendingResult = Triple(resultCode, data, onSettled)
    }
    try {
      ContextCompat.startForegroundService(
        context,
        ScreenCaptureService.intent(context, title, body, stopLabel),
      )
    } catch (_: RuntimeException) {
      failPendingConsent()
    }
  }

  internal fun onServiceStarted(serviceContext: Context) {
    val pending = synchronized(lock) {
      val current = pendingResult
      pendingResult = null
      current
    } ?: return
    val (resultCode, data, onSettled) = pending
    val manager =
      serviceContext.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
    if (manager == null) {
      serviceContext.stopService(Intent(serviceContext, ScreenCaptureService::class.java))
      onSettled(false)
      return
    }
    try {
      val mp = manager.getMediaProjection(resultCode, data)
      if (mp == null) {
        serviceContext.stopService(Intent(serviceContext, ScreenCaptureService::class.java))
        onSettled(false)
        return
      }
      val handler = ensureHandler()
      val appCtx = serviceContext.applicationContext
      mp.registerCallback(
        object : MediaProjection.Callback() {
          override fun onStop() {
            release(appCtx)
          }
        },
        handler,
      )
      synchronized(lock) { projection = mp }
      onSettled(true)
    } catch (_: RuntimeException) {
      serviceContext.stopService(Intent(serviceContext, ScreenCaptureService::class.java))
      onSettled(false)
    }
  }

  internal fun failPendingConsent() {
    val pending = synchronized(lock) {
      val current = pendingResult
      pendingResult = null
      current
    }
    pending?.third?.invoke(false)
  }

  fun release(context: Context) {
    val oldDisplay: VirtualDisplay?
    val oldThread: HandlerThread?
    val old = synchronized(lock) {
      oldDisplay = virtualDisplay
      virtualDisplay = null
      oldThread = captureThread
      captureThread = null
      captureHandler = null
      val current = projection
      projection = null
      current
    }
    try {
      oldDisplay?.release()
    } catch (_: RuntimeException) {
      // Display already released.
    }
    try {
      old?.stop()
    } catch (_: RuntimeException) {
      // Projection already stopped by the system.
    }
    try {
      context.stopService(Intent(context, ScreenCaptureService::class.java))
    } catch (_: RuntimeException) {
      // Service already stopped or context tearing down.
    }
    // The projection's callback ran on this thread; nothing else uses it once consent is gone.
    oldThread?.quitSafely()
    failPendingConsent()
  }

  private fun ensureHandler(): Handler {
    synchronized(lock) {
      val existing = captureHandler
      if (existing != null && captureThread?.isAlive == true) return existing
      val thread = HandlerThread("pibot-screen-capture").apply { start() }
      val handler = Handler(thread.looper)
      captureThread = thread
      captureHandler = handler
      return handler
    }
  }

  private fun displaySizeAndDensity(context: Context): Triple<Int, Int, Int> {
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    val density = context.resources.displayMetrics.densityDpi.coerceAtLeast(160)
    if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val bounds = wm.currentWindowMetrics.bounds
      if (bounds.width() > 0 && bounds.height() > 0) {
        return Triple(bounds.width(), bounds.height(), density)
      }
    }
    val metrics = DisplayMetrics()
    @Suppress("DEPRECATION")
    wm?.defaultDisplay?.getRealMetrics(metrics)
    val w = if (metrics.widthPixels > 0) metrics.widthPixels else context.resources.displayMetrics.widthPixels
    val h = if (metrics.heightPixels > 0) metrics.heightPixels else context.resources.displayMetrics.heightPixels
    return Triple(max(w, 1), max(h, 1), density)
  }

  /**
   * Captures one downscaled JPEG frame as base64, or null if consent is absent or revoked.
   *
   * Reuses a single `VirtualDisplay` per `MediaProjection` token (Android 14+ forbids calling
   * `createVirtualDisplay` more than once per consent token) and detaches the surface between
   * captures so no frames are rendered or retained while idle.
   */
  fun captureJpegBase64(context: Context): String? = synchronized(captureLock) {
    val mp = synchronized(lock) { projection } ?: return null
    val (screenW, screenH, density) = displaySizeAndDensity(context)
    val scale = min(1.0, MAX_EDGE.toDouble() / max(screenW, screenH).toDouble())
    val width = max(2, ((screenW * scale).roundToInt() / 2) * 2)
    val height = max(2, ((screenH * scale).roundToInt() / 2) * 2)
    val handler = ensureHandler()

    var reader: ImageReader? = null
    var display: VirtualDisplay? = null
    var bitmap: Bitmap? = null
    try {
      reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
      val latch = CountDownLatch(1)
      val captured = AtomicReference<Bitmap?>(null)
      // Set once this call stopped waiting: a frame that arrives later is closed, not decoded.
      val finished = AtomicBoolean(false)
      reader.setOnImageAvailableListener(
        { ir ->
          val image = try {
            ir.acquireLatestImage()
          } catch (_: RuntimeException) {
            null
          } ?: return@setOnImageAvailableListener
          try {
            if (finished.get() || captured.get() != null) return@setOnImageAvailableListener
            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val rowPadding = rowStride - pixelStride * width
            val paddedWidth = width + if (pixelStride > 0) rowPadding / pixelStride else 0
            val full = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
            full.copyPixelsFromBuffer(buffer)
            val cropped = if (paddedWidth != width) {
              val exact = Bitmap.createBitmap(full, 0, 0, width, height)
              full.recycle()
              exact
            } else {
              full
            }
            if (!captured.compareAndSet(null, cropped)) cropped.recycle()
            // Lost the race with the timeout: nobody will read it, free it now.
            if (finished.get()) captured.getAndSet(null)?.recycle()
            latch.countDown()
          } catch (_: RuntimeException) {
            latch.countDown()
          } finally {
            image.close()
          }
        },
        handler,
      )
      display = synchronized(lock) { virtualDisplay }
      if (display == null) {
        val created = mp.createVirtualDisplay(
          "pibot-capture",
          width,
          height,
          density,
          DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
          reader.surface,
          null,
          handler,
        )
        synchronized(lock) {
          if (projection === mp) {
            virtualDisplay = created
            display = created
          } else {
            created?.release()
            return null
          }
        }
        if (display == null) return null
      } else {
        display?.resize(width, height, density)
        display?.surface = reader.surface
      }
      latch.await(FRAME_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      finished.set(true)
      bitmap = captured.getAndSet(null) ?: return null
      for (quality in intArrayOf(70, 55, 40)) {
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        val encoded = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        if (encoded.length <= MAX_BASE64_BYTES) return encoded
      }
      return null
    } catch (_: SecurityException) {
      // Android 14+ revokes projection tokens on session change; fall back cleanly to tree-only.
      release(context)
      return null
    } catch (_: RuntimeException) {
      return null
    } finally {
      try {
        display?.surface = null
      } catch (_: RuntimeException) {
        // Ignore detach error if projection was revoked concurrently.
      }
      try {
        reader?.close()
      } catch (_: RuntimeException) {
        // Ignore teardown error.
      }
      bitmap?.recycle()
    }
  }
}

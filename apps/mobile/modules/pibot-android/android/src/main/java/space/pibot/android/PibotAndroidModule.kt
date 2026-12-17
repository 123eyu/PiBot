package space.pibot.android

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import java.io.FileInputStream
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import androidx.core.os.BundleCompat
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Narrowed 2026-10-22: SMS verification codes for the computer's Bots.
 *
 * - SMS User Consent API: started per request; when a matching SMS arrives the system shows a
 *   one-message consent sheet and only that message is handed over. No SMS permission.
 * - Optional fallback (READ_SMS, declared only when the config plugin enables it, granted only
 *   when the owner turns the switch on): the inbox of the last 10 minutes at most.
 *
 * Only the extracted code (and the sender's last four digits when known) reaches JavaScript.
 * Message text is never stored, logged or returned. Error codes match the phone-data contract.
 */
class PibotAndroidModule : Module() {
  private class Wait(
    val promise: Promise,
    val hint: String?,
    val receiver: BroadcastReceiver,
    val timeout: Runnable,
  ) {
    var consent: Intent? = null
  }

  private val main = Handler(Looper.getMainLooper())
  /**
   * Phone-control reads and steps block for up to ~30 s (a wait, gestures, a screenshot). They
   * run here, never on Expo's shared queue, so other native calls (and cancel) are not held up.
   */
  private val control: ExecutorService = Executors.newSingleThreadExecutor { task ->
    Thread(task, "pibot-phone-control").apply { isDaemon = true }
  }
  private var wait: Wait? = null
  private var screenCapturePromise: Promise? = null
  private var screenCaptureMeta: Triple<String, String, String>? = null

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("phone_offline")

  override fun definition() = ModuleDefinition {
    Name("PibotAndroid")
    Events("linkTick", "phoneControlStopped", "phoneControlPaused", "phoneControlServiceConnected")
    AsyncFunction("sha256File") { uri: String ->
      val path = Uri.parse(uri).path ?: throw IllegalArgumentException("update_file_invalid")
      val digest = MessageDigest.getInstance("SHA-256")
      FileInputStream(java.io.File(path)).use { input ->
        val buffer = ByteArray(1024 * 1024)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          digest.update(buffer, 0, count)
        }
      }
      digest.digest().joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
    }.runOnQueue(Queues.DEFAULT)
    AsyncFunction("installApk") { uri: String ->
      val ctx = context
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.packageManager.canRequestPackageInstalls()) {
        "unknown_sources"
      } else {
        val source = Uri.parse(uri)
        val path = source.path ?: throw IllegalArgumentException("update_file_invalid")
        val content = FileProvider.getUriForFile(ctx, "${ctx.packageName}.pibot.files", java.io.File(path))
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(content, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(intent)
        "started"
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("openInstallSettings") {
      val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }.runOnQueue(Queues.MAIN)
    OnCreate {
      RemoteLinkService.onTick = { sendEvent("linkTick", emptyMap<String, Any>()) }
      PibotAccessibilityService.onStoppedByUser = { reason ->
        sendEvent("phoneControlStopped", mapOf("reason" to reason))
      }
      PibotAccessibilityService.onPausedByUser = { paused ->
        sendEvent("phoneControlPaused", mapOf("paused" to paused))
      }
      PibotAccessibilityService.onServiceConnectedListener = {
        sendEvent("phoneControlServiceConnected", emptyMap<String, Any>())
      }
    }
    AsyncFunction("readPagePermission") { kind: String -> PhoneReadPages.permission(context, kind) }
    AsyncFunction("beginPhonePage") { PhoneReadPages.begin() }
    AsyncFunction("cancelPhonePage") { id: String -> PhoneReadPages.cancel(id) }.runOnQueue(Queues.MAIN)
    AsyncFunction("readPhonePage") { requestId: String, kind: String, beforeTime: Double, beforeId: String, limit: Int ->
      PhoneReadPages.read(context, requestId, kind, beforeTime.toLong(), beforeId, limit)
    }
    AsyncFunction("requestCallHistory") { promise: Promise ->
      Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.READ_CALL_LOG)
    }
    AsyncFunction("openNotificationAccess") {
      openSystemPage(Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS"))
    }.runOnQueue(Queues.MAIN)

    // Phone control (Accessibility Service + Accessibility screenshots on Android 11+, MediaProjection on Android 10).
    AsyncFunction("phoneControlStatus") {
      val ctx = context
      val supported = isAccessibilityServiceDeclared(ctx)
      val a11yShot = PhoneScreenCapture.supportsAccessibilityScreenshot()
      val enabled = PibotAccessibilityService.isConnected()
      mapOf(
        "supported" to supported,
        "accessibilityEnabled" to enabled,
        "accessibilityScreenshot" to a11yShot,
        "screenCaptureGranted" to (if (a11yShot) enabled else PhoneScreenCapture.hasConsent()),
        "operating" to PibotAccessibilityService.isOperating(),
        "restrictedSettings" to (if (enabled) "none" else restrictedSettings(ctx)),
      )
    }
    // App info, where Android 13+ keeps "Allow restricted settings" for apps installed from a file.
    AsyncFunction("openAppDetails") {
      openSystemPage(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("openAccessibilitySettings") {
      openSystemPage(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("disableAccessibilityService") { hint: String?, page: String? ->
      PibotAccessibilityService.disableSelfNow(hint, page)
      PhoneScreenCapture.release(context)
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("requestScreenCapture") { title: String, body: String, stopLabel: String, promise: Promise ->
      if (!isAccessibilityServiceDeclared(context)) {
        promise.resolve(mapOf("granted" to false))
        return@AsyncFunction
      }
      if (PhoneScreenCapture.supportsAccessibilityScreenshot()) {
        promise.resolve(mapOf("granted" to PibotAccessibilityService.isConnected()))
        return@AsyncFunction
      }
      if (PhoneScreenCapture.hasConsent()) {
        promise.resolve(mapOf("granted" to true))
        return@AsyncFunction
      }
      val activity = appContext.currentActivity
      val intent = PhoneScreenCapture.createConsentIntent(context)
      if (activity == null || intent == null) {
        promise.resolve(mapOf("granted" to false))
        return@AsyncFunction
      }
      screenCapturePromise?.resolve(mapOf("granted" to false))
      screenCapturePromise = promise
      screenCaptureMeta = Triple(title, body, stopLabel)
      try {
        activity.startActivityForResult(intent, SCREEN_CAPTURE_REQUEST)
      } catch (_: RuntimeException) {
        screenCapturePromise = null
        screenCaptureMeta = null
        promise.resolve(mapOf("granted" to false))
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopScreenCapture") {
      PhoneScreenCapture.release(context)
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("phoneControlScreen") { wantScreenshot: Boolean, run: String, bannerLabel: String, stopLabel: String, promise: Promise ->
      onControlThread(promise) { service -> service.readScreen(wantScreenshot, run, bannerLabel, stopLabel) }
    }
    AsyncFunction("phoneControlAct") { stepJson: String, run: String, bannerLabel: String, stopLabel: String, promise: Promise ->
      onControlThread(promise) { service -> service.performAct(stepJson, run, bannerLabel, stopLabel) }
    }
    AsyncFunction("phoneControlStop") { reason: String ->
      PibotAccessibilityService.stopOperating(reason)
      Unit
    }.runOnQueue(Queues.MAIN)
    // On MAIN, not behind the step it cancels; the step checks the flag between its parts.
    AsyncFunction("cancelPhoneControl") {
      PibotAccessibilityService.cancelActive()
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setPhoneControlPauseLabels") { pausedLabel: String, continueLabel: String ->
      PibotAccessibilityService.setPauseLabels(pausedLabel, continueLabel)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("resumePhoneControl") {
      PibotAccessibilityService.resume()
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("phoneControlShowApproval") { url: String ->
      PibotAccessibilityService.showApproval(url)
    }.runOnQueue(Queues.MAIN)

    // Remote-control link (added 2026-11-11): see RemoteLinkService.
    AsyncFunction("startLinkService") { title: String, body: String, channel: String ->
      try {
        ContextCompat.startForegroundService(context, RemoteLinkService.intent(context, title, body, channel))
        true
      } catch (_: RuntimeException) {
        // Android 12+ refuses a start from the background; the caller keeps the background grace.
        false
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("updateLinkService") { title: String, body: String, channel: String ->
      RemoteLinkService.update(context, title, body, channel)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopLinkService") {
      context.stopService(Intent(context, RemoteLinkService::class.java))
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("googleServicesAvailable") {
      GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
    }
    AsyncFunction("linkServiceRunning") { RemoteLinkService.running }
    // Any VPN network, also one that is not the default (a Clash-style TUN under Wi-Fi): expo-network
    // reports such a phone as plain Wi-Fi, so the LAN direct failure got no VPN hint.
    AsyncFunction("vpnActive") {
      val cm = context.getSystemService(ConnectivityManager::class.java)
      @Suppress("DEPRECATION")
      cm?.allNetworks?.any {
        cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
      } == true
    }
    // "Restricted" battery (background restriction) freezes the app as soon as it leaves the
    // screen; "optimized" lets Doze and vendor sleep lists cut it later.
    AsyncFunction("backgroundLimits") {
      val ctx = context
      val restricted =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
          ctx.getSystemService(ActivityManager::class.java)?.isBackgroundRestricted == true
      val optimized =
        ctx.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(ctx.packageName) == false
      mapOf("restricted" to restricted, "optimized" to optimized)
    }
    // App details, where the battery choice lives (Unrestricted / Optimized / Restricted). Not
    // ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS: it needs a permission Google Play restricts.
    AsyncFunction("openBatterySettings") {
      val ctx = context
      val details =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null))
      val list = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
      // resolveActivity is subject to package visibility; just try the details page first.
      try {
        openSystemPage(details)
      } catch (_: android.content.ActivityNotFoundException) {
        openSystemPage(list)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("smsCapabilities") {
      val ctx = context
      val consent =
        GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(ctx) ==
          ConnectionResult.SUCCESS
      val readSms =
        when {
          !declaresReadSms(ctx) -> "undeclared"
          ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_SMS) ==
            PackageManager.PERMISSION_GRANTED -> "granted"
          else -> "denied"
        }
      mapOf("consent" to consent, "readSms" to readSms)
    }

    // Shows the system permission prompt; resolves with Expo's permission response.
    AsyncFunction("requestReadSms") { promise: Promise ->
      if (!declaresReadSms(context)) {
        promise.reject("unsupported_platform", "unsupported_platform", null)
        return@AsyncFunction
      }
      Permissions.askForPermissionsWithPermissionsManager(
        appContext.permissions,
        promise,
        Manifest.permission.READ_SMS,
      )
    }

    AsyncFunction("waitForConsentCode") { senderHint: String?, waitMs: Int, promise: Promise ->
      if (wait != null) {
        promise.reject("phone_busy", "phone_busy", null)
        return@AsyncFunction
      }
      // JS already validated the requested wait; it passes the remaining budget after setup.
      startConsent(senderHint, waitMs.coerceIn(1, 300_000).toLong(), promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelConsentCode") { finish(null, "phone_sms_timeout") }.runOnQueue(Queues.MAIN)

    // A code that arrived just before the Bot asked: the default SMS app's notifications since
    // `sinceMs` (at most 10 minutes). Needs notification access; only the code leaves this call.
    AsyncFunction("recentNotificationCode") { senderHint: String?, sinceMs: Double ->
      SmsCodes.fromNotifications(
        context,
        senderHint,
        maxOf(sinceMs.toLong(), System.currentTimeMillis() - 10 * 60_000L),
      )
    }

    // Fallback scan: newest code since `sinceMs` (the JS side never asks beyond 10 minutes).
    AsyncFunction("readRecentCode") { senderHint: String?, sinceMs: Double ->
      readRecent(senderHint, maxOf(sinceMs.toLong(), System.currentTimeMillis() - 10 * 60_000L))
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode == SCREEN_CAPTURE_REQUEST) {
        val pending = screenCapturePromise ?: return@OnActivityResult
        val meta = screenCaptureMeta
        screenCapturePromise = null
        screenCaptureMeta = null
        val ctx = appContext.reactContext
        if (ctx == null || meta == null) {
          pending.resolve(mapOf("granted" to false))
          return@OnActivityResult
        }
        PhoneScreenCapture.handleConsentResult(
          ctx,
          payload.resultCode,
          payload.data,
          meta.first,
          meta.second,
          meta.third,
        ) { granted ->
          pending.resolve(mapOf("granted" to granted))
        }
        return@OnActivityResult
      }
      if (payload.requestCode != CONSENT_REQUEST) return@OnActivityResult
      val current = wait ?: return@OnActivityResult
      if (payload.resultCode != Activity.RESULT_OK) {
        finish(null, "phone_consent_denied")
        return@OnActivityResult
      }
      val code = SmsCodes.extract(payload.data?.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE))
      if (code == null) {
        // The allowed message held no code (another SMS from the same sender): listen again.
        current.consent = null
        SmsRetriever.getClient(context).startSmsUserConsent(SmsCodes.phoneHint(current.hint))
        return@OnActivityResult
      }
      finish(
        mapOf(
          "code" to code,
          "senderLast4" to SmsCodes.last4(SmsCodes.phoneHint(current.hint)),
        ),
        null,
      )
    }

    // The consent sheet could not open while the app was in the background: open it on return.
    OnActivityEntersForeground { main.post { wait?.consent?.let { launch(it) } } }

    OnDestroy {
      RemoteLinkService.onTick = null
      PibotAccessibilityService.onStoppedByUser = null
      PibotAccessibilityService.onPausedByUser = null
      PibotAccessibilityService.onServiceConnectedListener = null
      PibotAccessibilityService.stopOperating("done")
      // The step in flight sees the cancel and returns; nothing new is accepted.
      control.shutdown()
      screenCapturePromise?.resolve(mapOf("granted" to false))
      screenCapturePromise = null
      screenCaptureMeta = null
      appContext.reactContext?.let { PhoneScreenCapture.release(it) }
      PhoneReadPages.dispose()
      main.post { finish(null, "phone_offline") }
      // The JS link that the service kept alive is gone with this context.
      appContext.reactContext?.let { it.stopService(Intent(it, RemoteLinkService::class.java)) }
    }
  }

  /** Runs one phone-control call on the control thread and settles its promise exactly once. */
  private fun onControlThread(promise: Promise, work: (PibotAccessibilityService) -> Map<String, Any?>) {
    val task = Runnable {
      val service = PibotAccessibilityService.instance
      if (service == null) {
        promise.reject("phone_accessibility_off", "phone_accessibility_off", null)
        return@Runnable
      }
      try {
        promise.resolve(work(service))
      } catch (error: IllegalStateException) {
        // Our own codes (phone_stopped, phone_touched, …) pass; anything else is generic.
        val code = error.message?.takeIf { CONTROL_CODE.matches(it) } ?: "phone_failed"
        promise.reject(code, code, null)
      } catch (_: Exception) {
        // A malformed step (JSONException) or a system error: never crash the control thread.
        promise.reject("phone_failed", "phone_failed", null)
      }
    }
    try {
      control.execute(task)
    } catch (_: RejectedExecutionException) {
      promise.reject("phone_offline", "phone_offline", null)
    }
  }

  private fun declaresReadSms(ctx: Context): Boolean =
    appContext.permissions?.isPermissionPresentInManifest(Manifest.permission.READ_SMS)
      ?: false

  private fun isAccessibilityServiceDeclared(ctx: Context): Boolean {
    return try {
      val component = android.content.ComponentName(ctx, PibotAccessibilityService::class.java)
      ctx.packageManager.getServiceInfo(component, 0) != null
    } catch (_: PackageManager.NameNotFoundException) {
      false
    } catch (_: RuntimeException) {
      false
    }
  }

  /**
   * Opens a page of the system Settings on top of Pi Bot, so Back returns here. In a task of its own
   * Android may bring an older Settings page back to the front instead of opening the one asked for.
   */
  private fun openSystemPage(page: Intent) {
    val activity = appContext.currentActivity
    if (activity != null) activity.startActivity(page)
    else context.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
  }

  /**
   * Whether Android may refuse to turn the accessibility service on ("Restricted setting"). The real
   * flag is a hidden app-op that apps cannot read, so this goes by how Pi Bot was installed:
   * "likely" from a file or an unknown source, "unlikely" from a store, "none" before Android 13.
   */
  private fun restrictedSettings(ctx: Context): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return "none"
    return try {
      val source = ctx.packageManager.getInstallSourceInfo(ctx.packageName)
      val store =
        source.packageSource == PackageInstaller.PACKAGE_SOURCE_STORE ||
          source.installingPackageName == "com.android.vending"
      if (store) "unlikely" else "likely"
    } catch (_: PackageManager.NameNotFoundException) {
      "likely"
    }
  }

  private fun startConsent(hint: String?, waitMs: Long, promise: Promise) {
    val deadline = SystemClock.uptimeMillis() + waitMs
    val ctx = context
    val receiver =
      object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
          if (intent.action != SmsRetriever.SMS_RETRIEVED_ACTION) return
          val extras = intent.extras ?: return
          val status = BundleCompat.getParcelable(extras, SmsRetriever.EXTRA_STATUS, Status::class.java)
          when (status?.statusCode) {
            CommonStatusCodes.SUCCESS -> {
              val consent =
                BundleCompat.getParcelable(extras, SmsRetriever.EXTRA_CONSENT_INTENT, Intent::class.java)
                  ?: return
              // Intent redirection guard: only Google Play services' own sheet, no URI grants.
              val target = consent.resolveActivity(c.packageManager)
              val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
              if (target?.packageName != "com.google.android.gms" || (consent.flags and grants) != 0) return
              wait?.consent = consent
              launch(consent)
            }
            CommonStatusCodes.TIMEOUT -> finish(null, "phone_sms_timeout")
          }
        }
      }
    val timeout = Runnable { finish(null, "phone_sms_timeout") }
    wait = Wait(promise, hint, receiver, timeout)
    ContextCompat.registerReceiver(
      ctx,
      receiver,
      IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION),
      SmsRetriever.SEND_PERMISSION,
      null,
      ContextCompat.RECEIVER_EXPORTED,
    )
    main.postAtTime(timeout, deadline)
    SmsRetriever.getClient(ctx)
      .startSmsUserConsent(SmsCodes.phoneHint(hint))
      .addOnFailureListener { main.post { finish(null, "unsupported_platform") } }
  }

  private fun launch(consent: Intent) {
    val activity = appContext.currentActivity ?: return
    try {
      activity.startActivityForResult(consent, CONSENT_REQUEST)
      wait?.consent = null
    } catch (_: Exception) {
      // Kept in `wait.consent`; OnActivityEntersForeground tries again.
    }
  }

  /** Settles the current wait exactly once and releases its receiver and timer. */
  private fun finish(result: Map<String, Any?>?, error: String?) {
    val current = wait ?: return
    wait = null
    main.removeCallbacks(current.timeout)
    try {
      context.unregisterReceiver(current.receiver)
    } catch (_: Exception) {
      // Already unregistered with the context being torn down; nothing else holds it.
    }
    if (result != null) current.promise.resolve(result)
    else current.promise.reject(error ?: "phone_failed", error ?: "phone_failed", null)
  }

  private fun readRecent(hint: String?, since: Long): Map<String, Any?>? {
    val ctx = context
    if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_SMS) !=
      PackageManager.PERMISSION_GRANTED
    ) throw IllegalStateException("phone_permission_denied")
    ctx.contentResolver
      .query(
        Uri.parse("content://sms/inbox"),
        arrayOf("address", "body", "date"),
        "date >= ?",
        arrayOf(since.toString()),
        "date DESC",
      )
      ?.use { cursor ->
        var seen = 0
        while (cursor.moveToNext() && seen++ < 30) {
          val address = cursor.getString(0)
          val body = cursor.getString(1) ?: continue
          if (!SmsCodes.matches(hint, address, body)) continue
          val code = SmsCodes.extract(body) ?: continue
          return mapOf("code" to code, "senderLast4" to SmsCodes.last4(address))
        }
      }
    return null
  }

  private companion object {
    const val CONSENT_REQUEST = 0x5d1c
    const val SCREEN_CAPTURE_REQUEST = 0x5d1d
    val CONTROL_CODE = Regex("^phone_[a-z_]{2,40}$")
  }
}

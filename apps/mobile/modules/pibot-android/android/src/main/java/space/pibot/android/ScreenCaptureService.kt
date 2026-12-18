package space.pibot.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Foreground service of type `mediaProjection` (required on Android 14+ before acquiring a
 * `MediaProjection` token). Runs ONLY while the user has explicitly granted runtime screenshot
 * consent for Bot phone control, and stops immediately when consent is revoked or released.
 */
class ScreenCaptureService : Service() {
  companion object {
    const val CHANNEL = "phone_screen_capture"
    const val ACTION_STOP = "space.pibot.android.STOP_SCREEN_CAPTURE"
    private const val NOTIFICATION_ID = 0x5b08
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_BODY = "body"
    private const val EXTRA_STOP_LABEL = "stopLabel"
    @Volatile var running = false
      private set

    fun intent(context: Context, title: String, body: String, stopLabel: String): Intent =
      Intent(context, ScreenCaptureService::class.java)
        .putExtra(EXTRA_TITLE, title)
        .putExtra(EXTRA_BODY, body)
        .putExtra(EXTRA_STOP_LABEL, stopLabel)

    private fun ensureChannel(context: Context, name: String) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val channel = NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_LOW)
      channel.setShowBadge(false)
      context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    private fun buildNotification(
      context: Context,
      title: String,
      body: String,
      stopLabel: String,
    ): Notification {
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      val openIntent = launch?.let {
        PendingIntent.getActivity(
          context,
          1,
          it.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
          PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
      }
      val stopIntent = PendingIntent.getService(
        context,
        2,
        Intent(context, ScreenCaptureService::class.java).setAction(ACTION_STOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
      return NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(context.applicationInfo.icon)
        .setContentTitle(title)
        .setContentText(body)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .addAction(0, stopLabel, stopIntent)
        .apply { if (openIntent != null) setContentIntent(openIntent) }
        .build()
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent == null || intent.action == ACTION_STOP) {
      PhoneScreenCapture.release(this)
      stopSelf()
      return START_NOT_STICKY
    }
    val title = intent.getStringExtra(EXTRA_TITLE) ?: getString(R.string.pibot_screen_capture_title)
    val body = intent.getStringExtra(EXTRA_BODY) ?: getString(R.string.pibot_screen_capture_body)
    val stopLabel = intent.getStringExtra(EXTRA_STOP_LABEL) ?: getString(R.string.pibot_stop_label)
    ensureChannel(this, title)
    val type =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
      else 0
    try {
      ServiceCompat.startForeground(
        this,
        NOTIFICATION_ID,
        buildNotification(this, title, body, stopLabel),
        type,
      )
      running = true
      PhoneScreenCapture.onServiceStarted(this)
    } catch (_: RuntimeException) {
      running = false
      PhoneScreenCapture.failPendingConsent()
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    running = false
    super.onDestroy()
  }
}

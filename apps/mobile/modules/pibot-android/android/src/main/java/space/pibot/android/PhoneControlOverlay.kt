package space.pibot.android

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Visible floating banner shown over all apps while a Bot is actively operating the phone.
 *
 * Uses `TYPE_ACCESSIBILITY_OVERLAY` (owned by `PibotAccessibilityService`, so no
 * `SYSTEM_ALERT_WINDOW` permission is needed). Always includes a one-tap Stop button that
 * immediately stops the Bot and notifies the host.
 */
class PhoneControlOverlay(private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
  private var rootView: View? = null
  private var titleView: TextView? = null
  private var stopButtonView: TextView? = null
  private var onStopCallback: (() -> Unit)? = null
  @Volatile private var currentStopLabel: String? = null

  private fun dp(value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()

  private fun isNightMode(): Boolean =
    (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
      Configuration.UI_MODE_NIGHT_YES

  fun isShowing(): Boolean = rootView != null

  /** True when an accessibility click event came from this overlay's Stop button. */
  fun isStopEvent(event: AccessibilityEvent): Boolean {
    val label = currentStopLabel ?: return false
    if (event.packageName?.toString() != context.packageName) return false
    if (event.contentDescription?.toString() == label) return true
    return event.text.any { it?.toString() == label }
  }

  fun show(label: String, stopLabel: String, onStop: () -> Unit) {
    currentStopLabel = stopLabel
    main.post {
      onStopCallback = onStop
      val existingTitle = titleView
      val existingStop = stopButtonView
      if (rootView != null && existingTitle != null && existingStop != null) {
        existingTitle.text = label
        existingStop.text = stopLabel
        existingStop.contentDescription = stopLabel
        return@post
      }
      val manager = wm ?: return@post
      val dark = isNightMode()

      val container = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(14f), dp(8f), dp(10f), dp(8f))
        background = GradientDrawable().apply {
          shape = GradientDrawable.RECTANGLE
          cornerRadius = dp(24f).toFloat()
          setColor(if (dark) Color.parseColor("#EE1E2028") else Color.parseColor("#F5FFFFFF"))
          setStroke(dp(1f), if (dark) Color.parseColor("#44FFFFFF") else Color.parseColor("#22000000"))
        }
        elevation = dp(6f).toFloat()
        contentDescription = label
      }

      val dot = View(context).apply {
        background = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(Color.parseColor("#9159FE"))
        }
      }
      val dotParams = LinearLayout.LayoutParams(dp(8f), dp(8f)).apply {
        marginEnd = dp(8f)
      }
      container.addView(dot, dotParams)

      val title = TextView(context).apply {
        text = label
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        setTextColor(if (dark) Color.parseColor("#F5F6FA") else Color.parseColor("#18191F"))
        maxLines = 1
      }
      val titleParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply {
        marginEnd = dp(12f)
      }
      container.addView(title, titleParams)

      val stopBtn = TextView(context).apply {
        text = stopLabel
        contentDescription = stopLabel
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        setTextColor(Color.WHITE)
        setPadding(dp(12f), dp(5f), dp(12f), dp(5f))
        isClickable = true
        isFocusable = false
        background = GradientDrawable().apply {
          shape = GradientDrawable.RECTANGLE
          cornerRadius = dp(16f).toFloat()
          setColor(Color.parseColor("#E5484D"))
        }
        setOnClickListener {
          onStopCallback?.invoke()
        }
      }
      container.addView(
        stopBtn,
        LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT,
          LinearLayout.LayoutParams.WRAP_CONTENT,
        ),
      )

      val params = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
          WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
          WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
      ).apply {
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        y = dp(42f)
      }

      try {
        manager.addView(container, params)
        rootView = container
        titleView = title
        stopButtonView = stopBtn
      } catch (_: RuntimeException) {
        // Window token may be unavailable if the accessibility service is tearing down.
        rootView = null
        titleView = null
        stopButtonView = null
      }
    }
  }

  fun hide() {
    currentStopLabel = null
    main.post {
      val view = rootView ?: return@post
      rootView = null
      titleView = null
      stopButtonView = null
      onStopCallback = null
      try {
        wm?.removeViewImmediate(view)
      } catch (_: RuntimeException) {
        // Already detached when the service window closed.
      }
    }
  }
}

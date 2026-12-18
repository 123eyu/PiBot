package space.pibot.android

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat

/**
 * Visible floating banner shown over all apps while a Bot is actively operating the phone.
 *
 * Uses `TYPE_ACCESSIBILITY_OVERLAY` (owned by `PibotAccessibilityService`, so no
 * `SYSTEM_ALERT_WINDOW` permission is needed). Always includes a one-tap Stop button that
 * immediately stops the Bot and notifies the host. It also watches touches outside itself, so a
 * swipe or scroll by the person (which fires no click event) counts as taking over. Colours come
 * from `pibot_colors.xml` (light) and `values-night` (dark).
 */
class PhoneControlOverlay(private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
  private var rootView: View? = null
  private var titleView: TextView? = null
  private var stopButtonView: TextView? = null
  private var continueButtonView: TextView? = null
  private var onContinueCallback: (() -> Unit)? = null
  private var onStopCallback: (() -> Unit)? = null
  private var onOutsideCallback: (() -> Unit)? = null
  private var layout: WindowManager.LayoutParams? = null
  /** Where the bar is on the screen, for steps that would land on it. */
  @Volatile private var area: Rect? = null
  @Volatile private var currentStopLabel: String? = null

  private fun dp(value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, context.resources.displayMetrics).toInt()

  private fun color(id: Int): Int = ContextCompat.getColor(context, id)

  fun covers(x: Float, y: Float): Boolean = area?.contains(x.toInt(), y.toInt()) == true

  /** Lets a Bot's own touch through to the app under the bar; the person's Stop is back right after. */
  fun setPassThrough(on: Boolean) {
    main.post {
      val view = rootView ?: return@post
      val params = layout ?: return@post
      val flag = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
      params.flags = if (on) params.flags or flag else params.flags and flag.inv()
      try {
        wm?.updateViewLayout(view, params)
      } catch (_: RuntimeException) {
        // The bar was removed meanwhile; nothing is in the way.
      }
    }
  }

  fun isShowing(): Boolean = rootView != null

  /** True when an accessibility click event came from this overlay's Stop button. */
  fun isStopEvent(event: AccessibilityEvent): Boolean {
    val label = currentStopLabel ?: return false
    if (event.packageName?.toString() != context.packageName) return false
    if (event.contentDescription?.toString() == label) return true
    return event.text.any { it?.toString() == label }
  }

  /**
   * The same bar while the person uses the phone: Continue hands it back to the Bot, Stop ends the
   * run. Touches elsewhere mean nothing now, and the screen may turn off as usual.
   */
  fun showPaused(
    label: String,
    continueLabel: String,
    stopLabel: String,
    onContinue: () -> Unit,
    onStop: () -> Unit,
  ) {
    show(label, stopLabel, onStop, onOutsideTouch = {})
    main.post {
      val button = continueButtonView ?: return@post
      onContinueCallback = onContinue
      button.text = continueLabel
      button.contentDescription = continueLabel
      button.visibility = View.VISIBLE
      keepScreenOn(false)
    }
  }

  private fun keepScreenOn(on: Boolean) {
    val view = rootView ?: return
    val params = layout ?: return
    val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
    val next = if (on) params.flags or flag else params.flags and flag.inv()
    if (next == params.flags) return
    params.flags = next
    try {
      wm?.updateViewLayout(view, params)
    } catch (_: RuntimeException) {
      // The bar was removed meanwhile.
    }
  }

  @SuppressLint("ClickableViewAccessibility")
  fun show(label: String, stopLabel: String, onStop: () -> Unit, onOutsideTouch: () -> Unit) {
    currentStopLabel = stopLabel
    main.post {
      onStopCallback = onStop
      onOutsideCallback = onOutsideTouch
      val existingTitle = titleView
      val existingStop = stopButtonView
      if (rootView != null && existingTitle != null && existingStop != null) {
        existingTitle.text = label
        existingStop.text = stopLabel
        existingStop.contentDescription = stopLabel
        continueButtonView?.visibility = View.GONE
        onContinueCallback = null
        keepScreenOn(true)
        return@post
      }
      val manager = wm ?: return@post

      val container = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(14f), dp(8f), dp(10f), dp(8f))
        background = GradientDrawable().apply {
          shape = GradientDrawable.RECTANGLE
          cornerRadius = dp(24f).toFloat()
          setColor(color(R.color.pibot_overlay_background))
          setStroke(dp(1f), color(R.color.pibot_overlay_stroke))
        }
        elevation = dp(6f).toFloat()
        contentDescription = label
        // ACTION_OUTSIDE: the person touched the screen somewhere else (tap, swipe, scroll).
        setOnTouchListener { _, motion ->
          if (motion.actionMasked == MotionEvent.ACTION_OUTSIDE) onOutsideCallback?.invoke()
          false
        }
      }

      val dot = View(context).apply {
        background = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(color(R.color.pibot_overlay_accent))
        }
      }
      val dotParams = LinearLayout.LayoutParams(dp(8f), dp(8f)).apply {
        marginEnd = dp(8f)
      }
      container.addView(dot, dotParams)

      val title = TextView(context).apply {
        text = label
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        setTextColor(color(R.color.pibot_overlay_text))
        maxLines = 1
      }
      val titleParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply {
        marginEnd = dp(12f)
      }
      container.addView(title, titleParams)

      val continueBtn = TextView(context).apply {
        visibility = View.GONE
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        setTextColor(color(R.color.pibot_overlay_stop_text))
        setPadding(dp(12f), dp(5f), dp(12f), dp(5f))
        isClickable = true
        isFocusable = false
        background = GradientDrawable().apply {
          shape = GradientDrawable.RECTANGLE
          cornerRadius = dp(16f).toFloat()
          setColor(color(R.color.pibot_overlay_accent))
        }
        setOnClickListener {
          onContinueCallback?.invoke()
        }
      }
      container.addView(
        continueBtn,
        LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.WRAP_CONTENT,
          LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply {
          marginEnd = dp(8f)
        },
      )

      val stopBtn = TextView(context).apply {
        text = stopLabel
        contentDescription = stopLabel
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        setTextColor(color(R.color.pibot_overlay_stop_text))
        setPadding(dp(12f), dp(5f), dp(12f), dp(5f))
        isClickable = true
        isFocusable = false
        background = GradientDrawable().apply {
          shape = GradientDrawable.RECTANGLE
          cornerRadius = dp(16f).toFloat()
          setColor(color(R.color.pibot_overlay_stop_background))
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
          WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
          // The screen must not go dark and lock in the middle of the work.
          WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
          WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
      ).apply {
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        y = dp(42f)
      }

      try {
        manager.addView(container, params)
        rootView = container
        layout = params
        container.addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
          val at = IntArray(2)
          view.getLocationOnScreen(at)
          area = Rect(at[0], at[1], at[0] + view.width, at[1] + view.height)
        }
        titleView = title
        stopButtonView = stopBtn
        continueButtonView = continueBtn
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
      layout = null
      area = null
      titleView = null
      stopButtonView = null
      continueButtonView = null
      onContinueCallback = null
      onStopCallback = null
      onOutsideCallback = null
      try {
        wm?.removeViewImmediate(view)
      } catch (_: RuntimeException) {
        // Already detached when the service window closed.
      }
    }
  }
}

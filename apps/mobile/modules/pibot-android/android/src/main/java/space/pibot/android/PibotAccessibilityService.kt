package space.pibot.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Path
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Android Accessibility Service for Pi Bot phone control.
 *
 * - Idle footprint: when not actively operating, `eventTypes = 0` so no background events are
 *   observed; turning off the phone-side switch calls `disableSelf()`.
 * - While operating: displays the visible floating banner with a one-tap Stop button
 *   (`PhoneControlOverlay`) and listens for user touch takeover (`TYPE_TOUCH_INTERACTION_START`).
 * - Defense in depth: independently blocks banking, wallet, payment and password-manager apps,
 *   and refuses typing into password / secret fields (never uses the clipboard).
 */
class PibotAccessibilityService : AccessibilityService() {
  private val main = Handler(Looper.getMainLooper())
  private var overlay: PhoneControlOverlay? = null
  @Volatile private var operating = false
  @Volatile private var dispatchingGesture = false
  @Volatile private var lastBotActionAt = 0L
  @Volatile private var stoppedReason: String? = null
  @Volatile private var stoppedAt = 0L
  @Volatile private var lastSnapshot: ScreenSnapshot? = null
  private val cancelCurrent = AtomicBoolean(false)

  private val idleHideRunnable = Runnable {
    endOperating()
  }

  companion object {
    private const val IDLE_BANNER_MS = 25_000L
    private const val TOUCH_GRACE_MS = 750L
    private const val STOP_LATCH_MS = 5_000L

    @Volatile var instance: PibotAccessibilityService? = null
      private set

    @Volatile var onStoppedByUser: ((String) -> Unit)? = null

    fun isConnected(): Boolean = instance != null

    fun isOperating(): Boolean = instance?.operating == true

    fun cancelActive() {
      instance?.cancelCurrent?.set(true)
    }

    fun stopOperating(reason: String) {
      instance?.let { service ->
        service.cancelCurrent.set(true)
        service.endOperating()
        if (reason == "user_stop" || reason == "user_touch") {
          service.stoppedReason = reason
          service.stoppedAt = SystemClock.uptimeMillis()
        }
      }
    }

    fun disableSelfNow() {
      val service = instance ?: return
      service.cancelCurrent.set(true)
      service.endOperating()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        try {
          service.disableSelf()
        } catch (_: RuntimeException) {
          // Service may already be disconnecting.
        }
      }
    }
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    instance = this
    overlay = PhoneControlOverlay(this)
    setEventListening(false)
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (!operating || event == null) return
    when (event.eventType) {
      AccessibilityEvent.TYPE_TOUCH_INTERACTION_START,
      AccessibilityEvent.TYPE_VIEW_CLICKED,
      AccessibilityEvent.TYPE_VIEW_LONG_CLICKED -> {
        if (overlay?.isStopEvent(event) == true) return
        val now = SystemClock.uptimeMillis()
        if (!dispatchingGesture && now - lastBotActionAt > TOUCH_GRACE_MS) {
          stopByUser("user_touch")
        }
      }
      AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> {
        val pkg = event.packageName?.toString()
        if (!pkg.isNullOrEmpty() && pkg != packageName) {
          val label = PhoneScreenReader.appLabel(this, pkg)
          if (PhoneControlGuard.isBlockedApp(pkg, label)) {
            cancelCurrent.set(true)
          }
        }
      }
    }
  }

  override fun onInterrupt() {
    cancelCurrent.set(true)
  }

  override fun onUnbind(intent: Intent?): Boolean {
    cleanup()
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    cleanup()
    super.onDestroy()
  }

  private fun cleanup() {
    cancelCurrent.set(true)
    main.removeCallbacks(idleHideRunnable)
    operating = false
    overlay?.hide()
    overlay = null
    lastSnapshot = null
    if (instance === this) instance = null
  }

  private fun setEventListening(active: Boolean) {
    main.post {
      try {
        val info = serviceInfo ?: AccessibilityServiceInfo()
        info.eventTypes = if (active) {
          AccessibilityEvent.TYPE_TOUCH_INTERACTION_START or
            AccessibilityEvent.TYPE_VIEW_CLICKED or
            AccessibilityEvent.TYPE_VIEW_LONG_CLICKED or
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
        } else {
          0
        }
        info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
        info.flags = AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS or
          AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
          AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
        serviceInfo = info
      } catch (_: RuntimeException) {
        // Ignore if service is tearing down.
      }
    }
  }

  private fun beginOperating(bannerLabel: String, stopLabel: String) {
    operating = true
    setEventListening(true)
    overlay?.show(bannerLabel, stopLabel) {
      stopByUser("user_stop")
    }
    main.removeCallbacks(idleHideRunnable)
    main.postDelayed(idleHideRunnable, IDLE_BANNER_MS)
  }

  private fun endOperating() {
    operating = false
    main.removeCallbacks(idleHideRunnable)
    overlay?.hide()
    setEventListening(false)
  }

  private fun stopByUser(reason: String) {
    cancelCurrent.set(true)
    stoppedReason = reason
    stoppedAt = SystemClock.uptimeMillis()
    endOperating()
    onStoppedByUser?.invoke(reason)
  }

  private fun consumeStopLatch(): String? {
    val reason = stoppedReason ?: return null
    val elapsed = SystemClock.uptimeMillis() - stoppedAt
    stoppedReason = null
    return if (elapsed <= STOP_LATCH_MS) reason else null
  }

  private fun isScreenLocked(): Boolean {
    val km = getSystemService(KeyguardManager::class.java)
    return km?.isKeyguardLocked == true
  }

  fun readScreen(
    wantScreenshot: Boolean,
    bannerLabel: String,
    stopLabel: String,
  ): Map<String, Any?> {
    val stopped = consumeStopLatch()
    if (stopped != null) {
      throw IllegalStateException(if (stopped == "user_touch") "phone_touched" else "phone_stopped")
    }
    cancelCurrent.set(false)
    beginOperating(bannerLabel, stopLabel)
    val snapshot = PhoneScreenReader.capture(this, isScreenLocked())
    lastSnapshot = snapshot
    if (snapshot.blocked || snapshot.locked) {
      return PhoneScreenReader.toWireMap(snapshot)
    }
    var screenshot: Map<String, String>? = null
    var screenshotStatus: String? = null
    if (wantScreenshot) {
      if (PhoneScreenCapture.hasConsent()) {
        val data = PhoneScreenCapture.captureJpegBase64(this)
        if (data != null) {
          screenshot = mapOf("mimeType" to "image/jpeg", "data" to data)
          screenshotStatus = "granted"
        } else {
          screenshotStatus = if (PhoneScreenCapture.hasConsent()) "unavailable" else "consent_needed"
        }
      } else {
        screenshotStatus = "consent_needed"
      }
    }
    return PhoneScreenReader.toWireMap(snapshot, screenshot, screenshotStatus)
  }

  fun performAct(
    stepJson: String,
    bannerLabel: String,
    stopLabel: String,
  ): Map<String, Any?> {
    val stopped = consumeStopLatch()
    if (stopped != null) {
      return resultMap(
        "stopped",
        if (stopped == "user_touch") "User touched the screen to take over."
        else "User pressed Stop on the phone.",
      )
    }
    cancelCurrent.set(false)
    beginOperating(bannerLabel, stopLabel)

    val step = JSONObject(stepJson)
    val action = step.optString("action", "")
    if (isScreenLocked()) {
      return resultMap("needs_person", "The phone is locked. Ask the user to unlock it.")
    }

    val previous = lastSnapshot
    val current = PhoneScreenReader.capture(this, false)
    lastSnapshot = current
    if (current.blocked && action != "home" && action != "open_app") {
      return resultMap(
        "refused",
        "Blocked on device: banking, wallet, payment and password apps are off limits.",
      )
    }

    val outcome = when (action) {
      "tap" -> doTap(step, current, previous)
      "type" -> doType(step, current, previous)
      "swipe" -> doSwipe(step, current, previous)
      "key" -> doKey(step, current)
      "back" -> doGlobal(GLOBAL_ACTION_BACK, "Pressed Back")
      "home" -> doGlobal(GLOBAL_ACTION_HOME, "Went to Home screen")
      "open_app" -> doOpenApp(step.optString("app", ""))
      "wait" -> doWait(step.optString("text", ""), step.optLong("timeoutMs", 10_000L))
      else -> resultMap("unsupported", "Unsupported action: $action")
    }

    val status = outcome["status"] as? String
    if (status == "done") {
      SystemClock.sleep(250L)
      if (!cancelCurrent.get()) {
        val after = PhoneScreenReader.capture(this, isScreenLocked())
        lastSnapshot = after
        val withScreen = HashMap(outcome)
        withScreen["screen"] = PhoneScreenReader.toWireMap(after)
        return withScreen
      }
    }
    return outcome
  }

  private fun resolveElement(
    step: JSONObject,
    snapshot: ScreenSnapshot,
    previous: ScreenSnapshot?,
  ): SnapshotElement? {
    val rawTarget = step.opt("target") ?: return null
    return when (rawTarget) {
      is Number -> {
        val id = rawTarget.toInt()
        // Numeric IDs come from the preceding readScreen call; prefer that snapshot while the
        // same foreground app is still showing so transient sibling nodes cannot shift IDs.
        val sameAppPrevious = previous?.takeIf { !it.blocked && it.appId == snapshot.appId }
        sameAppPrevious?.elements?.firstOrNull { it.id == id }
          ?: snapshot.elements.firstOrNull { it.id == id }
      }
      is String -> {
        val wanted = rawTarget.trim().lowercase()
        snapshot.elements.firstOrNull { it.text.trim().lowercase() == wanted }
          ?: snapshot.elements.firstOrNull { it.text.lowercase().contains(wanted) }
      }
      else -> null
    }
  }

  private fun doTap(
    step: JSONObject,
    snapshot: ScreenSnapshot,
    previous: ScreenSnapshot?,
  ): Map<String, Any?> {
    val target = resolveElement(step, snapshot, previous)
      ?: return resultMap("not_found", "Target element not found on screen.")
    val longPress = step.optBoolean("longPress", false)
    val duration = if (longPress) 700L else 80L
    if (dispatchTapGesture(target.centerX.toFloat(), target.centerY.toFloat(), duration)) {
      return resultMap("done", if (longPress) "Long-pressed element [${target.id}]" else "Tapped element [${target.id}]")
    }
    val root = PhoneScreenReader.activeRoot(this)
    val node = root?.let { PhoneScreenReader.findLiveNodeForTarget(it, target) }
    val act = if (longPress) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK
    if (node != null && node.performAction(act)) {
      lastBotActionAt = SystemClock.uptimeMillis()
      return resultMap("done", "Activated element [${target.id}]")
    }
    return resultMap("failed", "Could not tap element [${target.id}].")
  }

  private fun doType(
    step: JSONObject,
    snapshot: ScreenSnapshot,
    previous: ScreenSnapshot?,
  ): Map<String, Any?> {
    val text = step.optString("text", "")
    val append = step.optBoolean("append", false)
    val submit = step.optBoolean("submit", false)
    val root = PhoneScreenReader.activeRoot(this)
      ?: return resultMap("failed", "No active window to type into.")

    val hasTarget = step.has("target") && !step.isNull("target")
    val targetEl = if (hasTarget) resolveElement(step, snapshot, previous) else null
    if (hasTarget && targetEl == null) {
      return resultMap("not_found", "Target text field not found on screen.")
    }
    val node = if (targetEl != null) {
      if (targetEl.isPassword || PhoneControlGuard.isSecretText(targetEl.text, targetEl.states)) {
        return resultMap("refused", "Blocked on device: password or code field.")
      }
      PhoneScreenReader.findLiveNodeForTarget(root, targetEl)
    } else {
      PhoneScreenReader.findFocusedEditable(root)
    }

    if (node == null) {
      if (targetEl == null && snapshot.elements.any { it.isPassword }) {
        return resultMap("refused", "Blocked on device: password field present.")
      }
      return resultMap("not_found", "No editable text field found on screen.")
    }

    val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString().orEmpty() else ""
    val label = targetEl?.text ?: hint
    val states = targetEl?.states ?: emptyList()
    if (PhoneControlGuard.isSecretField(node, label, states)) {
      return resultMap("refused", "Blocked on device: Bots never type into password, PIN or code fields.")
    }

    lastBotActionAt = SystemClock.uptimeMillis()
    node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
    if (targetEl != null && !node.isFocused) {
      dispatchTapGesture(targetEl.centerX.toFloat(), targetEl.centerY.toFloat(), 70L)
      SystemClock.sleep(150L)
    }

    // Never use ClipboardManager; write directly through Accessibility ACTION_SET_TEXT.
    val existing = if (append && !PhoneControlGuard.isPasswordNode(node)) {
      node.text?.toString().orEmpty()
    } else {
      ""
    }
    val finalText = existing + text
    val args = Bundle().apply {
      putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, finalText)
    }
    lastBotActionAt = SystemClock.uptimeMillis()
    val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    if (!ok) {
      return resultMap("failed", "The text field did not accept text input.")
    }
    if (submit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      SystemClock.sleep(100L)
      lastBotActionAt = SystemClock.uptimeMillis()
      node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
    }
    return resultMap("done", "Typed into text field.")
  }

  private fun doSwipe(
    step: JSONObject,
    snapshot: ScreenSnapshot,
    previous: ScreenSnapshot?,
  ): Map<String, Any?> {
    val direction = step.optString("direction", "")
    val target = resolveElement(step, snapshot, previous)
    val left = target?.bounds?.left?.toFloat() ?: (snapshot.width * 0.2f)
    val right = target?.bounds?.right?.toFloat() ?: (snapshot.width * 0.8f)
    val top = target?.bounds?.top?.toFloat() ?: (snapshot.height * 0.25f)
    val bottom = target?.bounds?.bottom?.toFloat() ?: (snapshot.height * 0.75f)
    val midX = (left + right) / 2f
    val midY = (top + bottom) / 2f
    val insetX = (right - left) * 0.15f
    val insetY = (bottom - top) * 0.15f

    val (x1, y1, x2, y2) = when (direction) {
      "up" -> arrayOf(midX, bottom - insetY, midX, top + insetY)
      "down" -> arrayOf(midX, top + insetY, midX, bottom - insetY)
      "left" -> arrayOf(right - insetX, midY, left + insetX, midY)
      "right" -> arrayOf(left + insetX, midY, right - insetX, midY)
      else -> return resultMap("unsupported", "Unknown swipe direction: $direction")
    }
    val path = Path().apply {
      moveTo(x1, y1)
      lineTo(x2, y2)
    }
    return if (dispatchPathGesture(path, 320L)) {
      resultMap("done", "Swiped $direction.")
    } else {
      resultMap("failed", "Could not perform swipe gesture.")
    }
  }

  private fun doKey(step: JSONObject, snapshot: ScreenSnapshot): Map<String, Any?> {
    return when (val key = step.optString("key", "")) {
      "recents" -> doGlobal(GLOBAL_ACTION_RECENTS, "Opened Recents")
      "escape" -> doGlobal(GLOBAL_ACTION_BACK, "Pressed Back")
      "enter" -> {
        val root = PhoneScreenReader.activeRoot(this)
        val focused = root?.let { PhoneScreenReader.findFocusedEditable(it) }
        if (focused != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          lastBotActionAt = SystemClock.uptimeMillis()
          if (focused.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)) {
            return resultMap("done", "Pressed Enter.")
          }
        }
        resultMap("unsupported", "No focused field accepted Enter.")
      }
      "delete" -> {
        val root = PhoneScreenReader.activeRoot(this)
        val focused = root?.let { PhoneScreenReader.findFocusedEditable(it) }
          ?: return resultMap("not_found", "No focused editable field.")
        if (PhoneControlGuard.isSecretField(focused, "", emptyList())) {
          return resultMap("refused", "Blocked on device: password or code field.")
        }
        val current = focused.text?.toString().orEmpty()
        val next = if (current.isNotEmpty()) current.dropLast(1) else ""
        val args = Bundle().apply {
          putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, next)
        }
        lastBotActionAt = SystemClock.uptimeMillis()
        if (focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
          resultMap("done", "Deleted one character.")
        } else {
          resultMap("failed", "Field did not accept delete.")
        }
      }
      "tab" -> {
        val nextField = snapshot.elements.firstOrNull { it.isEditable && !it.states.contains("focused") && !it.isPassword }
          ?: return resultMap("unsupported", "No next editable field to move focus to.")
        if (dispatchTapGesture(nextField.centerX.toFloat(), nextField.centerY.toFloat(), 70L)) {
          resultMap("done", "Moved focus to next field.")
        } else {
          resultMap("failed", "Could not move focus.")
        }
      }
      else -> resultMap("unsupported", "Unsupported key: $key")
    }
  }

  private fun doGlobal(action: Int, description: String): Map<String, Any?> {
    lastBotActionAt = SystemClock.uptimeMillis()
    return if (performGlobalAction(action)) {
      resultMap("done", description)
    } else {
      resultMap("failed", "System refused global action.")
    }
  }

  private fun doOpenApp(appQuery: String): Map<String, Any?> {
    val query = appQuery.trim()
    if (query.isEmpty()) return resultMap("failed", "Empty app name.")
    if (PhoneControlGuard.isLink(query)) {
      if (PhoneControlGuard.isUnsafeLink(query)) {
        return resultMap("refused", "Blocked on device: unsafe link scheme.")
      }
      return try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(query))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        lastBotActionAt = SystemClock.uptimeMillis()
        startActivity(intent)
        SystemClock.sleep(400L)
        resultMap("done", "Opened link.")
      } catch (_: RuntimeException) {
        resultMap("not_found", "No app could open this link.")
      }
    }

    if (PhoneControlGuard.isBlockedApp(query, query)) {
      return resultMap("refused", "Blocked on device: banking, wallet, payment and password apps are off limits.")
    }

    val direct = packageManager.getLaunchIntentForPackage(query)
    if (direct != null) {
      val label = PhoneScreenReader.appLabel(this, query)
      if (PhoneControlGuard.isBlockedApp(query, label)) {
        return resultMap("refused", "Blocked on device: banking, wallet, payment and password apps are off limits.")
      }
      lastBotActionAt = SystemClock.uptimeMillis()
      startActivity(direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      SystemClock.sleep(400L)
      return resultMap("done", "Opened $query.")
    }

    val launcherIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    val activities = packageManager.queryIntentActivities(launcherIntent, 0)
    val lowered = query.lowercase()
    val matched = activities.firstOrNull { info ->
      val pkg = info.activityInfo.packageName
      val label = info.loadLabel(packageManager)?.toString()?.trim().orEmpty()
      pkg.lowercase() == lowered || label.lowercase() == lowered
    } ?: activities.firstOrNull { info ->
      val pkg = info.activityInfo.packageName
      val label = info.loadLabel(packageManager)?.toString()?.trim().orEmpty()
      label.lowercase().contains(lowered) || pkg.lowercase().contains(lowered)
    }

    if (matched == null) {
      return resultMap("not_found", "Could not find an installed app matching \"$query\".")
    }
    val pkg = matched.activityInfo.packageName
    val label = matched.loadLabel(packageManager)?.toString()?.trim()
    if (PhoneControlGuard.isBlockedApp(pkg, label)) {
      return resultMap("refused", "Blocked on device: banking, wallet, payment and password apps are off limits.")
    }
    val launch = packageManager.getLaunchIntentForPackage(pkg)
      ?: return resultMap("failed", "App \"$query\" has no launchable activity.")
    lastBotActionAt = SystemClock.uptimeMillis()
    startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    SystemClock.sleep(400L)
    return resultMap("done", "Opened ${label ?: pkg}.")
  }

  private fun doWait(text: String, timeoutMs: Long): Map<String, Any?> {
    val wanted = text.trim().lowercase()
    if (wanted.isEmpty()) return resultMap("failed", "Empty wait text.")
    val deadline = SystemClock.uptimeMillis() + timeoutMs.coerceIn(0L, 30_000L)
    while (true) {
      if (cancelCurrent.get()) {
        val reason = stoppedReason
        return if (reason != null) {
          resultMap("stopped", if (reason == "user_touch") "User touched the screen." else "User pressed Stop.")
        } else {
          resultMap("stopped", "Operation cancelled.")
        }
      }
      val snap = PhoneScreenReader.capture(this, isScreenLocked())
      lastSnapshot = snap
      if (snap.blocked) {
        return resultMap("refused", "Blocked on device: banking, wallet, payment or password app opened.")
      }
      if (snap.locked) {
        return resultMap("needs_person", "The phone locked while waiting.")
      }
      val found = snap.elements.any { it.text.lowercase().contains(wanted) } ||
        snap.texts.any { it.lowercase().contains(wanted) }
      if (found) {
        return resultMap("done", "Found \"$text\" on screen.")
      }
      if (SystemClock.uptimeMillis() >= deadline) {
        return resultMap("not_found", "Timed out waiting for \"$text\".")
      }
      SystemClock.sleep(350L)
    }
  }

  private fun dispatchTapGesture(x: Float, y: Float, durationMs: Long): Boolean {
    val path = Path().apply { moveTo(x, y) }
    return dispatchPathGesture(path, durationMs)
  }

  private fun dispatchPathGesture(path: Path, durationMs: Long): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
    val gesture = GestureDescription.Builder()
      .addStroke(GestureDescription.StrokeDescription(path, 0L, durationMs))
      .build()
    val latch = CountDownLatch(1)
    val ok = AtomicReference(false)
    dispatchingGesture = true
    lastBotActionAt = SystemClock.uptimeMillis()
    main.post {
      val accepted = try {
        dispatchGesture(
          gesture,
          object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
              ok.set(true)
              lastBotActionAt = SystemClock.uptimeMillis()
              dispatchingGesture = false
              latch.countDown()
            }

            override fun onCancelled(gestureDescription: GestureDescription?) {
              ok.set(false)
              dispatchingGesture = false
              latch.countDown()
            }
          },
          null,
        )
      } catch (_: RuntimeException) {
        false
      }
      if (!accepted) {
        dispatchingGesture = false
        latch.countDown()
      }
    }
    latch.await(durationMs + 2_000L, TimeUnit.MILLISECONDS)
    dispatchingGesture = false
    lastBotActionAt = SystemClock.uptimeMillis()
    return ok.get()
  }

  private fun resultMap(status: String, message: String): Map<String, Any?> =
    mapOf("status" to status, "message" to message)
}

package space.pibot.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Path
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Android Accessibility Service for Pi Bot phone control.
 *
 * - Stays enabled while any paired computer has "Let Bots operate this phone" on (Android cannot turn it
 *   on programmatically); idle it observes nothing (`eventTypes = 0`, no overlay). Turning the
 *   last switch off calls `disableSelf()`.
 * - While operating: shows the floating banner with a one-tap Stop (`PhoneControlOverlay`) and
 *   treats the person's own clicks, touches and swipes as a pause: the banner then offers
 *   Continue and Stop, and the computer's Bot waits.
 * - A Stop holds for the Bot run it interrupted (the computer's opaque `run` token) until a new
 *   run arrives or the person taps "Continue" in Pi Bot.
 * - Defense in depth: blocks banking, wallet, payment, password and authenticator apps, Pi Bot
 *   itself, the permission dialog, the installer and Settings screens that hand out power, and
 *   refuses typing into password / secret fields (never uses the clipboard).
 */
class PibotAccessibilityService : AccessibilityService() {
  private val main = Handler(Looper.getMainLooper())
  private var overlay: PhoneControlOverlay? = null
  @Volatile private var operating = false
  @Volatile private var dispatchingGesture = false
  @Volatile private var lastBotActionAt = 0L
  @Volatile private var stoppedReason: String? = null
  /** The run the person stopped (null: they stopped before any run reached the phone). */
  @Volatile private var stoppedRun: String? = null
  @Volatile private var currentRun: String? = null
  @Volatile private var lastSnapshot: ScreenSnapshot? = null
  /** The app a Bot was operating when Pi Bot came to the front for an approval card. */
  @Volatile private var resumePackage: String? = null
  @Volatile private var resumeAt = 0L
  @Volatile private var lastWindowClass: String? = null
  private val cancelCurrent = AtomicBoolean(false)
  /** The person is using the phone; the bar with Continue is up and the Bot run waits. */
  @Volatile private var paused = false
  @Volatile private var lastStopLabel = ""

  /** Nobody came back to the bar: the waiting Bot ends instead of holding on forever. */
  private val pauseEndRunnable = Runnable { if (paused) stopByUser("user_stop") }

  private val idleHideRunnable = Runnable {
    endOperating()
  }

  companion object {
    private const val IDLE_BANNER_MS = 25_000L
    private const val TOUCH_GRACE_MS = 750L
    private const val CLICK_ECHO_MS = 5_000L
    private const val PAUSE_MAX_MS = 10 * 60_000L
    private const val MOVED_PX = 48
    /** Time for the window manager to apply the bar's new touch flag. */
    private const val PASS_THROUGH_MS = 120L
    private const val OPEN_APP_MAX_MS = 4_000L
    private const val SETTLE_STEP_MS = 250L
    private const val SETTLE_MAX_MS = 3_000L
    private const val APPROVAL_LINK_PREFIX = "pibot-mobile://approval/"
    /** A card answered later than this was not part of the same piece of work. */
    private const val RESUME_WINDOW_MS = 5 * 60_000L

    @Volatile var instance: PibotAccessibilityService? = null
      private set

    @Volatile var onStoppedByUser: ((String) -> Unit)? = null

    /** The person touched the screen (true) or tapped Continue (false). */
    @Volatile var onPausedByUser: ((Boolean) -> Unit)? = null

    @Volatile private var pausedLabel = ""
    @Volatile private var continueLabel = ""

    fun setPauseLabels(paused: String, resume: String) {
      pausedLabel = paused
      continueLabel = resume
    }

    /** The person enabled the service (maybe in Android Settings): Pi Bot re-checks its switches. */
    @Volatile var onServiceConnectedListener: (() -> Unit)? = null

    fun isConnected(): Boolean = instance != null

    fun isOperating(): Boolean = instance?.operating == true

    fun cancelActive() {
      instance?.cancelCurrent?.set(true)
    }

    fun stopOperating(reason: String) {
      val service = instance ?: return
      when (reason) {
        // An approval card is coming to the front: the step waiting for it is not cancelled.
        "approval_pending" -> {
          service.rememberOperatedApp()
          service.endOperating()
        }
        "user_stop", "user_touch" -> service.latchStop(reason)
        // The link dropped while the person uses the phone: their Continue still counts later.
        "done" -> if (!service.paused) {
          service.cancelCurrent.set(true)
          service.endOperating()
        }
        else -> {
          service.cancelCurrent.set(true)
          service.endOperating()
        }
      }
    }

    /** "Continue" in Pi Bot: the person lets the stopped run go on. */
    fun resume() {
      instance?.clearStop()
    }

    /** Opens an approval card in Pi Bot from the background; false when it could not. */
    fun showApproval(url: String): Boolean = instance?.openApproval(url) == true

    /** `hint` tells the person who just turned the service on why it goes off again. */
    fun disableSelfNow(hint: String? = null, page: String? = null) {
      val service = instance ?: return
      if (!hint.isNullOrBlank()) service.explainOff(hint, page)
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
    onServiceConnectedListener?.invoke()
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (!operating || event == null) return
    when (event.eventType) {
      AccessibilityEvent.TYPE_TOUCH_INTERACTION_START -> onPersonTouched()
      AccessibilityEvent.TYPE_VIEW_CLICKED,
      AccessibilityEvent.TYPE_VIEW_LONG_CLICKED -> {
        if (overlay?.isStopEvent(event) == true) return
        // A busy app reports the Bot's own tap late. A person's touch is seen at once by the bar.
        onPersonTouched(CLICK_ECHO_MS)
      }
      AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> {
        val pkg = event.packageName?.toString()
        val cls = event.className?.toString()
        if (pkg.isNullOrEmpty()) return
        // Our own banner is a window of this package too; only an activity of Pi Bot counts.
        if (pkg == packageName && cls?.endsWith("Activity") != true) return
        lastWindowClass = cls
        val label = PhoneScreenReader.appLabel(this, pkg)
        if (PhoneControlGuard.isBlockedApp(pkg, label) ||
          PhoneControlGuard.isProtectedApp(pkg, label, packageName)
        ) {
          cancelCurrent.set(true)
        }
      }
    }
  }

  /** A click, touch or swipe that the Bot did not make: the person is taking over. */
  private fun onPersonTouched(graceMs: Long = TOUCH_GRACE_MS) {
    if (!operating) return
    val now = SystemClock.uptimeMillis()
    if (!dispatchingGesture && now - lastBotActionAt > graceMs) {
      pauseByUser()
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
    main.removeCallbacks(pauseEndRunnable)
    paused = false
    operating = false
    overlay?.hide()
    overlay = null
    lastSnapshot = null
    resumePackage = null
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
    lastStopLabel = stopLabel
    setEventListening(true)
    overlay?.show(
      bannerLabel,
      stopLabel,
      onStop = { stopByUser("user_stop") },
      onOutsideTouch = { onPersonTouched() },
    )
    main.removeCallbacks(idleHideRunnable)
    main.postDelayed(idleHideRunnable, IDLE_BANNER_MS)
  }

  private fun endOperating() {
    operating = false
    endPause()
    // Window changes are not followed while idle; a remembered class would go stale.
    lastWindowClass = null
    main.removeCallbacks(idleHideRunnable)
    overlay?.hide()
    setEventListening(false)
  }

  private fun latchStop(reason: String) {
    endPause()
    cancelCurrent.set(true)
    stoppedReason = reason
    stoppedRun = currentRun
    endOperating()
  }

  private fun pauseByUser() {
    latchStop("user_touch")
    paused = true
    main.postDelayed(pauseEndRunnable, PAUSE_MAX_MS)
    overlay?.showPaused(
      pausedLabel,
      continueLabel,
      lastStopLabel,
      onContinue = { clearStop() },
      onStop = { stopByUser("user_stop") },
    )
    onPausedByUser?.invoke(true)
  }

  private fun endPause() {
    if (!paused) return
    paused = false
    main.removeCallbacks(pauseEndRunnable)
    overlay?.hide()
  }

  private fun clearStop() {
    if (paused) {
      endPause()
      onPausedByUser?.invoke(false)
    }
    stoppedReason = null
    stoppedRun = null
  }

  private fun stopByUser(reason: String) {
    latchStop(reason)
    onStoppedByUser?.invoke(reason)
  }

  /**
   * The person's Stop, while it still holds for this call. A call of another run (the person
   * spoke to a Bot again) lifts it; a call without a token stays stopped until "Continue".
   */
  private fun activeStop(run: String): String? {
    val reason = stoppedReason ?: return null
    if (run.isNotEmpty() && run != stoppedRun) {
      clearStop()
      return null
    }
    return reason
  }

  private fun stoppedResult(reason: String?): Map<String, Any?> =
    if (reason == "user_touch") {
      resultMap("stopped", "User touched the screen to take over.")
    } else {
      resultMap("stopped", "User pressed Stop on the phone.")
    }

  /** Cancelled before the step did anything: by the person (stopped) or the computer. */
  private fun cancelledResult(): Map<String, Any?> {
    val reason = stoppedReason
    return if (reason != null) stoppedResult(reason)
    else resultMap("failed", "Operation cancelled before it ran.")
  }

  /** Sleeps in short slices; false as soon as the current call is cancelled. */
  private fun sleepChecked(ms: Long): Boolean {
    val deadline = SystemClock.uptimeMillis() + ms
    while (true) {
      if (cancelCurrent.get()) return false
      val left = deadline - SystemClock.uptimeMillis()
      if (left <= 0) return true
      SystemClock.sleep(minOf(left, 50L))
    }
  }

  private fun isScreenLocked(): Boolean {
    val km = getSystemService(KeyguardManager::class.java)
    return km?.isKeyguardLocked == true
  }

  private fun rememberOperatedApp() {
    val snap = lastSnapshot ?: return
    val pkg = snap.appId ?: return
    if (snap.blocked || snap.locked || pkg == packageName) return
    resumePackage = pkg
    resumeAt = SystemClock.uptimeMillis()
  }

  private fun openApproval(url: String): Boolean {
    if (!url.startsWith(APPROVAL_LINK_PREFIX) || url.length > 200) return false
    rememberOperatedApp()
    return try {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        .setPackage(packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      startActivity(intent)
      true
    } catch (_: RuntimeException) {
      false
    }
  }

  private fun isPowerPage(screen: ScreenSnapshot): Boolean {
    if (PhoneControlGuard.isPowerScreen(screen.appId, screen.windowTitle, lastWindowClass)) return true
    if (!PhoneControlGuard.isSettingsApp(screen.appId ?: return false)) return false
    val services = try {
      (getSystemService(ACCESSIBILITY_SERVICE) as? AccessibilityManager)
        ?.installedAccessibilityServiceList.orEmpty()
        .mapNotNull { it.resolveInfo?.loadLabel(packageManager)?.toString()?.trim()?.lowercase() }
        .filterTo(HashSet()) { it.length >= 2 }
    } catch (_: RuntimeException) {
      // The names are an extra check; the page titles above still apply.
      emptySet<String>()
    }
    return PhoneControlGuard.isAccessibilityServicePage(screen, services)
  }

  /**
   * Without this the switch in Android Settings just jumps back and looks broken. Pi Bot opens only
   * over Settings, where the person is standing: the service also connects when the phone starts.
   */
  private fun explainOff(hint: String, page: String?) {
    Toast.makeText(applicationContext, hint, Toast.LENGTH_LONG).show()
    val front = PhoneScreenReader.foregroundPackage(this) ?: return
    if (page == null || !PhoneControlGuard.isSettingsApp(front)) return
    try {
      startActivity(
        Intent(Intent.ACTION_VIEW, Uri.parse("pibot-mobile:///$page"))
          .setPackage(packageName)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      )
    } catch (_: RuntimeException) {
      // The message alone still says what to do.
    }
  }

  /**
   * After an approval brought Pi Bot to the front, the app the Bot was operating comes back
   * before its next step, so the step lands where it was judged.
   */
  private fun returnToOperatedApp() {
    val pkg = resumePackage ?: return
    resumePackage = null
    if (SystemClock.uptimeMillis() - resumeAt > RESUME_WINDOW_MS) return
    if (PhoneScreenReader.foregroundPackage(this) != packageName) return
    val label = PhoneScreenReader.appLabel(this, pkg)
    if (PhoneControlGuard.isBlockedApp(pkg, label) ||
      PhoneControlGuard.isProtectedApp(pkg, label, packageName)
    ) return
    val launch = packageManager.getLaunchIntentForPackage(pkg)
    if (launch == null) {
      // Launchers (e.g. Samsung One UI Home) have no LAUNCHER intent; return to Home instead of
      // leaving Pi Bot stuck in front after an approval card.
      val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
      val homePkg = packageManager.resolveActivity(homeIntent, 0)?.activityInfo?.packageName
      if (homePkg == pkg) {
        lastBotActionAt = SystemClock.uptimeMillis()
        performGlobalAction(GLOBAL_ACTION_HOME)
        sleepChecked(400L)
      }
      return
    }
    try {
      lastBotActionAt = SystemClock.uptimeMillis()
      startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      sleepChecked(600L)
    } catch (_: RuntimeException) {
      // The app is gone; the step reads whatever is in front and the computer re-checks it.
    }
  }

  private fun blockedRefusal(snapshot: ScreenSnapshot): Map<String, Any?> =
    if (snapshot.protectedApp) {
      resultMap("refused", "Blocked on device: Bots never act in Pi Bot itself, permission dialogs or the installer.")
    } else {
      resultMap("refused", "Blocked on device: banking, wallet, payment and password apps are off limits.")
    }

  fun readScreen(
    wantScreenshot: Boolean,
    run: String,
    bannerLabel: String,
    stopLabel: String,
  ): Map<String, Any?> {
    val stopped = activeStop(run)
    if (stopped != null) {
      throw IllegalStateException(if (stopped == "user_touch") "phone_touched" else "phone_stopped")
    }
    currentRun = run.ifEmpty { null }
    cancelCurrent.set(false)
    beginOperating(bannerLabel, stopLabel)
    returnToOperatedApp()
    val snapshot = PhoneScreenReader.capture(this, isScreenLocked())
    lastSnapshot = snapshot
    if (snapshot.blocked || snapshot.locked) {
      return PhoneScreenReader.toWireMap(snapshot)
    }
    var screenshot: Map<String, String>? = null
    var screenshotStatus: String? = null
    if (wantScreenshot) {
      val useAccessibility =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
          ((serviceInfo?.capabilities ?: 0) and AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT) != 0
      if (useAccessibility) {
        val data = PhoneScreenCapture.captureFromAccessibility(this) { cancelCurrent.get() }
        // The picture is taken after the tree: if a blocked app, Pi Bot itself or the lock
        // screen came up meanwhile, the frame may show it and is dropped.
        val now = PhoneScreenReader.foregroundPackage(this)
        val nowLabel = PhoneScreenReader.appLabel(this, now)
        val changed = now != snapshot.appId ||
          isScreenLocked() ||
          PhoneControlGuard.isBlockedApp(now, nowLabel) ||
          PhoneControlGuard.isProtectedApp(now, nowLabel, packageName)
        if (data != null && !changed) {
          screenshot = mapOf("mimeType" to "image/jpeg", "data" to data)
          screenshotStatus = "granted"
        } else {
          screenshotStatus = "unavailable"
        }
      } else if (PhoneScreenCapture.hasConsent()) {
        val data = PhoneScreenCapture.captureJpegBase64(this)
        val now = PhoneScreenReader.foregroundPackage(this)
        val nowLabel = PhoneScreenReader.appLabel(this, now)
        val changed = now != snapshot.appId ||
          isScreenLocked() ||
          PhoneControlGuard.isBlockedApp(now, nowLabel) ||
          PhoneControlGuard.isProtectedApp(now, nowLabel, packageName)
        if (data != null && !changed) {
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
    run: String,
    bannerLabel: String,
    stopLabel: String,
  ): Map<String, Any?> {
    val stopped = activeStop(run)
    if (stopped != null) return stoppedResult(stopped)
    currentRun = run.ifEmpty { null }
    cancelCurrent.set(false)
    beginOperating(bannerLabel, stopLabel)
    returnToOperatedApp()

    val step = JSONObject(stepJson)
    val action = step.optString("action", "")
    if (isScreenLocked()) {
      return resultMap("needs_person", "The phone is locked. Ask the user to unlock it.")
    }

    val previous = lastSnapshot
    val current = PhoneScreenReader.capture(this, false)
    lastSnapshot = current
    if (current.blocked && action != "home" && action != "open_app") {
      return blockedRefusal(current)
    }
    val touches = action == "tap" || action == "type" || action == "swipe" || action == "key"
    if (touches && isPowerPage(current)) {
      return resultMap(
        "refused",
        "Blocked on device: accessibility, device-admin and install-permission settings are off limits to Bots.",
      )
    }
    if (cancelCurrent.get()) return cancelledResult()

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
      val after = settledScreen()
      if (after != null) {
        lastSnapshot = after
        val withScreen = HashMap(outcome)
        withScreen["screen"] = PhoneScreenReader.toWireMap(after)
        return withScreen
      }
    }
    return outcome
  }

  /**
   * The screen once it stops changing: a page judged while it loads is missing its buttons. Two
   * equal reads in a row count as settled; a page that never rests is returned as it is. Null
   * when the step was cancelled.
   */
  private fun settledScreen(): ScreenSnapshot? {
    val deadline = SystemClock.uptimeMillis() + SETTLE_MAX_MS
    if (!sleepChecked(SETTLE_STEP_MS)) return null
    var last = PhoneScreenReader.capture(this, isScreenLocked())
    while (SystemClock.uptimeMillis() < deadline) {
      if (last.locked || last.blocked) return last
      if (!sleepChecked(SETTLE_STEP_MS)) return null
      val next = PhoneScreenReader.capture(this, isScreenLocked())
      if (next.elements.isNotEmpty() && sameScreen(last, next)) return next
      last = next
    }
    return last
  }

  private fun sameScreen(a: ScreenSnapshot, b: ScreenSnapshot): Boolean =
    a.appId == b.appId &&
      a.elements.size == b.elements.size &&
      a.elements.indices.all { i ->
        a.elements[i].text == b.elements[i].text && a.elements[i].bounds == b.elements[i].bounds
      }

  private sealed class Target {
    data class Found(val element: SnapshotElement) : Target()
    object Stale : Target()
    object Missing : Target()
  }

  /** Same role, same text and (nearly) the same place: still the element the Bot was shown. */
  private fun sameElement(a: SnapshotElement, b: SnapshotElement): Boolean =
    a.role == b.role &&
      a.text == b.text &&
      kotlin.math.abs(a.centerX - b.centerX) + kotlin.math.abs(a.centerY - b.centerY) <= MOVED_PX

  private fun resolveElement(
    step: JSONObject,
    snapshot: ScreenSnapshot,
    previous: ScreenSnapshot?,
  ): Target {
    val rawTarget = step.opt("target") ?: return Target.Missing
    return when (rawTarget) {
      is Number -> {
        val id = rawTarget.toInt()
        // Numbers belong to the read the computer judged. If the element under that number is
        // no longer the same (another app, other text, moved), acting would hit something else.
        val live = snapshot.elements.firstOrNull { it.id == id }
        if (previous == null || previous.blocked) {
          live?.let { Target.Found(it) } ?: Target.Missing
        } else {
          val shown = previous.elements.firstOrNull { it.id == id }
          when {
            previous.appId != snapshot.appId -> Target.Stale
            shown == null -> live?.let { Target.Found(it) } ?: Target.Missing
            live == null || !sameElement(shown, live) -> Target.Stale
            else -> Target.Found(live)
          }
        }
      }
      is String -> {
        val wanted = rawTarget.trim().lowercase()
        (
          snapshot.elements.firstOrNull { it.text.trim().lowercase() == wanted }
            ?: snapshot.elements.firstOrNull { it.text.lowercase().contains(wanted) }
          )?.let { Target.Found(it) } ?: Target.Missing
      }
      else -> Target.Missing
    }
  }

  private val staleResult: Map<String, Any?>
    get() = resultMap("stale", "The screen changed since it was read; nothing was done. Read it again.")

  private fun doTap(
    step: JSONObject,
    snapshot: ScreenSnapshot,
    previous: ScreenSnapshot?,
  ): Map<String, Any?> {
    val target = when (val found = resolveElement(step, snapshot, previous)) {
      is Target.Found -> found.element
      Target.Stale -> return staleResult
      Target.Missing -> return resultMap("not_found", "Target element not found on screen.")
    }
    if (cancelCurrent.get()) return cancelledResult()
    val longPress = step.optBoolean("longPress", false)
    val duration = if (longPress) 700L else 80L
    if (dispatchTapGesture(target.centerX.toFloat(), target.centerY.toFloat(), duration)) {
      return resultMap("done", if (longPress) "Long-pressed element [${target.id}]" else "Tapped element [${target.id}]")
    }
    if (cancelCurrent.get()) return cancelledResult()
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
    val targetEl = if (hasTarget) {
      when (val found = resolveElement(step, snapshot, previous)) {
        is Target.Found -> found.element
        Target.Stale -> return staleResult
        Target.Missing -> return resultMap("not_found", "Target text field not found on screen.")
      }
    } else {
      null
    }
    val node = if (targetEl != null) {
      if (targetEl.isPassword || PhoneControlGuard.isSecretText(targetEl.text, targetEl.states)) {
        return resultMap("refused", "Blocked on device: password or code field.")
      }
      // Focusing a button taps it: that would press Send without the confirmation a tap needs.
      if (!targetEl.isEditable) {
        return resultMap("refused", "That element is not a text field; nothing was typed or pressed.")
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
    if (!node.isEditable) {
      return resultMap("not_found", "No editable text field found there; nothing was typed or pressed.")
    }
    if (PhoneControlGuard.isSecretField(node, label, states)) {
      return resultMap("refused", "Blocked on device: Bots never type into password, PIN or code fields.")
    }

    if (cancelCurrent.get()) return cancelledResult()
    lastBotActionAt = SystemClock.uptimeMillis()
    node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
    if (targetEl != null && !node.isFocused) {
      dispatchTapGesture(targetEl.centerX.toFloat(), targetEl.centerY.toFloat(), 70L)
      if (!sleepChecked(150L)) return cancelledResult()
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
    if (cancelCurrent.get()) return cancelledResult()
    lastBotActionAt = SystemClock.uptimeMillis()
    val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    if (!ok) {
      return resultMap("failed", "The text field did not accept text input.")
    }
    if (submit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      // The text is in; a cancel now must not also send it.
      if (!sleepChecked(100L)) return resultMap("done", "Typed into text field; Enter was not pressed (stopped).")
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
    val hasTarget = step.has("target") && !step.isNull("target")
    val target = if (hasTarget) {
      when (val found = resolveElement(step, snapshot, previous)) {
        is Target.Found -> found.element
        Target.Stale -> return staleResult
        Target.Missing -> return resultMap("not_found", "Target element not found on screen.")
      }
    } else {
      null
    }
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
    if (cancelCurrent.get()) return cancelledResult()
    val path = Path().apply {
      moveTo(x1, y1)
      lineTo(x2, y2)
    }
    return if (dispatchPathGesture(path, 320L, x1, y1)) {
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
          if (cancelCurrent.get()) return cancelledResult()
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
        if (cancelCurrent.get()) return cancelledResult()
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
        if (cancelCurrent.get()) return cancelledResult()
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
    if (cancelCurrent.get()) return cancelledResult()
    lastBotActionAt = SystemClock.uptimeMillis()
    return if (performGlobalAction(action)) {
      resultMap("done", description)
    } else {
      resultMap("failed", "System refused global action.")
    }
  }

  private val financeRefusal: Map<String, Any?>
    get() = resultMap("refused", "Blocked on device: banking, wallet, payment and password apps are off limits.")

  private val protectedRefusal: Map<String, Any?>
    get() = resultMap("refused", "Blocked on device: Bots never open Pi Bot itself, permission dialogs or the installer.")

  private fun appRefusal(pkg: String?, label: String?): Map<String, Any?>? = when {
    PhoneControlGuard.isProtectedApp(pkg, label, packageName) -> protectedRefusal
    PhoneControlGuard.isBlockedApp(pkg, label) -> financeRefusal
    else -> null
  }

  private fun doOpenApp(appQuery: String): Map<String, Any?> {
    val query = appQuery.trim()
    if (query.isEmpty()) return resultMap("failed", "Empty app name.")
    if (PhoneControlGuard.isLink(query)) return doOpenLink(query)

    appRefusal(query, query)?.let { return it }

    val direct = packageManager.getLaunchIntentForPackage(query)
    if (direct != null) {
      val label = PhoneScreenReader.appLabel(this, query)
      appRefusal(query, label)?.let { return it }
      if (cancelCurrent.get()) return cancelledResult()
      lastBotActionAt = SystemClock.uptimeMillis()
      return openAndWait(direct, query, query)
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
    appRefusal(pkg, label)?.let { return it }
    val launch = packageManager.getLaunchIntentForPackage(pkg)
      ?: return resultMap("failed", "App \"$query\" has no launchable activity.")
    if (cancelCurrent.get()) return cancelledResult()
    lastBotActionAt = SystemClock.uptimeMillis()
    return openAndWait(launch, pkg, label ?: pkg)
  }

  /** Asking Android to open an app is not the app opening: look at what came to the front. */
  private fun openAndWait(launch: Intent, pkg: String, name: String): Map<String, Any?> {
    val before = PhoneScreenReader.foregroundPackage(this)
    try {
      startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: RuntimeException) {
      return resultMap("failed", "Android refused to open $name.")
    }
    val deadline = SystemClock.uptimeMillis() + OPEN_APP_MAX_MS
    while (SystemClock.uptimeMillis() < deadline) {
      if (!sleepChecked(200L)) return resultMap("uncertain", "Stopped while opening $name.")
      if (PhoneScreenReader.foregroundPackage(this) == pkg) return resultMap("done", "Opened $name.")
    }
    val now = PhoneScreenReader.foregroundPackage(this)
    return if (now == before) {
      resultMap("failed", "$name did not come to the front; the phone may block apps opened from the background.")
    } else {
      resultMap("done", "Opened $name; another screen (a prompt or its start page) is in front now.")
    }
  }

  /**
   * A link opens whatever app claims it (`alipays://`, `upi://pay`, a bank's web domain). Every
   * app that could take it is checked first; one that may not be shown to a Bot refuses the link.
   */
  private fun doOpenLink(link: String): Map<String, Any?> {
    if (PhoneControlGuard.isUnsafeLink(link)) {
      return resultMap("refused", "Blocked on device: unsafe link scheme.")
    }
    if (PhoneControlGuard.isPaymentLink(link)) return financeRefusal
    val intent = try {
      Intent(Intent.ACTION_VIEW, Uri.parse(link))
        .addCategory(Intent.CATEGORY_BROWSABLE)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    } catch (_: RuntimeException) {
      return resultMap("failed", "Not a valid link.")
    }
    val handlers = try {
      packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
    } catch (_: RuntimeException) {
      emptyList()
    }
    // An app this module cannot see could still take the link: unseen handlers mean no.
    if (handlers.isEmpty()) return resultMap("not_found", "No app this phone shows to Pi Bot opens this link.")
    for (info in handlers) {
      val pkg = info.activityInfo.packageName
      val label = info.loadLabel(packageManager)?.toString()?.trim()
      appRefusal(pkg, label)?.let { return it }
    }
    if (cancelCurrent.get()) return cancelledResult()
    return try {
      lastBotActionAt = SystemClock.uptimeMillis()
      startActivity(intent)
      sleepChecked(400L)
      resultMap("done", "Opened link.")
    } catch (_: RuntimeException) {
      resultMap("not_found", "No app could open this link.")
    }
  }

  private fun doWait(text: String, timeoutMs: Long): Map<String, Any?> {
    val wanted = text.trim().lowercase()
    if (wanted.isEmpty()) return resultMap("failed", "Empty wait text.")
    val deadline = SystemClock.uptimeMillis() + timeoutMs.coerceIn(0L, 30_000L)
    while (true) {
      if (cancelCurrent.get()) return cancelledResult()
      val snap = PhoneScreenReader.capture(this, isScreenLocked())
      lastSnapshot = snap
      if (snap.blocked) return blockedRefusal(snap)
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
      if (!sleepChecked(350L)) return cancelledResult()
    }
  }

  private fun dispatchTapGesture(x: Float, y: Float, durationMs: Long): Boolean {
    val path = Path().apply { moveTo(x, y) }
    return dispatchPathGesture(path, durationMs, x, y)
  }

  private fun dispatchPathGesture(path: Path, durationMs: Long, x: Float, y: Float): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
    // Pi Bot's own bar may lie over the target: the touch goes through it, not onto Stop.
    val bar = overlay?.takeIf { it.covers(x, y) } ?: return dispatchStroke(path, durationMs)
    bar.setPassThrough(true)
    return try {
      sleepChecked(PASS_THROUGH_MS) && dispatchStroke(path, durationMs)
    } finally {
      bar.setPassThrough(false)
    }
  }

  private fun dispatchStroke(path: Path, durationMs: Long): Boolean {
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

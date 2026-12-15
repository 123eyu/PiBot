package space.pibot.android

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import kotlin.math.max

/** Cached coordinates and metadata for an element read in the latest accessibility snapshot. */
data class SnapshotElement(
  val id: Int,
  val role: String,
  val text: String,
  val centerX: Int,
  val centerY: Int,
  val bounds: Rect,
  val packageName: String?,
  val viewId: String?,
  val isPassword: Boolean,
  val isEditable: Boolean,
  val states: List<String>,
)

data class ScreenSnapshot(
  val appId: String?,
  val appName: String?,
  val blocked: Boolean,
  val locked: Boolean,
  val width: Int,
  val height: Int,
  val elements: List<SnapshotElement>,
  val texts: List<String>,
  /** Pi Bot itself, the permission dialog or the installer: named, but never read or acted on. */
  val protectedApp: Boolean = false,
  /** The front window's title (Android 7+), e.g. a Settings page's name. */
  val windowTitle: String? = null,
)

/**
 * Converts Android's live `AccessibilityNodeInfo` tree into the compact structured model expected
 * by the shared phone-control contract. Enforces phone-side blocked-app hiding and password
 * redaction before anything leaves native code.
 */
object PhoneScreenReader {
  private const val MAX_DEPTH = 48
  private const val MAX_NODES = 1_200
  private const val MAX_CAPTURE_MS = 2_000L
  private const val MAX_ELEMENTS = 600
  private const val MAX_TEXTS = 200
  private const val MAX_TEXT_LEN = 500
  private const val MAX_DESCENDANT_TEXT_LEN = 120
  private const val DEDUPE_PX = 24

  private val GENERIC_VIEW_IDS = setOf(
    "root",
    "content",
    "container",
    "layout",
    "frame",
    "wrapper",
    "parent",
    "view",
    "divider",
    "spacer",
    "bg",
    "background",
    "image",
    "img",
    "text",
    "tv",
    "iv",
    "ll",
    "rl",
    "fl",
    "cl",
  )

  private val ACTIONABLE_VIEW_ID_REGEX = Regex(
    "(close|skip|cancel|dismiss|back|search|clear|delete|send|confirm|ok|next|submit|ad_?close|jump|btn|button|menu|more|share|add|edit|filter|sort|cart|home|tab|input|query)",
    RegexOption.IGNORE_CASE,
  )

  fun screenSize(context: Context): Pair<Int, Int> {
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    if (wm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val bounds = wm.currentWindowMetrics.bounds
      if (bounds.width() > 0 && bounds.height() > 0) return bounds.width() to bounds.height()
    }
    val metrics = DisplayMetrics()
    @Suppress("DEPRECATION")
    wm?.defaultDisplay?.getRealMetrics(metrics)
    val w = if (metrics.widthPixels > 0) metrics.widthPixels else context.resources.displayMetrics.widthPixels
    val h = if (metrics.heightPixels > 0) metrics.heightPixels else context.resources.displayMetrics.heightPixels
    return max(w, 1) to max(h, 1)
  }

  fun appLabel(context: Context, packageName: String?): String? {
    if (packageName.isNullOrBlank()) return null
    return try {
      val pm = context.packageManager
      val info = pm.getApplicationInfo(packageName, 0)
      pm.getApplicationLabel(info)?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.take(200)
    } catch (_: PackageManager.NameNotFoundException) {
      null
    } catch (_: RuntimeException) {
      null
    }
  }

  private fun sortedAppWindows(service: AccessibilityService): List<AccessibilityWindowInfo> {
    val windows = service.windows
    if (windows.isNullOrEmpty()) return emptyList()
    return windows
      .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.root != null }
      .sortedByDescending {
        (if (it.isActive) 10_000 else 0) + (if (it.isFocused) 5_000 else 0) + it.layer
      }
  }

  private fun activeAppWindow(service: AccessibilityService): AccessibilityWindowInfo? =
    sortedAppWindows(service).firstOrNull()

  /** Finds the active application window root, skipping Pi Bot's own accessibility overlay. */
  fun activeRoot(service: AccessibilityService): AccessibilityNodeInfo? =
    activeAppWindow(service)?.root ?: service.rootInActiveWindow

  /** The front window's title, when the system reports one (Android 7+). */
  fun activeWindowTitle(service: AccessibilityService): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return null
    return activeAppWindow(service)?.title?.toString()?.trim()?.take(200)?.takeIf { it.isNotEmpty() }
  }

  /** The package in front now, for a cheap re-check after a slow step (a screenshot). */
  fun foregroundPackage(service: AccessibilityService): String? =
    activeRoot(service)?.packageName?.toString()

  private fun nodeDisplayText(node: AccessibilityNodeInfo, isPassword: Boolean): String {
    val rawText = if (isPassword) "" else node.text?.toString()?.trim().orEmpty()
    val contentDesc = node.contentDescription?.toString()?.trim().orEmpty()
    val hintText =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString()?.trim().orEmpty()
      else ""
    // Never return actual characters from password fields; expose only hint/description if safe.
    return (
      when {
        isPassword -> hintText.ifEmpty { contentDesc }
        rawText.isNotEmpty() -> rawText
        contentDesc.isNotEmpty() -> contentDesc
        else -> hintText
      }
    ).replace(Regex("\\s+"), " ").take(MAX_TEXT_LEN)
  }

  private fun shortViewId(viewIdResourceName: String?): String? {
    if (viewIdResourceName.isNullOrBlank()) return null
    val raw = viewIdResourceName.substringAfter(":id/", viewIdResourceName).trim()
    if (raw.length < 2 || raw.length > 60) return null
    if (raw.lowercase() in GENERIC_VIEW_IDS) return null
    return raw
  }

  fun capture(service: AccessibilityService, locked: Boolean): ScreenSnapshot {
    val (width, height) = screenSize(service)
    if (locked) {
      return ScreenSnapshot(
        appId = null,
        appName = null,
        blocked = false,
        locked = true,
        width = width,
        height = height,
        elements = emptyList(),
        texts = emptyList(),
      )
    }
    val appWindows = sortedAppWindows(service)
    val primaryRoot = appWindows.firstOrNull()?.root ?: service.rootInActiveWindow
      ?: return ScreenSnapshot(
        appId = null,
        appName = null,
        blocked = false,
        locked = false,
        width = width,
        height = height,
        elements = emptyList(),
        texts = emptyList(),
      )

    val pkg = primaryRoot.packageName?.toString()?.take(200)
    val label = appLabel(service, pkg)
    if (PhoneControlGuard.isProtectedApp(pkg, label, service.packageName)) {
      return ScreenSnapshot(
        appId = pkg,
        appName = label,
        blocked = true,
        locked = false,
        width = width,
        height = height,
        elements = emptyList(),
        texts = emptyList(),
        protectedApp = true,
      )
    }
    if (PhoneControlGuard.isBlockedApp(pkg, label)) {
      return ScreenSnapshot(
        appId = null,
        appName = null,
        blocked = true,
        locked = false,
        width = width,
        height = height,
        elements = emptyList(),
        texts = emptyList(),
      )
    }

    // Walk all visible application windows of the foreground app (including dialogs / popup ads),
    // highest layer first. Any protected/blocked visible window immediately withholds the screen.
    val rootsToWalk = ArrayList<AccessibilityNodeInfo>(4)
    val addedRoots = HashSet<Int>()
    if (appWindows.isNotEmpty()) {
      for (win in appWindows) {
        val wRoot = win.root ?: continue
        val wPkg = wRoot.packageName?.toString()?.take(200)
        val wLabel = appLabel(service, wPkg)
        if (wPkg != null && wPkg != service.packageName) {
          if (PhoneControlGuard.isProtectedApp(wPkg, wLabel, service.packageName)) {
            return ScreenSnapshot(
              appId = wPkg,
              appName = wLabel,
              blocked = true,
              locked = false,
              width = width,
              height = height,
              elements = emptyList(),
              texts = emptyList(),
              protectedApp = true,
            )
          }
          if (PhoneControlGuard.isBlockedApp(wPkg, wLabel)) {
            return ScreenSnapshot(
              appId = null,
              appName = null,
              blocked = true,
              locked = false,
              width = width,
              height = height,
              elements = emptyList(),
              texts = emptyList(),
            )
          }
        }
        if (wPkg == pkg && addedRoots.add(System.identityHashCode(wRoot))) {
          rootsToWalk.add(wRoot)
        }
      }
    }
    if (rootsToWalk.isEmpty()) rootsToWalk.add(primaryRoot)

    val elements = ArrayList<SnapshotElement>()
    val texts = ArrayList<String>()
    val seenTexts = HashSet<String>()
    val seenCoordsByText = HashMap<String, ArrayList<Long>>()
    val bounds = Rect()
    val screenArea = width.toLong() * height.toLong()
    val deadlineMs = SystemClock.uptimeMillis() + MAX_CAPTURE_MS
    var visitedNodes = 0
    var budgetExhausted = false

    fun packCoord(cx: Int, cy: Int): Long = (cx.toLong() shl 32) or (cy.toLong() and 0xffffffffL)

    fun hasDuplicateNear(text: String, cx: Int, cy: Int): Boolean {
      val list = seenCoordsByText[text] ?: return false
      for (packed in list) {
        val ex = (packed shr 32).toInt()
        val ey = packed.toInt()
        if (kotlin.math.abs(ex - cx) + kotlin.math.abs(ey - cy) <= DEDUPE_PX) return true
      }
      return false
    }

    fun recordCoord(text: String, cx: Int, cy: Int) {
      if (text.isEmpty()) return
      seenCoordsByText.getOrPut(text) { ArrayList(2) }.add(packCoord(cx, cy))
    }

    // Single-pass walk: returns visible non-password text summary from this subtree so empty
    // clickable containers (e.g. Taobao/Weex search bars) inherit child labels with ZERO extra
    // cross-process Binder IPC calls.
    fun walk(node: AccessibilityNodeInfo, depth: Int): String {
      if (budgetExhausted || depth > MAX_DEPTH || (elements.size >= MAX_ELEMENTS && texts.size >= MAX_TEXTS)) {
        return ""
      }
      visitedNodes++
      if (visitedNodes > MAX_NODES || (visitedNodes and 31 == 0 && SystemClock.uptimeMillis() >= deadlineMs)) {
        budgetExhausted = true
        return ""
      }
      if (!node.isVisibleToUser) return ""
      node.getBoundsInScreen(bounds)
      val visibleArea = bounds.width() > 0 && bounds.height() > 0 &&
        bounds.right > 0 && bounds.bottom > 0 && bounds.left < width && bounds.top < height

      val isPassword = PhoneControlGuard.isPasswordNode(node)
      val ownText = nodeDisplayText(node, isPassword)
      val nodeArea = bounds.width().toLong() * bounds.height().toLong()
      val reasonableContainer = screenArea > 0 && nodeArea * 100L < screenArea * 55L
      val rectCopy = if (visibleArea) Rect(bounds) else null
      val cx = rectCopy?.centerX()?.coerceIn(0, width - 1) ?: 0
      val cy = rectCopy?.centerY()?.coerceIn(0, height - 1) ?: 0

      val interactive =
        node.isClickable ||
          node.isLongClickable ||
          node.isEditable ||
          node.isCheckable ||
          node.isScrollable ||
          isPassword

      var containerSlot = -1
      var containerNeedsLabel = false
      val viewIdName = node.viewIdResourceName

      if (visibleArea && rectCopy != null && interactive && elements.size < MAX_ELEMENTS) {
        val states = buildList(8) {
          if (node.isClickable) add("clickable")
          if (node.isLongClickable) add("long_clickable")
          if (node.isEditable) add("editable")
          if (node.isFocused) add("focused")
          if (node.isChecked) add("checked")
          if (node.isSelected) add("selected")
          if (!node.isEnabled) add("disabled")
          if (node.isScrollable) add("scrollable")
          if (isPassword) add("password")
        }
        val role = mapRole(node, isPassword)
        val id = elements.size + 1
        containerSlot = elements.size
        containerNeedsLabel = ownText.isEmpty() && !isPassword && !node.isScrollable && reasonableContainer
        elements.add(
          SnapshotElement(
            id = id,
            role = role,
            text = ownText,
            centerX = cx,
            centerY = cy,
            bounds = rectCopy,
            packageName = node.packageName?.toString(),
            viewId = viewIdName,
            isPassword = isPassword,
            isEditable = node.isEditable,
            states = states,
          ),
        )
        if (ownText.isNotEmpty()) {
          seenTexts.add(ownText)
          recordCoord(ownText, cx, cy)
        }
      } else if (visibleArea && rectCopy != null && !isPassword) {
        val tappableSize = rectCopy.width() >= 12 && rectCopy.height() >= 12 && reasonableContainer
        if (ownText.isNotEmpty()) {
          // Expose visible non-clickable text/image targets (OnTouchListener search bars, ad
          // "跳过"/"关闭" labels, Flutter/Weex text) as tappable elements with real coordinates.
          if (tappableSize && elements.size < MAX_ELEMENTS && !hasDuplicateNear(ownText, cx, cy)) {
            val states = if (!node.isEnabled) listOf("disabled") else emptyList()
            elements.add(
              SnapshotElement(
                id = elements.size + 1,
                role = mapRole(node, false),
                text = ownText,
                centerX = cx,
                centerY = cy,
                bounds = rectCopy,
                packageName = node.packageName?.toString(),
                viewId = viewIdName,
                isPassword = false,
                isEditable = false,
                states = states,
              ),
            )
            seenTexts.add(ownText)
            recordCoord(ownText, cx, cy)
          } else if (texts.size < MAX_TEXTS && seenTexts.add(ownText)) {
            texts.add(ownText)
          }
        } else if (
          tappableSize &&
          rectCopy.width() <= 320 &&
          rectCopy.height() <= 320 &&
          elements.size < MAX_ELEMENTS
        ) {
          // Icon-only close/skip/search views (e.g. ad "×" ImageView with OnTouchListener).
          val shortId = shortViewId(viewIdName)
          if (shortId != null && ACTIONABLE_VIEW_ID_REGEX.containsMatchIn(shortId)) {
            val tag = "[id:$shortId]"
            if (!hasDuplicateNear(tag, cx, cy)) {
              elements.add(
                SnapshotElement(
                  id = elements.size + 1,
                  role = mapRole(node, false),
                  text = tag,
                  centerX = cx,
                  centerY = cy,
                  bounds = rectCopy,
                  packageName = node.packageName?.toString(),
                  viewId = viewIdName,
                  isPassword = false,
                  isEditable = false,
                  states = if (!node.isEnabled) listOf("disabled") else emptyList(),
                ),
              )
              recordCoord(tag, cx, cy)
            }
          }
        }
      }

      val childCount = node.childCount
      val summary = StringBuilder()
      if (!isPassword && ownText.isNotEmpty()) {
        summary.append(ownText.take(MAX_DESCENDANT_TEXT_LEN))
      }
      for (i in 0 until childCount) {
        if (budgetExhausted) break
        val child = node.getChild(i) ?: continue
        val childText = walk(child, depth + 1)
        if (!isPassword && childText.isNotEmpty() && summary.length < MAX_DESCENDANT_TEXT_LEN) {
          if (summary.isNotEmpty()) summary.append(' ')
          summary.append(childText)
        }
      }

      if (containerSlot >= 0) {
        var resolved = if (containerNeedsLabel && summary.isNotEmpty()) {
          summary.toString().take(MAX_DESCENDANT_TEXT_LEN)
        } else {
          ownText
        }
        if (resolved.isEmpty() && !isPassword) {
          shortViewId(viewIdName)?.let { resolved = "[id:$it]" }
        }
        if (resolved != ownText && resolved.isNotEmpty()) {
          val el = elements[containerSlot]
          elements[containerSlot] = el.copy(text = resolved)
          seenTexts.add(resolved)
          recordCoord(resolved, el.centerX, el.centerY)
        }
      }

      return if (isPassword) "" else summary.toString().take(MAX_DESCENDANT_TEXT_LEN)
    }

    for (root in rootsToWalk) {
      if (budgetExhausted) break
      walk(root, 0)
    }
    return ScreenSnapshot(
      appId = pkg,
      appName = label,
      blocked = false,
      locked = false,
      width = width,
      height = height,
      elements = elements,
      texts = texts,
      windowTitle = activeWindowTitle(service),
    )
  }

  fun toWireMap(
    snapshot: ScreenSnapshot,
    screenshot: Map<String, String>? = null,
    screenshotStatus: String? = null,
  ): Map<String, Any?> {
    if (snapshot.blocked) {
      val named = HashMap<String, Any?>()
      if (snapshot.protectedApp) {
        snapshot.appId?.let { named["id"] = it }
        snapshot.appName?.let { named["name"] = it }
      }
      return mapOf(
        "app" to named,
        "blocked" to true,
        "elements" to emptyList<Any>(),
        "texts" to emptyList<String>(),
      )
    }
    val app = HashMap<String, Any?>()
    if (!snapshot.appId.isNullOrEmpty()) app["id"] = snapshot.appId
    if (!snapshot.appName.isNullOrEmpty()) app["name"] = snapshot.appName
    val out = HashMap<String, Any?>()
    out["app"] = app
    if (snapshot.locked) out["locked"] = true
    out["size"] = mapOf("width" to snapshot.width, "height" to snapshot.height)
    out["elements"] = snapshot.elements.map { el ->
      mapOf(
        "id" to el.id,
        "role" to el.role,
        "text" to el.text,
        "at" to mapOf("x" to el.centerX, "y" to el.centerY),
        "states" to el.states,
      )
    }
    out["texts"] = snapshot.texts
    if (screenshot != null) out["screenshot"] = screenshot
    if (screenshotStatus != null) out["screenshotStatus"] = screenshotStatus
    return out
  }

  /** Finds a live node matching bounds + role/viewId or focused editable fallback. */
  fun findLiveNodeForTarget(
    root: AccessibilityNodeInfo,
    target: SnapshotElement,
  ): AccessibilityNodeInfo? {
    val rect = Rect()
    var best: AccessibilityNodeInfo? = null
    var bestDist = Int.MAX_VALUE

    fun search(node: AccessibilityNodeInfo, depth: Int) {
      if (depth > MAX_DEPTH || !node.isVisibleToUser) return
      node.getBoundsInScreen(rect)
      if (!target.viewId.isNullOrEmpty() && node.viewIdResourceName == target.viewId) {
        val dist = kotlin.math.abs(rect.centerX() - target.centerX) +
          kotlin.math.abs(rect.centerY() - target.centerY)
        if (dist < bestDist) {
          bestDist = dist
          best = node
        }
      } else if (rect.contains(target.centerX, target.centerY)) {
        val matchesKind = (target.isEditable && node.isEditable) ||
          (!target.isEditable && (node.isClickable || node.isCheckable || node.isLongClickable))
        if (matchesKind) {
          val dist = kotlin.math.abs(rect.centerX() - target.centerX) +
            kotlin.math.abs(rect.centerY() - target.centerY)
          if (dist < bestDist) {
            bestDist = dist
            best = node
          }
        }
      }
      for (i in 0 until node.childCount) {
        val child = node.getChild(i) ?: continue
        search(child, depth + 1)
      }
    }

    search(root, 0)
    return best
  }

  fun findFocusedEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
    val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
    if (focused != null && (focused.isEditable || PhoneControlGuard.isPasswordNode(focused))) {
      return focused
    }
    var found: AccessibilityNodeInfo? = null
    fun walk(node: AccessibilityNodeInfo, depth: Int) {
      if (found != null || depth > MAX_DEPTH || !node.isVisibleToUser) return
      if (node.isFocused && (node.isEditable || PhoneControlGuard.isPasswordNode(node))) {
        found = node
        return
      }
      for (i in 0 until node.childCount) {
        val child = node.getChild(i) ?: continue
        walk(child, depth + 1)
      }
    }
    walk(root, 0)
    return found
  }

  private fun mapRole(node: AccessibilityNodeInfo, isPassword: Boolean): String {
    if (isPassword || node.isEditable) return "textfield"
    val cls = node.className?.toString()?.lowercase().orEmpty()
    return when {
      "switch" in cls || "toggle" in cls -> "switch"
      "checkbox" in cls -> "checkbox"
      "radiobutton" in cls -> "radio"
      "seekbar" in cls || "slider" in cls -> "slider"
      "edittext" in cls -> "textfield"
      "button" in cls -> "button"
      "tab" in cls -> "tab"
      "image" in cls -> "image"
      "recyclerview" in cls || "listview" in cls || "scrollview" in cls -> "list"
      "textview" in cls -> if (node.isClickable) "button" else "text"
      else -> if (node.isClickable) "button" else "view"
    }
  }
}

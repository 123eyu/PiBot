package space.pibot.android

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Rect
import android.os.Build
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
  private const val MAX_DEPTH = 30
  private const val MAX_ELEMENTS = 600
  private const val MAX_TEXTS = 200
  private const val MAX_TEXT_LEN = 500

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

  private fun activeAppWindow(service: AccessibilityService): AccessibilityWindowInfo? {
    val windows = service.windows
    if (windows.isNullOrEmpty()) return null
    return windows
      .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.root != null }
      .maxByOrNull { (if (it.isActive) 10_000 else 0) + (if (it.isFocused) 5_000 else 0) + it.layer }
  }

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
    val root = activeRoot(service)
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

    val pkg = root.packageName?.toString()?.take(200)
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

    val elements = ArrayList<SnapshotElement>()
    val texts = ArrayList<String>()
    val seenTexts = HashSet<String>()
    val bounds = Rect()

    fun walk(node: AccessibilityNodeInfo, depth: Int) {
      if (depth > MAX_DEPTH || (elements.size >= MAX_ELEMENTS && texts.size >= MAX_TEXTS)) return
      if (!node.isVisibleToUser) return
      node.getBoundsInScreen(bounds)
      val visibleArea = bounds.width() > 0 && bounds.height() > 0 &&
        bounds.right > 0 && bounds.bottom > 0 && bounds.left < width && bounds.top < height

      val isPassword = PhoneControlGuard.isPasswordNode(node)
      val rawText = if (isPassword) "" else node.text?.toString()?.trim().orEmpty()
      val contentDesc = node.contentDescription?.toString()?.trim().orEmpty()
      val hintText =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString()?.trim().orEmpty()
        else ""
      // Never return actual characters from password fields; expose only hint/description if safe.
      val displayText = (
        when {
          isPassword -> hintText.ifEmpty { contentDesc }
          rawText.isNotEmpty() -> rawText
          contentDesc.isNotEmpty() -> contentDesc
          else -> hintText
        }
      ).replace(Regex("\\s+"), " ").take(MAX_TEXT_LEN)

      val interactive =
        node.isClickable ||
          node.isLongClickable ||
          node.isEditable ||
          node.isCheckable ||
          node.isScrollable ||
          isPassword

      if (visibleArea && interactive && elements.size < MAX_ELEMENTS) {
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
        val rectCopy = Rect(bounds)
        val id = elements.size + 1
        elements.add(
          SnapshotElement(
            id = id,
            role = role,
            text = displayText,
            centerX = rectCopy.centerX().coerceIn(0, width - 1),
            centerY = rectCopy.centerY().coerceIn(0, height - 1),
            bounds = rectCopy,
            packageName = node.packageName?.toString(),
            viewId = node.viewIdResourceName,
            isPassword = isPassword,
            isEditable = node.isEditable,
            states = states,
          ),
        )
        if (displayText.isNotEmpty()) seenTexts.add(displayText)
      } else if (visibleArea && !isPassword && displayText.isNotEmpty() && texts.size < MAX_TEXTS) {
        if (seenTexts.add(displayText)) texts.add(displayText)
      }

      val childCount = node.childCount
      for (i in 0 until childCount) {
        val child = node.getChild(i) ?: continue
        walk(child, depth + 1)
      }
    }

    walk(root, 0)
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

import { MAC_STATIC_TEXT_SCRIPT } from "./mac-static-text-script.ts";

// Source of the resident macOS helper, run as `osascript -l JavaScript -e <source>`.
// Kept inline (not a file next to the bundle) so packaging needs no extra resource and the
// script cannot be swapped on disk. Derived from tools/probes/computer-use/feasibility/jxa/worker.jxa.
// Protocol: one JSON request per stdin line {id, op, ...}; one JSON reply per stdout line
// {id, ok, result | error}. Bridge pitfalls: NSUInteger/NSRange arrive as strings (Number()
// them), never CFRelease bridge-owned objects (osascript crashes), buffer stdin by bytes.
// Framework imports use single quotes: the package check scans bundles for import("…") and
// would read these as npm dependencies.
export const MAC_WORKER_SCRIPT = String.raw`
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.import('CoreGraphics');

var stdin = $.NSFileHandle.fileHandleWithStandardInput;
var stdout = $.NSFileHandle.fileHandleWithStandardOutput;
var pending = $.NSMutableData.data;
var NL = $("\n").dataUsingEncoding($.NSUTF8StringEncoding);

function readLine() {
  for (;;) {
    var bytes = Number(pending.length);
    if (bytes > 0) {
      var nl = pending.rangeOfDataOptionsRange(NL, 0, $.NSMakeRange(0, bytes));
      var at = Number(nl.location);
      if (Number(nl.length) > 0 && at < bytes) {
        var line = pending.subdataWithRange($.NSMakeRange(0, at));
        var rest = pending.subdataWithRange($.NSMakeRange(at + 1, bytes - at - 1));
        pending = $.NSMutableData.dataWithData(rest);
        return $.NSString.alloc.initWithDataEncoding(line, $.NSUTF8StringEncoding).js;
      }
    }
    var data = stdin.availableData;
    if (Number(data.length) === 0) return null;
    pending.appendData(data);
  }
}

function write(obj) {
  stdout.writeData($(JSON.stringify(obj) + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
}

function unwrapStr(v) {
  if (v === null || v === undefined) return undefined;
  try {
    var u = ObjC.unwrap(v);
    if (typeof u === "string") return u;
  } catch (e) { /* not every ObjC value unwraps to a string; "no name" is a valid answer here */ }
  return undefined;
}

// A display name resolves through LaunchServices by name; a reverse-DNS bundle ID resolves by ID
// (Finder lives outside the scanned folders). Either way the answer is the bundle LaunchServices
// actually holds, never the raw string, so an ID that names no installed app stays unresolved.
function resolveAppName(m) {
  var ws = $.NSWorkspace.sharedWorkspace;
  var path = unwrapStr(ws.fullPathForApplication(m.name));
  var byId = false;
  if (!path && /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(m.name)) {
    var url = ws.URLForApplicationWithBundleIdentifier(m.name);
    path = url && !url.isNil() ? unwrapStr(url.path) : undefined;
    byId = true;
  }
  if (!path) return null;
  var bundle = $.NSBundle.bundleWithPath(path);
  var id = bundle ? unwrapStr(bundle.bundleIdentifier) : undefined;
  if (!id) return null;
  return byId && id.toLowerCase() !== m.name.toLowerCase() ? null : id;
}

function appInfo(a) {
  return {
    pid: Number(a.processIdentifier),
    name: a.localizedName.js || "",
    id: a.bundleIdentifier.js || "",
    active: !!a.active,
  };
}

// Regular (Dock) apps only: background agents and helpers are not operable targets.
function apps() {
  var list = $.NSWorkspace.sharedWorkspace.runningApplications;
  var out = [];
  for (var i = 0; i < Number(list.count); i++) {
    var a = list.objectAtIndex(i);
    if (Number(a.activationPolicy) !== 0) continue;
    out.push(appInfo(a));
  }
  return out;
}

// Installed apps from the standard folders (and one level of sub-folders such as Utilities):
// Info.plist only, through NSBundle; needs no privacy permission and prompts nothing.
function installed(m) {
  var fm = $.NSFileManager.defaultManager;
  var out = [];
  var seen = {};
  var truncated = false;
  function str(v) {
    try { var u = ObjC.unwrap(v); return typeof u === "string" ? u : undefined; } catch (e) { return undefined; }
  }
  function add(path) {
    var b = $.NSBundle.bundleWithPath(path);
    if (!b) return;
    var id = b.bundleIdentifier.js;
    if (!id || seen[id.toLowerCase()]) return;
    seen[id.toLowerCase()] = true;
    var info = b.infoDictionary;
    var name = fm.displayNameAtPath(path).js.replace(/\.app$/, "");
    var app = { id: id, name: name || id };
    var category = info ? str(info.objectForKey("LSApplicationCategoryType")) : undefined;
    if (category) app.osCategory = category;
    var icon = info ? str(info.objectForKey("CFBundleIconFile")) : undefined;
    if (icon) {
      var iconPath = path + "/Contents/Resources/" + (/\.icns$/.test(icon) ? icon : icon + ".icns");
      if (fm.fileExistsAtPath(iconPath)) app.iconPath = iconPath;
    }
    out.push(app);
  }
  function scan(dir, depth) {
    var items = fm.contentsOfDirectoryAtPathError(dir, null);
    if (!items) return;
    for (var i = 0; i < Number(items.count); i++) {
      if (out.length >= m.limit) { truncated = true; return; }
      var item = items.objectAtIndex(i).js;
      if (item.charAt(0) === ".") continue;
      var path = dir + "/" + item;
      if (/\.app$/.test(item)) add(path);
      else if (depth > 0) scan(path, depth - 1);
    }
  }
  // An entry naming a bundle itself (Finder.app) is added as is; folders are scanned.
  for (var d = 0; d < m.dirs.length && !truncated; d++) {
    if (/\.app$/.test(m.dirs[d])) add(m.dirs[d]);
    else scan(m.dirs[d], 1);
  }
  return { apps: out, truncated: truncated };
}

function frontmost() {
  var a = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  return a ? appInfo(a) : null;
}

var ANY_INPUT = 0xffffffff;
function session() {
  var d = ObjC.castRefToObject($.CGSessionCopyCurrentDictionary());
  var locked = d ? d.objectForKey("CGSSessionScreenIsLocked") : null;
  return {
    hid: $.CGEventSourceSecondsSinceLastEventType($.kCGEventSourceStateHIDSystemState, ANY_INPUT),
    locked: locked ? ObjC.unwrap(locked) === true : false,
  };
}

// macOS 27 draws the Dock in one transparent, click-through window covering the whole display
// (layer 20, alpha 1), also while it is hidden. Only its bar (the Dock's AX children) is really
// there; when the bar cannot be read, the whole window counts (refuse rather than misclick).
function dockShell() {
  var app = $.NSRunningApplication.runningApplicationsWithBundleIdentifier($("com.apple.dock")).firstObject;
  if (!app || app.isNil()) return null;
  var pid = Number(app.processIdentifier);
  var bars = [];
  try {
    var kids = attr($.AXUIElementCreateApplication(pid), "AXChildren");
    if (!kids) return { pid: pid, bars: null };
    for (var i = 0; i < Number(kids.count); i++) {
      var el = kids.objectAtIndex(i);
      var p = attr(el, "AXPosition");
      var s = attr(el, "AXSize");
      var a = p && axPoint(p);
      var b = s && axPoint(s);
      if (!a || !b) return { pid: pid, bars: null };
      bars.push({ x: a.x, y: a.y, width: b.w, height: b.h });
    }
  } catch (e) {
    return { pid: pid, bars: null };
  }
  return { pid: pid, bars: bars };
}
// Display rectangles in window-server coordinates (top-left origin of the main display).
function displayRects() {
  var screens = $.NSScreen.screens;
  var mainHeight = screens.objectAtIndex(0).frame.size.height;
  var out = [];
  for (var i = 0; i < Number(screens.count); i++) {
    var f = screens.objectAtIndex(i).frame;
    out.push({ x: f.origin.x, y: mainHeight - f.origin.y - f.size.height, width: f.size.width, height: f.size.height });
  }
  return out;
}
function fullDisplay(b, displays) {
  for (var i = 0; i < displays.length; i++) {
    var d = displays[i];
    if (Math.abs(b.X - d.x) < 1 && Math.abs(b.Y - d.y) < 1 &&
        Math.abs(b.Width - d.width) < 1 && Math.abs(b.Height - d.height) < 1) return true;
  }
  return false;
}
function inRect(x, y, r) {
  return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
}
// Topmost visible window under a global point (window-server metadata, no pixels).
// CGWindowLevelForKey(kCGCursorWindowLevelKey).
var CURSOR_LAYER = 2147483630;
function windowAt(m) {
  var displays, shell;
  var list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0));
  for (var i = 0; i < Number(list.count); i++) {
    var w = list.objectAtIndex(i);
    var b = ObjC.deepUnwrap(w.objectForKey("kCGWindowBounds"));
    if (!(m.x >= b.X && m.x < b.X + b.Width && m.y >= b.Y && m.y < b.Y + b.Height)) continue;
    var alpha = Number(ObjC.unwrap(w.objectForKey("kCGWindowAlpha")));
    if (alpha === 0) continue;
    // The window server lists the mouse pointer as a small window at the cursor level at times;
    // resting on a target point it made the target look covered. It never takes input.
    if (Number(ObjC.unwrap(w.objectForKey("kCGWindowLayer"))) === CURSOR_LAYER) continue;
    var pid = Number(ObjC.unwrap(w.objectForKey("kCGWindowOwnerPID")));
    // The bot's own frame and pointer lie right over the window it works in, at that window's own
    // level, and let every click through. Of our windows at that level only they are kept out of
    // screen captures (sharing state 0).
    if (pid === m.own && Number(ObjC.unwrap(w.objectForKey("kCGWindowLayer"))) === 0 &&
        Number(ObjC.unwrap(w.objectForKey("kCGWindowSharingState"))) === 0) continue;
    if (pid === m.floating && Number(ObjC.unwrap(w.objectForKey("kCGWindowLayer"))) > 0) continue;
    if (fullDisplay(b, displays || (displays = displayRects()))) {
      shell = shell === undefined ? dockShell() : shell;
      if (shell && shell.pid === pid && shell.bars &&
          !shell.bars.some(function (r) { return inRect(m.x, m.y, r); })) continue;
    }
    return {
      pid: pid,
      windowId: String(ObjC.unwrap(w.objectForKey("kCGWindowNumber"))),
      layer: Number(ObjC.unwrap(w.objectForKey("kCGWindowLayer"))),
    };
  }
  return null;
}

// Every visible window of every layer, front to back (window-server metadata, no pixels): the
// menu bar, notifications and other overlays that Cua's layer-0 list leaves out.
var LIST_ON_SCREEN_NO_DESKTOP = 1 | 16;
function screenWindows() {
  var list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(LIST_ON_SCREEN_NO_DESKTOP, 0));
  var out = [];
  var displays = displayRects(), shell;
  for (var i = 0; i < Number(list.count); i++) {
    var w = list.objectAtIndex(i);
    if (Number(ObjC.unwrap(w.objectForKey("kCGWindowAlpha"))) === 0) continue;
    var b = ObjC.deepUnwrap(w.objectForKey("kCGWindowBounds"));
    var pid = Number(ObjC.unwrap(w.objectForKey("kCGWindowOwnerPID")));
    var entry = {
      id: String(ObjC.unwrap(w.objectForKey("kCGWindowNumber"))),
      pid: pid,
      layer: Number(ObjC.unwrap(w.objectForKey("kCGWindowLayer"))),
      x: b.X, y: b.Y, width: b.Width, height: b.Height,
    };
    if (fullDisplay(b, displays)) {
      shell = shell === undefined ? dockShell() : shell;
      // The Dock shell only covers its bar: list the bar's bounding box instead (an empty bar,
      // e.g. while hidden off-screen, keeps a zero-size entry). Unreadable keeps the whole window.
      if (shell && shell.pid === pid && shell.bars) {
        var r = shell.bars.reduce(function (u, q) {
          if (!u) return { x: q.x, y: q.y, width: q.width, height: q.height };
          var x = Math.min(u.x, q.x), y = Math.min(u.y, q.y);
          return { x: x, y: y, width: Math.max(u.x + u.width, q.x + q.width) - x,
            height: Math.max(u.y + u.height, q.y + q.height) - y };
        }, null) || { x: b.X, y: b.Y, width: 0, height: 0 };
        entry.x = r.x; entry.y = r.y; entry.width = r.width; entry.height = r.height;
      }
    }
    out.push(entry);
  }
  return out;
}

function subroleOf(el) {
  var ref = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $("AXSubrole"), ref) !== 0 || !ref[0]) return undefined;
  return unwrapStr(ObjC.castRefToObject(ref[0]));
}

function roleOf(el) {
  var ref = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $("AXRole"), ref) !== 0 || !ref[0]) return undefined;
  return unwrapStr(ObjC.castRefToObject(ref[0]));
}

function isSecure(el) {
  return subroleOf(el) === "AXSecureTextField" || roleOf(el) === "AXSecureTextField";
}

function attr(el, name) {
  var ref = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(name), ref) !== 0 || !ref[0]) return null;
  return ObjC.castRefToObject(ref[0]);
}

// Chromium's hit test and focus land on the inner editor of an <input type=password>, not on
// the AXSecureTextField itself, so look a few parents up (a test session: Cua reported the
// field as a plain AXTextField and a direct hit test missed it).
function secureNear(el) {
  for (var i = 0; el && i < 4; i++) {
    if (isSecure(el)) return true;
    el = attr(el, "AXParent");
  }
  return false;
}

// Roles that can receive typed text. A Chromium input is reported through an inner editor, so
// the focused element or one of its few parents has to carry the role (same walk as secureNear).
var TEXT_ROLES = { AXTextField: 1, AXTextArea: 1, AXComboBox: 1, AXSearchField: 1, AXSecureTextField: 1 };
function textNear(el) {
  for (var i = 0; el && i < 4; i++) {
    if (TEXT_ROLES[roleOf(el)] === 1) return true;
    el = attr(el, "AXParent");
  }
  return false;
}

// Focused element of the app, and optionally the element at a global point. Also reports what
// actually holds the keyboard: a background Chromium app publishes no AXFocusedUIElement
// (measured: focus sat in a password field while the app was behind another window, and the old
// boolean answered "not a password field" for a receiver it could not see, so free-form keys went
// into that field). The caller lets text through only for a proven text input.
function secureFocus(m) {
  var app = $.AXUIElementCreateApplication(m.pid);
  var focused = attr(app, "AXFocusedUIElement");
  var secure = secureNear(focused);
  var hit = false;
  if (!secure && m.x !== undefined) {
    var at = Ref();
    if ($.AXUIElementCopyElementAtPosition(app, m.x, m.y, at) === 0 && at[0]) {
      hit = true;
      secure = secureNear(ObjC.castRefToObject(at[0]));
    }
  }
  return { secure: secure, focus: !focused ? "none" : textNear(focused) ? "text" : "other", hit: hit };
}

// Asked of the app itself, so a window of another app above it does not matter.
function sourceListAt(m) {
  var app = $.AXUIElementCreateApplication(m.pid), at = Ref();
  if ($.AXUIElementCopyElementAtPosition(app, m.x, m.y, at) !== 0 || !at[0]) return false;
  var el = ObjC.castRefToObject(at[0]);
  for (var i = 0; el && i < 8; i++) {
    var role = roleOf(el);
    if (role === "AXOutline" || role === "AXTable") {
      var columns = attr(el, "AXColumns");
      return !!columns && Number(columns.count) === 1 && !attr(el, "AXHeader");
    }
    el = attr(el, "AXParent");
  }
  return false;
}

// Whether the app itself takes itself for the active one; true when it does not say.
function countsAsActive(m) {
  var on = attr($.AXUIElementCreateApplication(m.pid), "AXFrontmost");
  return !on || Number(ObjC.unwrap(on)) === 1;
}

// Whether the system's AutoFill panel lies over this window. It shows the person's own data: only its
// owner and its place are looked at. The names come in one call, since most windows are not it.
function autofillPanel(m) {
  var list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(LIST_ON_SCREEN_NO_DESKTOP, 0));
  var owner = $("AutoFillPanelService"), b = m.window;
  if (!list.valueForKey("kCGWindowOwnerName").containsObject(owner)) return false;
  for (var i = 0; i < Number(list.count); i++) {
    var w = list.objectAtIndex(i);
    if (ObjC.unwrap(w.objectForKey("kCGWindowOwnerName")) !== "AutoFillPanelService") continue;
    if (Number(ObjC.unwrap(w.objectForKey("kCGWindowAlpha"))) === 0) continue;
    var r = ObjC.deepUnwrap(w.objectForKey("kCGWindowBounds"));
    if (r.X < b.x + b.width && r.X + r.Width > b.x && r.Y < b.y + b.height && r.Y + r.Height > b.y)
      return true;
  }
  return false;
}

// The text field of a web page at a point and the buttons inside it: names and places only, never
// what the field holds. With focus the field gets the keyboard first.
function fieldAt(m) {
  var app = $.AXUIElementCreateApplication(m.pid), at = Ref();
  if ($.AXUIElementCopyElementAtPosition(app, m.x, m.y, at) !== 0 || !at[0]) return null;
  var place = function (el) {
    var position = attr(el, "AXPosition"), size = attr(el, "AXSize");
    var p = position && axPoint(position), s = size && axPoint(size);
    return p && s ? { x: p.x, y: p.y, width: s.w, height: s.h } : null;
  };
  var field = null, page = false, el = ObjC.castRefToObject(at[0]);
  for (var i = 0; el && i < 60 && !page; i++) {
    var role = roleOf(el);
    if (role === "AXWebArea") page = true;
    else if (!field && /^AX(TextField|TextArea|ComboBox|SearchField)$/.test(role)) field = el;
    el = attr(el, "AXParent");
  }
  var frame = field && page ? place(field) : null;
  if (!frame) return null;
  if (m.focus) $.AXUIElementSetAttributeValue(field, $("AXFocused"), $.NSNumber.numberWithBool(true));
  var on = attr(field, "AXFocused"), children = attr(field, "AXChildren"), buttons = [];
  for (var j = 0; children && j < Number(children.count) && j < 20; j++) {
    var child = children.objectAtIndex(j);
    if (roleOf(child) !== "AXButton") continue;
    var name = attr(child, "AXTitle"), box = place(child);
    if (!name || !name.js) name = attr(child, "AXDescription");
    if (box) buttons.push({ label: name && typeof name.js === "string" ? name.js.slice(0, 200) : "", frame: box });
  }
  return { frame: frame, focused: !!on && Number(on) === 1, buttons: buttons };
}

function axPoint(v) {
  var text = ObjC.castRefToObject($.CFCopyDescription(v)).js;
  var p = /x:([-\d.]+) y:([-\d.]+)/.exec(text);
  var s = /w:([-\d.]+) h:([-\d.]+)/.exec(text);
  if (p) return { x: +p[1], y: +p[2] };
  if (s) return { w: +s[1], h: +s[2] };
  return null;
}

// The text field at a point. Behind another window Safari sometimes finds something of its own there
// instead, for up to a second after keys went in; then the focused field counts if it is there.
function textFieldAt(app, x, y) {
  var at = Ref();
  var field = null;
  if ($.AXUIElementCopyElementAtPosition(app, x, y, at) === 0 && at[0]) field = ObjC.castRefToObject(at[0]);
  for (var i = 0; field && TEXT_ROLES[roleOf(field)] !== 1; i++)
    field = i < 4 ? attr(field, "AXParent") : null;
  if (field) return field;
  field = attr(app, "AXFocusedUIElement");
  if (!field || TEXT_ROLES[roleOf(field)] !== 1) return null;
  var position = attr(field, "AXPosition"), size = attr(field, "AXSize");
  var p = position && axPoint(position), s = size && axPoint(size);
  return p && s && x >= p.x && y >= p.y && x <= p.x + s.w && y <= p.y + s.h ? field : null;
}

// Behind another window Chromium and Safari name no focused element for the app, while the field of
// the page still says itself whether it has the focus. So when the app names nothing, the text field
// at the asked point counts, only if it says so and lies in the asked window.
function fieldWithFocus(app, m) {
  var field = textFieldAt(app, m.at.x, m.at.y);
  var on = field && attr(field, "AXFocused");
  if (!on || Number(ObjC.unwrap(on)) !== 1) return null;
  var up = attr(field, "AXParent");
  for (var j = 0; up && j < 60 && roleOf(up) !== "AXWindow"; j++) up = attr(up, "AXParent");
  return up && roleOf(up) === "AXWindow" && sameFrame(up, m.window) ? field : null;
}

// Whether the text field lies in a page of the asked window, and whether WebKit shows that page.
function pageOf(m, field) {
  var up = attr(field, "AXParent"), web = false;
  for (var i = 0; up && i < 60; i++) {
    var role = roleOf(up);
    if (role === "AXWebArea") web = true;
    if (role === "AXWindow") break;
    up = attr(up, "AXParent");
  }
  if (!web || !up || !sameFrame(up, m.window)) return null;
  var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(m.pid);
  var id = app && app.bundleIdentifier && app.bundleIdentifier.js;
  var names = Ref();
  if ($.AXUIElementCopyAttributeNames(field, names) !== 0 || !names[0]) return null;
  var chromium = ObjC.castRefToObject(names[0]).containsObject($("ChromeAXNodeId"));
  return { webkit: !chromium && !/^org\.mozilla\./.test(id || "") };
}
// Whether writing the whole text of the field anew does harm: in formatted text, whose parts are
// its children (a plain field, one or several lines, has none), and in a filled field of WebKit.
function wholeTextHarms(m) {
  var field = textFieldAt($.AXUIElementCreateApplication(m.pid), m.x, m.y);
  if (!field || secureNear(field)) return false;
  var value = attr(field, "AXValue");
  if (value && typeof value.js === "string" && !value.js.trim()) return false;
  var parts = attr(field, "AXChildren"), page = pageOf(m, field);
  return !!(page && page.webkit) || (!!parts && Number(parts.count) > 0);
}

function selectedIn(field) {
  var range = attr(field, "AXSelectedTextRange");
  var part = range && /location:(\d+) length:(\d+)/.exec(ObjC.castRefToObject($.CFCopyDescription(range)).js);
  return part ? { start: +part[1], length: +part[2] } : null;
}
function selectIn(field, start, length) {
  var bytes = [start, length].map(function (n) {
    for (var i = 0, out = ""; i < 8; i++, n = Math.floor(n / 256)) out += String.fromCharCode(n % 256);
    return out;
  }).join("");
  var data = $(bytes).dataUsingEncoding($.NSISOLatin1StringEncoding);
  var range = ObjC.castRefToObject($.AXValueCreate(4, data.bytes));
  $.AXUIElementSetAttributeValue(field, $("AXSelectedTextRange"), range);
}
// A plain field of a WebKit page, for replacing its text (see mac.ts). "look": what it holds.
// "select": all of it, only with the focus (or, with m.focus, giving it) and while it holds what was
// read. "read": what it holds, once that is no longer what it was. "write": a new value, only with
// the focus and while it holds what was read. With m.quiet nothing is done when the person used
// mouse or keyboard in that many milliseconds. Every answer tells text, focus and how long ago that was.
var pageFieldHeld = null;
function pageField(m) {
  // The later steps go on with the very field of the first one while the page still has it.
  var field = m.again && pageFieldHeld && roleOf(pageFieldHeld) ? pageFieldHeld : null;
  if (m.quiet !== undefined && !field) return null;
  field = field || textFieldAt($.AXUIElementCreateApplication(m.pid), m.at.x, m.at.y);
  pageFieldHeld = field;
  var page = field && pageOf(m, field);
  if (!page || !page.webkit) return null;
  if (secureNear(field)) return { status: "secure", value: "" };
  var text = function () {
    var value = attr(field, "AXValue");
    return value && typeof value.js === "string" ? value.js : null;
  };
  var focused = function () {
    var on = attr(field, "AXFocused");
    return !!on && Number(ObjC.unwrap(on)) === 1;
  };
  var idle = function () {
    return $.CGEventSourceSecondsSinceLastEventType($.kCGEventSourceStateHIDSystemState, ANY_INPUT) * 1000;
  };
  var answer = function (status) {
    var now = text();
    if (now === null) return { status: "unsure", value: "" };
    return { status: status, value: now, focused: focused(), idle: idle() };
  };
  // What was read before holds the first 2000 characters.
  var same = function (now) { return now === m.was || (m.was.length === 2000 && now.slice(0, 2000) === m.was); };
  if (m.step === "look") return answer("read");
  if (m.step === "read") {
    var still = function () { var now = text(); return now === "" || now === m.was; };
    for (var n = 0; n < 15 && still(); n++) $.NSThread.sleepForTimeInterval(0.02);
    return answer("read");
  }
  var held = text();
  if (held === null) return answer("unsure");
  if (!same(held)) return answer("changed");
  if (m.quiet !== undefined && !(idle() > m.quiet)) return answer("person");
  if (m.step === "write") {
    if (!focused()) return answer("unfocused");
    $.AXUIElementSetAttributeValue(field, $("AXValue"), $(m.value));
    for (var w = 0; w < 15 && (text() === "" || text() === m.was); w++) $.NSThread.sleepForTimeInterval(0.02);
    return answer("written");
  }
  // Formatted text cannot be selected whole, and no field that a page moves on from holds any.
  var parts = attr(field, "AXChildren");
  if (roleOf(field) === "AXTextArea" && parts && Number(parts.count) > 0) return null;
  if (m.focus) $.AXUIElementSetAttributeValue(field, $("AXFocused"), $.NSNumber.numberWithBool(true));
  for (var k = 0; m.focus && k < 10 && !focused(); k++) $.NSThread.sleepForTimeInterval(0.01);
  var length = Number($(held).length);
  if (length) selectIn(field, 0, length);
  var all = selectedIn(field);
  if (length && (!all || all.start !== 0 || all.length !== length)) return answer("unsure");
  held = text();
  if (held === null || !same(held)) return answer("changed");
  if (m.quiet !== undefined && !(idle() > m.quiet)) return answer("person");
  return answer(focused() ? "selected" : "unfocused");
}

// Unlike secureFocus's hit test, these facts describe only the actual keyboard receiver.
function focusedInput(m, withValue) {
  var app = $.AXUIElementCreateApplication(m.pid);
  var el = attr(app, "AXFocusedUIElement") || (m.at && m.window ? fieldWithFocus(app, m) : null);
  if (!el) return null;
  var role = roleOf(el);
  var subrole = subroleOf(el);
  var position = attr(el, "AXPosition");
  var size = attr(el, "AXSize");
  // Plain text areas have no subrole; a password field always reports AXSecureTextField.
  if (!role || !position || !size) return null;
  var p = axPoint(position);
  var s = axPoint(size);
  if (!p || !s) return null;
  var result = { role: role, subrole: subrole || "", secure: secureNear(el),
    frame: { x: p.x, y: p.y, width: s.w, height: s.h } };
  // Finder edits a file name in a small window of its own: that field hangs directly from the
  // app, which then reports no focused window.
  var parent = role === "AXTextField" ? attr(el, "AXParent") : null;
  if (parent && roleOf(parent) === "AXApplication" &&
      !attr(app, "AXFocusedWindow")) {
    result.inlineEditor = true;
    // Which part of the name typing would replace. A file name only, never another field's text.
    var name = result.secure ? null : attr(el, "AXValue");
    var part = name ? attr(el, "AXSelectedText") : null;
    if (name && part && typeof name.js === "string" && typeof part.js === "string" &&
        name.js.length <= 1024) result.editing = { name: name.js, selected: part.js };
  }
  // A list may take typed text without a password check, but only one of the app's own: a page can
  // call anything a list. Said only when the walk up reached the window without meeting a page.
  if (/^AX(Outline|Table|List|Browser)$/.test(role)) {
    var up = attr(el, "AXParent");
    for (var i = 0; up && i < 40; i++) {
      var above = roleOf(up);
      if (!above || above === "AXWebArea") break;
      if (above === "AXWindow") { result.nativeList = true; break; }
      up = attr(up, "AXParent");
    }
  }
  var b = m.window;
  // Read only the verified receiver in this window; never fetch a password's AXValue.
  if (withValue && b && !result.secure && !/secure|password/i.test(role + " " + subrole) &&
      p.x >= b.x && p.y >= b.y && p.x + s.w <= b.x + b.width && p.y + s.h <= b.y + b.height) {
    var value = attr(el, "AXValue");
    if (value && Number($.CFGetTypeID(value)) === Number($.CFStringGetTypeID())) {
      result.value = value.substringToIndex(Math.min(2000, Number($.CFStringGetLength(value)))).js;
    }
  }
  return result;
}
function focusedValue(m) { return focusedInput(m, true); }

// The text field with the keyboard, whole or not at all, and the clipboard's change count: whether
// a paste that has to be sent again still goes to the same place. Web content is left out: what it
// says about itself can be older than what it shows.
function pasteField(m) {
  var app = $.AXUIElementCreateApplication(m.pid);
  var el = attr(app, "AXFocusedUIElement"), role = el && roleOf(el);
  if (!role || !/^AX(TextField|TextArea|ComboBox)$/.test(role) || secureNear(el)) return null;
  var up = attr(el, "AXParent"), own = false;
  for (var i = 0; up && i < 40; i++) {
    var above = roleOf(up);
    if (!above || above === "AXWebArea") return null;
    if (above === "AXWindow") { own = sameFrame(up, m.window); break; }
    up = attr(up, "AXParent");
  }
  if (!own) return null;
  var position = attr(el, "AXPosition"), size = attr(el, "AXSize");
  var p = position && axPoint(position), s = size && axPoint(size);
  var value = attr(el, "AXValue"), range = attr(el, "AXSelectedTextRange");
  if (!p || !s || !value || !range) return null;
  if (Number($.CFGetTypeID(value)) !== Number($.CFStringGetTypeID())) return null;
  if (Number($.CFStringGetLength(value)) > 100000 || typeof value.js !== "string") return null;
  var part = /location:(\d+) length:(\d+)/.exec(ObjC.castRefToObject($.CFCopyDescription(range)).js);
  if (!part) return null;
  return { role: role, frame: { x: p.x, y: p.y, width: s.w, height: s.h }, value: value.js,
    start: +part[1], length: +part[2],
    clipboard: Number($.NSPasteboard.generalPasteboard.changeCount) };
}

// Whether the person has this app in front with the keyboard in another of its windows. A sheet
// belongs to the window it hangs from. Windows lying exactly on each other are told apart by the
// window server's order.
function keyboardElsewhere(m) {
  var front = frontmost();
  if (!front || front.pid !== m.pid) return { elsewhere: false };
  var app = $.AXUIElementCreateApplication(m.pid);
  var win = attr(app, "AXFocusedWindow");
  for (var i = 0; win && roleOf(win) === "AXSheet" && i < 4; i++) win = attr(win, "AXParent");
  var same = function (x, y, w, h) {
    return Math.abs(x - m.x) <= 2 && Math.abs(y - m.y) <= 2 &&
      Math.abs(w - m.width) <= 2 && Math.abs(h - m.height) <= 2;
  };
  // undefined when the window does not say where it is.
  var there = function (el) {
    var position = attr(el, "AXPosition"), size = attr(el, "AXSize");
    var p = position && axPoint(position), s = size && axPoint(size);
    return p && s ? same(p.x, p.y, s.w, s.h) : undefined;
  };
  var here = win ? there(win) : undefined;
  if (here === undefined) return { elsewhere: false };
  if (!here) return { elsewhere: true };
  // Listing the whole screen takes about 0.1 s: only for two windows in the same place.
  var windows = attr(app, "AXWindows"), twins = 0;
  for (var j = 0; windows && j < Number(windows.count); j++)
    if (there(windows.objectAtIndex(j))) twins++;
  if (twins < 2) return { elsewhere: false };
  var all = screenWindows().filter(function (w) {
    return w.pid === m.pid && w.layer === 0 && same(w.x, w.y, w.width, w.height);
  });
  return { elsewhere: all.length > 0 && all[0].id !== m.windowId };
}

// Which windows of an app its shortcuts and menu items go to, a sheet counting as the window it
// hangs from. With m.make the window meant becomes the main one first, without activating the app,
// and never while the person has this app in front: that would move their keyboard.
function commandWindow(m) {
  var app = $.AXUIElementCreateApplication(m.pid);
  var base = function (el) {
    for (var i = 0; el && roleOf(el) === "AXSheet" && i < 4; i++) el = attr(el, "AXParent");
    return el;
  };
  var main, key;
  var read = function () {
    main = base(attr(app, "AXMainWindow"));
    key = base(attr(app, "AXFocusedWindow"));
  };
  var windows = attr(app, "AXWindows"), alike = [];
  for (var i = 0; windows && i < Number(windows.count); i++) {
    var win = base(windows.objectAtIndex(i));
    if (win && sameFrame(win, m)) alike.push(win);
  }
  var titled = alike.filter(function (w) {
    var title = attr(w, "AXTitle");
    return !!title && title.js === m.title;
  });
  var target = alike.length === 1 ? alike[0] : titled.length === 1 ? titled[0] : null;
  var is = function (w) { return !!w && !!target && !!$.CFEqual(w, target); };
  // A panel can hold the keyboard but is never the main window; menu items go to the main one.
  var ready = function () {
    read();
    return is(key) && (is(main) || (!m.menu && subroleOf(target) !== "AXStandardWindow"));
  };
  var ok = ready();
  if (!ok && target && m.make) {
    var front = frontmost();
    if (m.raised || !front || front.pid !== m.pid) {
      $.AXUIElementSetAttributeValue(target, $("AXMain"), $.NSNumber.numberWithBool(true));
      for (var n = 0; n < 10 && !(ok = ready()); n++) $.NSThread.sleepForTimeInterval(0.03);
    }
  }
  var said = function (w) {
    var position = w && attr(w, "AXPosition"), size = w && attr(w, "AXSize");
    var p = position && axPoint(position), s = size && axPoint(size);
    if (!p || !s) return null;
    var title = attr(w, "AXTitle");
    return { title: title && typeof title.js === "string" ? title.js : "",
      x: p.x, y: p.y, width: s.w, height: s.h };
  };
  return { ready: ok, twins: !target && alike.length > 1, main: said(main), key: said(key) };
}

// The help text an app gives a menu item, which can say why it is greyed out.
function menuHelp(m) {
  var plain = function (s) { return String(s || "").replace(/(\u2026|\.\.\.)$/, "").trim().toLowerCase(); };
  var at = attr($.AXUIElementCreateApplication(m.pid), "AXMenuBar");
  for (var i = 0; at && i < m.path.length; i++) {
    var kids = attr(at, "AXChildren"), found = null;
    // Between a title and its items lies the menu itself.
    if (i && kids && Number(kids.count) === 1 && roleOf(kids.objectAtIndex(0)) === "AXMenu")
      kids = attr(kids.objectAtIndex(0), "AXChildren");
    for (var j = 0; kids && !found && j < Math.min(300, Number(kids.count)); j++) {
      var title = attr(kids.objectAtIndex(j), "AXTitle");
      if (title && plain(title.js) === plain(m.path[i])) found = kids.objectAtIndex(j);
    }
    at = found;
  }
  var help = at && attr(at, "AXHelp");
  return { help: help && typeof help.js === "string" ? help.js.slice(0, 300) : "" };
}

// Accessibility questions with one end for all of them. An app that hangs answers each question
// only at its own time limit, and an element met on the way has none of its own: it would wait for
// the system's, seconds long. So every question gets what is left, and none is asked after that.
function askWithin(budgetMs) {
  var end = Date.now() + budgetMs, all = $.AXUIElementCreateSystemWide();
  var ask = {
    late: function () { return Date.now() >= end; },
    attr: function (el, name) {
      var left = end - Date.now();
      if (!el || left < 1) return null;
      $.AXUIElementSetMessagingTimeout(all, left / 1000);
      $.AXUIElementSetMessagingTimeout(el, left / 1000);
      return attr(el, name);
    },
    text: function (el, name) { return unwrapStr(ask.attr(el, name)); },
    frame: function (el) {
      var position = ask.attr(el, "AXPosition"), size = ask.attr(el, "AXSize");
      var p = position && axPoint(position), s = size && axPoint(size);
      return p && s ? { x: p.x, y: p.y, width: s.w, height: s.h } : null;
    },
    // Back to the system's own limit for whatever is asked next.
    done: function () { $.AXUIElementSetMessagingTimeout(all, 0); },
  };
  return ask;
}

// The app's own windows that the system calls a dialog or modal, also when one is only named as the
// focused or main window. Shown texts and names of buttons; what a field holds is never read.
// Asked on most reads: an app that answers slowly is not waited for, and what is known by then counts.
function ownDialogs(m) {
  try { ObjC.bindFunction("_AXUIElementGetWindow", ["int", ["id", "unsigned int *"]]); } catch (e) {}
  var idOf = function (el) {
    try { var id = Ref(); return $._AXUIElementGetWindow(el, id) === 0 && Number(id[0]) > 0 ? String(id[0]) : undefined; }
    catch (e) { return undefined; }
  };
  var app = $.AXUIElementCreateApplication(m.pid), wins = [], out = [], ask = askWithin(m.budgetMs), late = ask.late;
  var add = function (el) {
    if (!el || late()) return;
    if (ask.text(el, "AXRole") !== "AXWindow") return;
    for (var i = 0; i < wins.length; i++) if (wins[i].isEqual(el)) return;
    wins.push(el);
  };
  add(ask.attr(app, "AXFocusedWindow"));
  add(ask.attr(app, "AXMainWindow"));
  var all = ask.attr(app, "AXWindows");
  for (var i = 0; all && i < Number(all.count) && i < 40 && !late(); i++) add(all.objectAtIndex(i));
  wins.forEach(function (win) {
    if (late()) return;
    var flag = ask.attr(win, "AXModal"), modal = !!flag && Number(ObjC.unwrap(flag)) === 1;
    if (!modal && !/^AX(?:System)?Dialog$/.test(ask.text(win, "AXSubrole") || "")) return;
    var bounds = ask.frame(win);
    if (!bounds) return;
    var d = { windowId: idOf(win), title: unwrapStr(ask.attr(win, "AXTitle")) || "", modal: modal,
      bounds: bounds,
      texts: [], buttons: [], fields: 0, parts: 0, work: false, busy: false };
    var queue = [win];
    while (queue.length && d.parts < 80 && !late()) {
      var kids = ask.attr(queue.shift(), "AXChildren");
      for (var k = 0; kids && k < Number(kids.count) && d.parts < 80 && !late(); k++) {
        var el = kids.objectAtIndex(k), role = ask.text(el, "AXRole") || "";
        d.parts++;
        if (role === "AXStaticText") d.texts.push(unwrapStr(ask.attr(el, "AXValue")) || "");
        else if (role === "AXButton") {
          // The window's own close, minimise and zoom buttons answer nothing.
          if (!/^AX(?:Close|Minimize|Zoom|FullScreen)Button$/.test(ask.text(el, "AXSubrole") || ""))
            d.buttons.push(unwrapStr(ask.attr(el, "AXTitle")) || unwrapStr(ask.attr(el, "AXDescription")) || "");
        } else if (/^AX(?:TextField|TextArea|ComboBox)$/.test(role)) d.fields++;
        else if (/^AX(?:ProgressIndicator|BusyIndicator)$/.test(role)) d.busy = true;
        else if (/^AX(?:WebArea|Table|Outline|List|Grid|Browser|Toolbar|TabGroup)$/.test(role)) d.work = true;
        else queue.push(el);
      }
    }
    out.push(d);
  });
  ask.done();
  return out;
}

// The app's windows that have a panel hanging on them, with the panels' frames. Nothing in them is read.
function sheetHosts(m) {
  var app = $.AXUIElementCreateApplication(m.pid), out = [], ask = askWithin(m.budgetMs);
  var all = ask.attr(app, "AXWindows");
  for (var i = 0; all && i < Number(all.count) && i < 40 && !ask.late(); i++) {
    var win = all.objectAtIndex(i), sheets = [], level = [win];
    // A panel can have one of its own on it, such as "replace the file?".
    for (var depth = 0; level.length && depth < 3; depth++) {
      var next = [];
      level.forEach(function (el) {
        var kids = ask.attr(el, "AXChildren");
        for (var k = 0; kids && k < Number(kids.count) && k < 60 && !ask.late(); k++) {
          var kid = kids.objectAtIndex(k);
          if (ask.text(kid, "AXRole") !== "AXSheet") continue;
          var at = ask.frame(kid);
          if (at) sheets.push(at);
          next.push(kid);
        }
      });
      level = next;
    }
    var on = sheets.length ? ask.frame(win) : null;
    if (on) out.push({ title: unwrapStr(ask.attr(win, "AXTitle")) || "", bounds: on, sheets: sheets });
  }
  ask.done();
  return out;
}

// What kinds of data the clipboard offers: type names only, never the data behind them. A copy
// of files made in Finder can also offer their names as text and carries Finder's own types.
// Open menus of an app by their windows (layer 101); null when the window list cannot be read. To
// close one, only the menu of the named menu bar item is cancelled: that chooses nothing.
function menus(m) {
  if (m.close) {
    var bar = attr($.AXUIElementCreateApplication(m.pid), "AXMenuBar"), items = bar && attr(bar, "AXChildren");
    for (var i = 0; items && i < Math.min(60, Number(items.count)); i++) {
      var item = items.objectAtIndex(i), title = attr(item, "AXTitle"), kids;
      if (!title || title.js !== m.title || !(kids = attr(item, "AXChildren"))) continue;
      for (var j = 0; j < Number(kids.count); j++)
        if (roleOf(kids.objectAtIndex(j)) === "AXMenu")
          $.AXUIElementPerformAction(kids.objectAtIndex(j), $("AXCancel"));
    }
  }
  var shown = screenWindows();
  return {
    open: shown.length
      ? shown.filter(function (w) { return w.pid === m.pid && w.layer === 101; }).length
      : null,
  };
}

function clipboardLook() {
  var board = $.NSPasteboard.generalPasteboard, items = board.pasteboardItems;
  var count = items.isNil() ? 0 : Number(items.count), types = 0;
  for (var i = 0; i < count; i++) types += Number(items.objectAtIndex(i).types.count);
  return { count: Number(board.changeCount), empty: types === 0 };
}

function clipboardKinds() {
  var items = $.NSPasteboard.generalPasteboard.pasteboardItems;
  var count = items.isNil() ? 0 : Number(items.count);
  var files = count > 0, text = false, finder = false;
  for (var i = 0; i < count; i++) {
    var types = ObjC.deepUnwrap(items.objectAtIndex(i).types) || [];
    if (types.indexOf("public.file-url") < 0) files = false;
    for (var j = 0; j < types.length; j++) {
      if (/text|rtf|html|string/i.test(types[j])) text = true;
      if (types[j].indexOf("com.apple.finder.") === 0) finder = true;
    }
  }
  return { files: files, text: text, finder: finder };
}

// Frames of every password field in the app's windows, breadth first within a node and time
// budget; complete=false when the budget ran out (the caller then trusts only hit tests).
// Geometry is a cross-process AX round trip too; only password nodes need it.
var SECURE_ATTRS = $(["AXRole", "AXSubrole", "AXChildren"]);
// AX has no public CGWindowID, so the target window is matched by frame (a tree read of
// one window should not spend the budget on the app's other windows). No match is incomplete.
function sameFrame(el, r) {
  var p = attr(el, "AXPosition");
  var s = attr(el, "AXSize");
  if (!p || !s) return false;
  var a = axPoint(p);
  var b = axPoint(s);
  return !!a && !!b && Math.abs(a.x - r.x) <= 2 && Math.abs(a.y - r.y) <= 2 &&
    Math.abs(b.w - r.width) <= 2 && Math.abs(b.h - r.height) <= 2;
}
// Which AX window the caller means. AX has no public CGWindowID, and the caller's geometry comes
// from the window server, which under Stage Manager reports a background app's window as the
// side-strip thumbnail: the frame no longer matches what AX reports, the walk finds
// no window and every background input looks unscanned. So the title decides first, geometry only
// narrows duplicate titles, and the app's single window is a target when it has just one. No
// unambiguous target returns null, which the caller reports as an incomplete scan (fail closed).
function targetWindows(list, want) {
  if (!want) return list;
  var title = want.title ? String(want.title).trim() : "";
  var byTitle = [];
  if (title) for (var i = 0; i < list.length; i++) {
    var seen = unwrapStr(attr(list[i], "AXTitle"));
    if (seen !== undefined && seen.trim() === title) byTitle.push(list[i]);
  }
  if (byTitle.length === 1) return byTitle;
  var pool = byTitle.length ? byTitle : list;
  var byFrame = [];
  if (want.bounds) for (var j = 0; j < pool.length; j++)
    if (sameFrame(pool[j], want.bounds)) byFrame.push(pool[j]);
  if (byFrame.length === 1) return byFrame;
  if (!byTitle.length && !byFrame.length && list.length === 1) return list;
  return null;
}
function secureFrames(m) {
  // options=0 returns per-attribute AXError values even when the batch itself succeeds.
  function field(values, index) {
    try {
      var value = values.objectAtIndex(index);
      if (value === null || value === undefined) return { value: null, error: NaN };
      if (Number($.CFGetTypeID(value)) === Number($.AXValueGetTypeID()) &&
          Number($.AXValueGetType(value)) === Number($.kAXValueAXErrorType)) {
        // AXValueGetValue needs a real out-buffer; an empty JXA Ref() is a null pointer and
        // segfaults the worker (seen on macOS 26.5). The description carries the code too.
        var text = ObjC.castRefToObject($.CFCopyDescription(value)).js;
        var match = /(-\d{4,6})/.exec(text);
        return { value: null, error: match ? Number(match[1]) : NaN };
      }
      return { value: value, error: null };
    } catch (e) { return { value: null, error: NaN }; }
  }
  // Optional subrole/children may be explicitly absent; transport and other AX failures
  // are not absence. Role is never optional, and a non-array children value is unknown.
  function absent(error) { return error === -25205 || error === -25212; }
  var started = Date.now();
  var timing = { windowMs: 0, attributesMs: 0, queueMs: 0 };
  var complete = true;
  var frames = [];
  function result(done) { return { frames: frames, complete: done && complete, timing: timing }; }
  var app = $.AXUIElementCreateApplication(m.pid);
  var queue = [];
  var windows = attr(app, "AXWindows");
  var list = [];
  var count = windows ? Number(windows.count) : 0;
  for (var w = 0; w < count; w++) {
    if (w >= m.maxNodes || Date.now() - started >= m.budgetMs) {
      timing.windowMs = Date.now() - started;
      return result(false);
    }
    list.push(windows.objectAtIndex(w));
  }
  var picked = targetWindows(list, m.window);
  timing.windowMs = Date.now() - started;
  if (!picked) return result(false);
  for (var q = 0; q < picked.length; q++) queue.push(picked[q]);
  var visited = 0;
  var cursor = 0;
  while (cursor < queue.length) {
    if (visited >= m.maxNodes || Date.now() - started >= m.budgetMs) return result(false);
    var el = queue[cursor];
    queue[cursor++] = null;
    visited++;
    var at = Date.now();
    var ref = Ref();
    var status = $.AXUIElementCopyMultipleAttributeValues(el, SECURE_ATTRS, 0, ref);
    timing.attributesMs += Date.now() - at;
    if (status !== 0 || !ref[0]) { complete = false; continue; }
    var vals = ObjC.castRefToObject(ref[0]);
    var roleField = field(vals, 0);
    var subroleField = field(vals, 1);
    var role = unwrapStr(roleField.value);
    var subrole = unwrapStr(subroleField.value);
    if (subroleField.error !== null && !absent(subroleField.error)) complete = false;
    if (subroleField.error === null && subrole === undefined) complete = false;
    if (!role) complete = false;
    if (role === "AXSecureTextField" || subrole === "AXSecureTextField") {
      var p = null;
      var s = null;
      at = Date.now();
      try { p = axPoint(attr(el, "AXPosition")); s = axPoint(attr(el, "AXSize")); } catch (e) { /* an element without a frame only loses its own hit region */ }
      timing.attributesMs += Date.now() - at;
      if (p && s && s.w > 0 && s.h > 0) frames.push({ x: p.x, y: p.y, width: s.w, height: s.h });
      else complete = false;
      continue;
    }
    at = Date.now();
    var children = field(vals, 2);
    var kids = children.value;
    var n = 0;
    if (children.error !== null) {
      if (!absent(children.error)) complete = false;
    } else try {
      if (Number($.CFGetTypeID(kids)) !== Number($.CFArrayGetTypeID())) complete = false;
      else {
        n = Number(kids.count);
        if (!Number.isSafeInteger(n) || n < 0) { complete = false; n = 0; }
      }
    } catch (e) { complete = false; n = 0; }
    for (var k = 0; k < n; k++) {
      if (queue.length - cursor >= m.maxNodes || Date.now() - started >= m.budgetMs) {
        timing.queueMs += Date.now() - at;
        return result(false);
      }
      var child = kids.objectAtIndex(k);
      if (!$.CFEqual(child, el)) queue.push(child);
    }
    timing.queueMs += Date.now() - at;
  }
  return result(Date.now() - started < m.budgetMs);
}

// Fallback for a foreground step when Cua cannot front the exact window (another Space or a
// full-screen app in front): activate the app and raise the AX window with these bounds.
function raise(m) {
  var running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(m.pid);
  if (!running) return { raised: false };
  if (m.restore) running.unhide;
  running.activateWithOptions(3);
  var app = $.AXUIElementCreateApplication(m.pid);
  var windows = attr(app, "AXWindows");
  if (!windows) return { raised: false };
  for (var i = 0; i < Number(windows.count); i++) {
    var win = windows.objectAtIndex(i);
    var p = attr(win, "AXPosition");
    var s = attr(win, "AXSize");
    var pos = p ? axPoint(p) : null;
    var size = s ? axPoint(s) : null;
    if (!pos || !size) continue;
    if (Math.abs(pos.x - m.x) > 2 || Math.abs(pos.y - m.y) > 2 || Math.abs(size.w - m.width) > 2 || Math.abs(size.h - m.height) > 2) continue;
    if (m.restore) $.AXUIElementSetAttributeValue(win, $("AXMinimized"), $.NSNumber.numberWithBool(false));
    $.AXUIElementPerformAction(win, $("AXRaise"));
    return { raised: true };
  }
  return { raised: false };
}

// Gives the front back to an app after a background step activated the target by itself.
function activate(m) {
  var running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(m.pid);
  if (!running) return { activated: false };
  return { activated: !!running.activateWithOptions(2) };
}

// The switches that make Chromium and Electron build their accessibility tree (see
// mac-accessibility.ts). A flag the app does not report is null.
function axFlag(app, name) {
  var value = attr(app, name);
  if (value === null) return null;
  var js = ObjC.unwrap(value);
  return js === true || js === 1;
}
function axApp(pid) {
  var app = $.AXUIElementCreateApplication(pid);
  // A hung app must not hold up the end of a run.
  $.AXUIElementSetMessagingTimeout(app, 1);
  return app;
}
function launchedAt(pid) {
  var running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (!running || running.isNil()) return -1;
  var date = running.launchDate;
  return date.isNil() ? 0 : Math.floor(Number(date.timeIntervalSince1970));
}
function assistiveOn() {
  var workspace = $.NSWorkspace.sharedWorkspace;
  return !!workspace.voiceOverEnabled || !!workspace.switchControlEnabled;
}
function accessibilityState(m) {
  var app = axApp(m.pid);
  return { started: Math.max(0, launchedAt(m.pid)), manual: axFlag(app, "AXManualAccessibility"),
    enhanced: axFlag(app, "AXEnhancedUserInterface"), assistive: assistiveOn() };
}
function setAxFlag(app, name, on) {
  return $.AXUIElementSetAttributeValue(app, $(name), $.NSNumber.numberWithBool(on)) === 0;
}
function accessibilityWake(m) {
  return { woke: setAxFlag(axApp(m.pid), "AXManualAccessibility", true) };
}
// Only the same process, and not once the person has turned an assistive app on.
function accessibilityRestore(m) {
  if (launchedAt(m.pid) !== m.started || assistiveOn()) return { restored: false };
  var app = axApp(m.pid);
  if (m.manual !== true) setAxFlag(app, "AXManualAccessibility", false);
  if (m.enhanced !== true && axFlag(app, "AXEnhancedUserInterface") === true)
    setAxFlag(app, "AXEnhancedUserInterface", false);
  return { restored: true };
}

// Foreground input: a private source at the session tap, tagged so a future event tap could
// tell our events apart. These move the real cursor and reset the HID idle clock.
var privateSource = $.CGEventSourceCreate($.kCGEventSourceStatePrivate);
var PIBOT_TAG = 0x50694274;
function post(type, x, y, clickState, button) {
  var ev = $.CGEventCreateMouseEvent(privateSource, type, { x: x, y: y }, button || $.kCGMouseButtonLeft);
  if (clickState) $.CGEventSetIntegerValueField(ev, $.kCGMouseEventClickState, clickState);
  $.CGEventSetIntegerValueField(ev, $.kCGEventSourceUserData, PIBOT_TAG);
  $.CGEventPost($.kCGSessionEventTap, ev);
}

function click(m) {
  var right = m.button === "right";
  var button = right ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft;
  var down = right ? $.kCGEventRightMouseDown : $.kCGEventLeftMouseDown;
  var up = right ? $.kCGEventRightMouseUp : $.kCGEventLeftMouseUp;
  post($.kCGEventMouseMoved, m.x, m.y, 0);
  for (var i = 1; i <= (m.count || 1); i++) {
    post(down, m.x, m.y, i, button);
    post(up, m.x, m.y, i, button);
  }
  return {};
}

function drag(m) {
  var steps = m.steps || 16;
  post($.kCGEventMouseMoved, m.x, m.y, 0);
  post($.kCGEventLeftMouseDown, m.x, m.y, 1);
  for (var i = 1; i <= steps; i++) {
    post($.kCGEventLeftMouseDragged, m.x + ((m.toX - m.x) * i) / steps, m.y + ((m.toY - m.y) * i) / steps, 1);
    $.NSThread.sleepForTimeInterval(0.012);
  }
  post($.kCGEventLeftMouseUp, m.toX, m.toY, 1);
  return {};
}

function move(m) {
  post($.kCGEventMouseMoved, m.x, m.y, 0);
  return {};
}

${MAC_STATIC_TEXT_SCRIPT}

var ops = {
  staticText: staticText,
  ping: function () { return { pong: true }; },
  apps: apps,
  resolveAppName: resolveAppName,
  installed: installed,
  frontmost: frontmost,
  session: session,
  windowAt: windowAt,
  screenWindows: screenWindows,
  secureFocus: secureFocus,
  sourceListAt: sourceListAt,
  fieldAt: fieldAt,
  autofillPanel: autofillPanel,
  focusedInput: focusedInput,
  focusedValue: focusedValue,
  wholeTextHarms: wholeTextHarms,
  pageField: pageField,
  pasteField: pasteField,
  keyboardElsewhere: keyboardElsewhere,
  commandWindow: commandWindow,
  menuHelp: menuHelp,
  ownDialogs: ownDialogs,
  sheetHosts: sheetHosts,
  countsAsActive: countsAsActive,
  clipboardKinds: clipboardKinds,
  clipboardLook: clipboardLook,
  menus: menus,
  secureFrames: secureFrames,
  raise: raise,
  activate: activate,
  accessibilityState: accessibilityState,
  accessibilityWake: accessibilityWake,
  accessibilityRestore: accessibilityRestore,
  click: click,
  drag: drag,
  move: move,
};

// NSWorkspace (running apps, frontmost app, activation state) is refreshed by notifications
// delivered through this thread's run loop, and the blocking stdin read below never runs it:
// without this, every app launched or quit after the helper started stayed invisible / alive.
// One zero-length pass drains what is pending (~1 ms).
function refresh() {
  $.CFRunLoopRunInMode($.kCFRunLoopDefaultMode, 0, false);
}

for (;;) {
  var line = readLine();
  if (line === null) break;
  if (!line.length) continue;
  refresh();
  var msg;
  try { msg = JSON.parse(line); } catch (e) { write({ id: 0, ok: false, error: "bad_json" }); continue; }
  try {
    var fn = ops[msg.op];
    if (!fn) throw new Error("unknown_op");
    write({ id: msg.id, ok: true, result: fn(msg) });
  } catch (e) {
    write({ id: msg.id, ok: false, error: String(e).slice(0, 200) });
  }
}
`;

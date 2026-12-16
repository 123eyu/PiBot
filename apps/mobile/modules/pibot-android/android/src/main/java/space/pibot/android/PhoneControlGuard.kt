package space.pibot.android

import android.os.Build
import android.text.InputType
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Phone-side defense-in-depth safety rules for Bot phone control.
 *
 * Mirrors the brain's block lists so banking, wallet, payment and password-manager apps are
 * withheld on the phone itself (never read, screenshotted or acted on), and password / secret
 * input fields never leak their value or accept typed text from a Bot.
 */
object PhoneControlGuard {
  // Same lists as packages/remote-contract/src/api/phone-control-risk.ts: change both together.
  private val BLOCKED_PACKAGE_IDS = setOf(
    "com.eg.android.alipaygphone",
    "com.alipay.iphoneclient",
    "com.unionpay",
    "com.unionpay.uppay",
    "cmb.pb",
    "com.cmbchina.mpbbank",
    "com.icbc",
    "com.icbc.iphoneclient",
    "com.chinamworld.main",
    "com.chinamworld.bocmbci",
    "com.android.bankabc",
    "com.bankcomm.bankcomm",
    "com.webank.wemoney",
    "com.paypal.android.p2pmobile",
    "com.yourcompany.ppclient",
    "com.venmo",
    "net.kortina.labs.venmo",
    "com.squareup.cash",
    "com.google.android.apps.walletnfcrel",
    "com.google.android.apps.nbu.paisa.user",
    "com.phonepe.app",
    "net.one97.paytm",
    "in.org.npci.upiapp",
    "com.samsung.android.spay",
    "com.mipay.wallet",
    "com.huawei.wallet",
    "com.finshell.wallet",
    "com.apple.passbook",
    "com.chase.sig.android",
    "com.chase",
    "com.infonow.bofa",
    "com.bankofamerica.bofa",
    "com.wf.wellsfargomobile",
    "com.citi.citimobile",
    "com.onepassword.android",
    "com.agilebits.onepassword",
    "com.x8bit.bitwarden",
    "com.8bit.bitwarden",
    "com.lastpass.lpandroid",
    "com.lastpass.ilastpass",
    "com.dashlane",
    "com.keepassdroid",
    "keepass2android.keepass2android",
    "com.kunzisoft.keepass.free",
    "com.kunzisoft.keepass.pro",
    "com.apple.passwords",
    "com.google.android.apps.authenticator2",
    "com.azure.authenticator",
    "com.authy.authy",
  )

  private val BLOCKED_NAME_PATTERNS = listOf(
    Regex("\\bbank(?:ing)?\\b", RegexOption.IGNORE_CASE),
    Regex("银行"),
    Regex("\\bwallet\\b", RegexOption.IGNORE_CASE),
    Regex("钱包"),
    Regex("支付宝|alipay", RegexOption.IGNORE_CASE),
    Regex("云闪付"),
    Regex("paypal", RegexOption.IGNORE_CASE),
    Regex("\\bvenmo\\b", RegexOption.IGNORE_CASE),
    Regex("cash app", RegexOption.IGNORE_CASE),
    Regex("\\bzelle\\b", RegexOption.IGNORE_CASE),
    Regex("phonepe|paytm|\\bgoogle pay\\b|\\bbhim\\b", RegexOption.IGNORE_CASE),
    Regex("证券|brokerage", RegexOption.IGNORE_CASE),
    Regex("passwords?\\b", RegexOption.IGNORE_CASE),
    Regex("密码"),
    Regex("1password|bitwarden|lastpass|keepass|dashlane", RegexOption.IGNORE_CASE),
    Regex("authenticator|身份验证器", RegexOption.IGNORE_CASE),
  )

  /**
   * Apps a Bot could use to give itself more power: Pi Bot itself (its approval cards, switches
   * and settings), the system permission dialog and the package installer.
   */
  private val PROTECTED_PACKAGE_IDS = setOf(
    "space.pibot.mobile",
    "space.pibot.app",
    "com.google.android.permissioncontroller",
    "com.android.permissioncontroller",
    "com.google.android.packageinstaller",
    "com.android.packageinstaller",
  )
  private val PROTECTED_NAME = Regex("^pi ?bot$", RegexOption.IGNORE_CASE)

  /**
   * Settings screens that hand out lasting power (accessibility services, device admin, install
   * from unknown sources, special app access). Matched on the window's title or activity class.
   */
  private val POWER_SCREEN = Regex(
    "accessibility|无障碍|device ?admin|设备管理|admin app|unknown ?(?:apps|sources)|未知(?:来源|应用)|special app access|特殊(?:应用)?(?:访问)?权限|usage access|使用情况访问",
    RegexOption.IGNORE_CASE,
  )
  /** The list of accessibility services has its own page on some phones, named like an app list. */
  private val SERVICE_LIST_TITLE = Regex(
    "^(?:已安装|已下载)的?(?:应用(?:程序)?|服务)$|^(?:installed|downloaded) (?:apps|services)$",
    RegexOption.IGNORE_CASE,
  )
  private val POWER_CLASS = Regex(
    "Accessibility|DeviceAdmin|UnknownSource|ManageExternalSources|SpecialAccess",
    RegexOption.IGNORE_CASE,
  )
  private val SETTINGS_PACKAGE = Regex("settings|securitycenter|permission", RegexOption.IGNORE_CASE)

  fun isSettingsApp(pkg: String): Boolean = SETTINGS_PACKAGE.containsMatchIn(pkg)

  private val PAY_SCHEME_PATTERN = Regex(
    "^(?:(?:upi|alipays?|paypal|bitcoin|ethereum|wxpay|cashme|phonepe|paytmmp|tez):|weixin://wxpay)",
    RegexOption.IGNORE_CASE,
  )

  private val SECRET_STATES = setOf("password", "secure", "secret", "obscured")

  private val SECRET_LABEL_PATTERN = Regex(
    "密码|验证码|校验码|动态码|口令|password|passcode|\\bpin\\b|one[- ]time|verification code|security code|\\bcvv\\b|\\bcvc\\b|\\botp\\b|two-factor|2fa",
    RegexOption.IGNORE_CASE,
  )

  private val UNSAFE_SCHEME_PATTERN = Regex(
    "^(?:file|content|data|intent|android-app|javascript|itms-services|shortcuts|workflow):",
    RegexOption.IGNORE_CASE,
  )

  private val SCHEME_PATTERN = Regex("^[a-z][a-z0-9+.-]*:", RegexOption.IGNORE_CASE)

  fun isBlockedApp(packageName: String?, appName: String?): Boolean {
    val pkg = packageName?.trim()?.lowercase()
    if (!pkg.isNullOrEmpty() && pkg in BLOCKED_PACKAGE_IDS) return true
    val name = appName?.trim()
    if (!name.isNullOrEmpty() && BLOCKED_NAME_PATTERNS.any { it.containsMatchIn(name) }) return true
    if (!pkg.isNullOrEmpty() && BLOCKED_NAME_PATTERNS.any { it.containsMatchIn(pkg) }) return true
    return false
  }

  /** Pi Bot itself (any build of it), the permission dialog or the installer. */
  fun isProtectedApp(packageName: String?, appName: String?, ownPackage: String?): Boolean {
    val pkg = packageName?.trim()?.lowercase()
    if (!pkg.isNullOrEmpty()) {
      if (pkg in PROTECTED_PACKAGE_IDS) return true
      if (!ownPackage.isNullOrEmpty() && pkg == ownPackage.lowercase()) return true
    }
    val name = appName?.trim()
    return !name.isNullOrEmpty() && PROTECTED_NAME.matches(name)
  }

  /** A Settings screen about accessibility services, device admin or unknown sources. */
  fun isPowerScreen(packageName: String?, title: String?, windowClass: String?): Boolean {
    val pkg = packageName ?: return false
    if (!SETTINGS_PACKAGE.containsMatchIn(pkg)) return false
    if (!title.isNullOrEmpty() && POWER_SCREEN.containsMatchIn(title)) return true
    return !windowClass.isNullOrEmpty() && POWER_CLASS.containsMatchIn(windowClass)
  }

  /**
   * Vendors name these pages as they like, so the names of the installed accessibility services
   * count too: the page of one service carries its name on top, and their list is mostly those
   * names. An app list mentions few of them among many others.
   */
  fun isAccessibilityServicePage(screen: ScreenSnapshot, services: Set<String>): Boolean {
    val pkg = screen.appId ?: return false
    if (!SETTINGS_PACKAGE.containsMatchIn(pkg)) return false
    val heading = screen.elements
      .filter { it.role == "text" && it.text.isNotBlank() && !it.text.startsWith("[id:") }
      .minByOrNull { it.centerY }?.text
    val titles = listOfNotNull(screen.windowTitle, heading).map { it.trim().lowercase() }
    if (titles.any { SERVICE_LIST_TITLE.matches(it) || it in services }) return true
    val rows = screen.elements
      .filter { it.role != "text" && it.role != "list" && it.bounds.width() > screen.width * 0.6 }
      .map { it.text.trim().lowercase() }
      .filter { it.isNotEmpty() }
    val named = rows.count { row -> services.any { row == it || row.startsWith("$it ") } }
    return named >= 2 && named * 2 >= rows.size
  }

  fun isPaymentLink(value: String): Boolean = PAY_SCHEME_PATTERN.containsMatchIn(value.trim())

  fun isPasswordNode(node: AccessibilityNodeInfo): Boolean {
    if (node.isPassword) return true
    val inputType = node.inputType
    if (inputType != InputType.TYPE_NULL) {
      val cls = inputType and InputType.TYPE_MASK_CLASS
      val variation = inputType and InputType.TYPE_MASK_VARIATION
      if (cls == InputType.TYPE_CLASS_TEXT && (
          variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        )
      ) return true
      if (cls == InputType.TYPE_CLASS_NUMBER &&
        variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
      ) return true
    }
    return false
  }

  fun isSecretText(label: String, states: List<String>): Boolean {
    if (states.any { it.lowercase() in SECRET_STATES }) return true
    if (label.isNotEmpty() && SECRET_LABEL_PATTERN.containsMatchIn(label)) return true
    return false
  }

  fun isSecretField(node: AccessibilityNodeInfo, label: String, states: List<String>): Boolean {
    if (isPasswordNode(node)) return true
    if (isSecretText(label, states)) return true
    val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString() else null
    if (!hint.isNullOrEmpty() && SECRET_LABEL_PATTERN.containsMatchIn(hint)) return true
    val desc = node.contentDescription?.toString()
    if (!desc.isNullOrEmpty() && SECRET_LABEL_PATTERN.containsMatchIn(desc)) return true
    val viewId = node.viewIdResourceName
    if (!viewId.isNullOrEmpty() && SECRET_LABEL_PATTERN.containsMatchIn(viewId)) return true
    return false
  }

  fun isLink(value: String): Boolean = SCHEME_PATTERN.containsMatchIn(value.trim())

  fun isUnsafeLink(value: String): Boolean = UNSAFE_SCHEME_PATTERN.containsMatchIn(value.trim())
}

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
    "com.samsung.android.spay",
    "com.mipay.wallet",
    "com.huawei.wallet",
    "com.finshell.wallet",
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
    Regex("证券|brokerage", RegexOption.IGNORE_CASE),
    Regex("passwords?\\b", RegexOption.IGNORE_CASE),
    Regex("密码"),
    Regex("1password|bitwarden|lastpass|keepass|dashlane", RegexOption.IGNORE_CASE),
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

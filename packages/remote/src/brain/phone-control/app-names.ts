/** What people call an app, in both languages. */
export interface PhoneAppName {
  zh: string;
  en: string;
}

const same = (name: string): PhoneAppName => ({ zh: name, en: name });

/**
 * Names of apps a Bot commonly opens by package id. Reading the screen teaches the rest; this
 * covers the first time, when the app has not been in front yet. A card that says "Open
 * com.android.settings" asks the person to approve something they cannot read.
 */
const COMMON: ReadonlyMap<string, PhoneAppName> = new Map([
  ["com.android.settings", { zh: "设置", en: "Settings" }],
  ["com.android.chrome", same("Chrome")],
  ["com.android.vending", { zh: "Google Play 商店", en: "Google Play Store" }],
  ["com.google.android.gm", same("Gmail")],
  ["com.google.android.apps.maps", { zh: "Google 地图", en: "Google Maps" }],
  ["com.google.android.youtube", same("YouTube")],
  ["com.google.android.calendar", { zh: "Google 日历", en: "Google Calendar" }],
  ["com.google.android.apps.photos", { zh: "Google 相册", en: "Google Photos" }],
  ["com.sec.android.app.camera", { zh: "相机", en: "Camera" }],
  ["com.sec.android.gallery3d", { zh: "相册", en: "Gallery" }],
  ["com.sec.android.app.clockpackage", { zh: "时钟", en: "Clock" }],
  ["com.samsung.android.calendar", { zh: "日历", en: "Calendar" }],
  ["com.samsung.android.app.notes", { zh: "三星笔记", en: "Samsung Notes" }],
  ["com.samsung.android.messaging", { zh: "信息", en: "Messages" }],
  ["com.tencent.mm", { zh: "微信", en: "WeChat" }],
  ["com.tencent.mobileqq", same("QQ")],
  ["com.ss.android.ugc.aweme", { zh: "抖音", en: "Douyin" }],
  ["com.xingin.xhs", { zh: "小红书", en: "RedNote" }],
  ["com.sina.weibo", { zh: "微博", en: "Weibo" }],
  ["tv.danmaku.bili", { zh: "哔哩哔哩", en: "Bilibili" }],
  ["com.taobao.taobao", { zh: "淘宝", en: "Taobao" }],
  ["com.jingdong.app.mall", { zh: "京东", en: "JD.com" }],
  ["com.sankuai.meituan", { zh: "美团", en: "Meituan" }],
  ["com.autonavi.minimap", { zh: "高德地图", en: "Amap" }],
  ["com.baidu.baidumap", { zh: "百度地图", en: "Baidu Maps" }],
  ["com.whatsapp", same("WhatsApp")],
  ["org.telegram.messenger", same("Telegram")],
  ["com.instagram.android", same("Instagram")],
  ["com.twitter.android", same("X")],
  ["com.reddit.frontpage", same("Reddit")],
]);

const MAX_PER_PHONE = 300;

/** App names each phone has told us by putting the app in front. */
export class PhoneAppNames {
  private readonly seen = new Map<string, Map<string, string>>();

  learn(phone: string, app: { id?: string; name?: string }) {
    const id = app.id?.toLowerCase(),
      name = app.name?.trim();
    if (!id || !name || name.toLowerCase() === id) return;
    const names = this.seen.get(phone) ?? new Map<string, string>();
    names.delete(id);
    names.set(id, name);
    if (names.size > MAX_PER_PHONE) {
      const oldest = names.keys().next().value;
      if (oldest !== undefined) names.delete(oldest);
    }
    this.seen.set(phone, names);
  }

  /** The app's own name for a package id; undefined when it is unknown or already a name. */
  find(phone: string, app: string | undefined): PhoneAppName | undefined {
    const id = app?.trim().toLowerCase();
    if (!id) return undefined;
    const seen = this.seen.get(phone)?.get(id);
    return seen ? same(seen) : COMMON.get(id);
  }
}

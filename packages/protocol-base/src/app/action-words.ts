// Button captions, never words that grant permission. Columns are send, pay, delete, publish.
const captions = {
  zh: ["发送|送出", "支付|付款|购买|下单", "删除|移除", "发布|发表|发帖|评论|回复"],
  en: [
    "send",
    "pay|buy|purchase|checkout",
    "delete|remove|erase",
    "publish|post|reply|comment|tweet",
  ],
  yue: ["發送|傳送|送出|寄出", "支付|付款|購買|落單", "刪除|移除", "發布|發佈|發表|發帖|評論|回覆"],
  ja: ["送信|送る", "支払う|支払い|決済|購入", "削除|消去", "投稿|公開|返信"],
  ko: ["보내기|전송|제출", "결제|지불|구매", "삭제|제거", "게시|발행|등록"],
  de: [
    "senden|absenden|abschicken",
    "zahlen|bezahlen|kaufen",
    "löschen|entfernen",
    "veröffentlichen|posten",
  ],
  fr: ["envoyer|soumettre", "payer|acheter", "supprimer|effacer", "publier|partager"],
  es: ["enviar|mandar", "pagar|comprar", "eliminar|borrar", "publicar|compartir"],
  pt: ["enviar|submeter", "pagar|comprar", "excluir|apagar|eliminar", "publicar|compartilhar"],
  it: [
    "invia|inviare",
    "paga|pagare|acquista",
    "elimina|eliminare|cancella",
    "pubblica|pubblicare",
  ],
  ru: [
    "отправить|послать",
    "оплатить|заплатить|купить",
    "удалить|стереть",
    "опубликовать|разместить",
  ],
  ar: ["إرسال|ارسال|أرسل", "دفع|ادفع|شراء", "حذف|احذف|إزالة", "نشر|انشر"],
  id: ["kirim|mengirim", "bayar|beli", "hapus", "terbitkan|publikasikan|posting"],
  th: ["ส่ง|ส่งข้อความ", "จ่าย|ชำระเงิน|ซื้อ", "ลบ", "เผยแพร่|โพสต์"],
  vi: ["gửi", "thanh toán|trả tiền|mua", "xóa|xoá", "đăng bài|xuất bản|đăng"],
  tr: ["gönder|yolla", "öde|satın al", "sil|kaldır", "yayınla|yayımla|paylaş"],
  hi: ["भेजें|भेजना", "भुगतान|भुगतान करें|खरीदें", "हटाएँ|हटाएं|मिटाएँ", "प्रकाशित|प्रकाशित करें|पोस्ट करें"],
  ms: ["hantar", "bayar|beli", "padam|hapus", "terbitkan|siarkan"],
  nl: ["verzenden|versturen", "betalen|kopen", "verwijderen|wissen", "publiceren|plaatsen"],
  sv: ["skicka", "betala|köp", "radera|ta bort", "publicera"],
  da: ["send|indsend", "betal|køb", "slet|fjern", "udgiv|offentliggør"],
  fi: ["lähetä", "maksa|osta", "poista", "julkaise"],
  pl: ["wyślij|prześlij", "zapłać|kup", "usuń|skasuj", "opublikuj|publikuj"],
  cs: ["odeslat|poslat", "zaplatit|koupit", "smazat|odstranit", "zveřejnit|publikovat"],
  fil: ["ipadala|isumite", "magbayad|bayaran|bumili", "burahin|tanggalin", "ilathala|i-post"],
  fa: ["ارسال|بفرست", "پرداخت|خرید", "حذف", "انتشار|منتشر"],
  el: ["αποστολή|στείλε", "πληρωμή|αγορά", "διαγραφή|διαγράψτε", "δημοσίευση|δημοσιεύστε"],
  hu: ["küldés|elküldés", "fizetés|vásárlás", "törlés|eltávolítás", "közzététel|publikálás"],
  mk: ["испрати|прати", "плати|купи", "избриши|отстрани", "објави"],
  ro: ["trimite|trimitere", "plătește|cumpără", "șterge|elimină", "publică|postează"],
} as const;

const words = Object.values(captions);
const pattern = (...columns: (0 | 1 | 2 | 3)[]) =>
  new RegExp(
    String.raw`(?<![\p{L}\p{M}\p{N}_])(?:` +
      words.flatMap((row) => columns.map((i) => row[i])).join("|") +
      String.raw`)(?![\p{L}\p{M}\p{N}_])`,
    "u",
  );
const sends = pattern(0, 3);
const pays = pattern(1);
const deletes = pattern(2);

// JS \b cuts through accented words. Keep marks with their letters, including decomposed input.
export function buttonAction(label: string): "send" | "pay" | "delete" | undefined {
  const text = label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/i\u0307/g, "i")
    .replace(/\s+/g, " ");
  if (/^đăng (nhập|ký)$/u.test(text)) return undefined;
  if (pays.test(text)) return "pay";
  if (deletes.test(text)) return "delete";
  return sends.test(text) ? "send" : undefined;
}

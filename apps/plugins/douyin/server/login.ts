// QR sign-in through the official non-blocking flow:
// 1. `auth login --begin` produces a PNG inside Pi Bot's state/tmp folder.
// 2. Validate path containment, regular file, size <= 1 MB and PNG magic bytes via @pibot/plugin-sdk.
// 3. Post a local-only chat message with the QR image + official notice + expiry (desktop + mobile;
//    never forwarded to messaging apps).
// 4. Poll `auth login --complete` serially (>= 2 s interval, <= 10 min, cancellable) and update that
//    chat message in place to "Signed in" / "QR code expired" while removing the QR image.
import { delay, type PluginHost, readVerifiedTempPng, removeTempFile } from "@pibot/plugin-sdk";
import type { DouyinService } from "./service.ts";
import { failure } from "./service.ts";

const MAX_LOGIN_WINDOW_MS = 10 * 60_000;
const MIN_INTERVAL_S = 2;
const MAX_QR_BYTES = 1024 * 1024;
/** The official usage notes the CLI's skill requires next to every sign-in prompt. */
const USAGE_NOTES =
  "https://lf3-cdn-tos.draftstatic.com/obj/ies-hotsoon-draft/microapp/86028a46-aa98-44d8-96eb-7b6add11cbe9.html";

interface LoginState {
  status?: unknown;
  qr_image_path?: unknown;
  expires_at?: unknown;
  retry_after_seconds?: unknown;
  interval_seconds?: unknown;
  verification_url?: unknown;
}

const pollSeconds = (value: unknown, fallback = MIN_INTERVAL_S) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 600
    ? Math.max(value, MIN_INTERVAL_S)
    : Math.max(fallback, MIN_INTERVAL_S);

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

function parseExpiry(value: unknown): { label?: string; deadlineMs: number } {
  const maxDeadline = Date.now() + MAX_LOGIN_WINDOW_MS;
  if (typeof value !== "string" || !value.trim()) return { deadlineMs: maxDeadline };
  const trimmed = value.trim().slice(0, 64);
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return { label: trimmed, deadlineMs: maxDeadline };
  const date = new Date(parsed);
  const label = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return { label, deadlineMs: Math.min(Math.max(parsed, Date.now() + 5_000), maxDeadline) };
}

function pendingNoticeText(expiryLabel: string | undefined, link: string | undefined) {
  const zhExpiry = expiryLabel ? `（${expiryLabel} 前有效）` : "（约 10 分钟内有效）";
  const enExpiry = expiryLabel ? ` (valid until ${expiryLabel})` : " (valid for about 10 minutes)";
  const zhLink = link ? `\n也可以在装有抖音的手机上打开登录链接：${link}` : "";
  const enLink = link
    ? `\nYou can also open the sign-in link on the phone where Douyin is signed in: ${link}`
    : "";
  return {
    zh: `请用抖音「扫一扫」扫描下方二维码完成登录${zhExpiry}。使用前请阅读[CLI使用说明](${USAGE_NOTES})并知悉可能风险。${zhLink}`,
    en: `Scan the QR code below with Douyin's Scan to sign in${enExpiry}. Before using it, read the [CLI usage notes](${USAGE_NOTES}) and understand the risks.${enLink}`,
  };
}

const SETTLED_TEXT = {
  signedIn: {
    zh: "已登录抖音。",
    en: "Signed in to Douyin.",
  },
  expired: {
    zh: "抖音登录二维码已失效，如需登录请重新发起扫码。",
    en: "Douyin QR code expired. Start sign-in again if you want to connect.",
  },
  denied: {
    zh: "抖音登录已取消，二维码已失效。",
    en: "Douyin sign-in was declined and the QR code has expired.",
  },
} as const;

export function createDouyinLogin(
  service: DouyinService,
  host: Pick<PluginHost, "postChatNotice" | "updateChatNotice">,
  options: { sleepMs?: (ms: number, signal: AbortSignal) => Promise<void> } = {},
) {
  let polling = false;
  const wait = options.sleepMs ?? delay;

  return async function douyinLogin(force: boolean, signal: AbortSignal) {
    if (polling) return failure("AUTH_PENDING_CONFLICT");
    polling = true;
    let noticeId: string | undefined;
    let qrFilePath: string | undefined;
    let settled = false;

    const finalizeNotice = async (state: keyof typeof SETTLED_TEXT) => {
      if (settled) return;
      settled = true;
      if (qrFilePath) await removeTempFile(qrFilePath);
      if (!noticeId) return;
      // Uses the server's lifetime signal inside PluginHost so even a cancelled turn clears the QR.
      await host
        .updateChatNotice({ noticeId, text: SETTLED_TEXT[state], clearAttachments: true })
        .catch(() => undefined);
    };

    try {
      const begin = await service.run({ kind: "login_begin", force }, signal);
      if (!begin.ok) return failure(begin.code);
      const state = begin.data as LoginState;
      if (state.status === "success") return { ok: true, status: "success" };
      if (state.status !== "pending") return failure("INVALID_RESPONSE");

      const link = httpsUrl(state.verification_url);
      const { label: expiryLabel, deadlineMs } = parseExpiry(state.expires_at);
      let interval = pollSeconds(state.retry_after_seconds ?? state.interval_seconds);

      const stateDir = service.stateDir();
      const qr = stateDir
        ? await readVerifiedTempPng({
            filePath: state.qr_image_path,
            stateDir,
            platform: service.platform,
            signal,
            maxBytes: MAX_QR_BYTES,
          })
        : undefined;
      if (!qr) return failure("INVALID_RESPONSE");
      qrFilePath = qr.path;

      const noticeText = pendingNoticeText(expiryLabel, link);
      try {
        const posted = await host.postChatNotice({
          text: noticeText,
          image: {
            data: qr.base64,
            mimeType: "image/png",
            name: "douyin-login-qr.png",
          },
        });
        noticeId = posted.noticeId;
      } catch {
        await removeTempFile(qrFilePath);
        return failure("douyin_interactive_login_required");
      }

      for (;;) {
        if (Date.now() + interval * 1000 > deadlineMs) {
          await finalizeNotice("expired");
          return {
            ok: true,
            status: "expired",
            hint: "The Douyin QR code expired before confirmation. Tell the person plainly and offer to start sign-in again.",
          };
        }
        await wait(interval * 1000, signal);
        const check = await service.run({ kind: "login_complete" }, signal);
        if (!check.ok) {
          if (check.code === "AUTH_EXPIRED" || check.code === "AUTH_NO_PENDING") {
            await finalizeNotice("expired");
            return {
              ok: true,
              status: "expired",
              hint: "The Douyin QR code expired. Offer to start a fresh QR code sign-in.",
            };
          }
          if (check.code === "AUTH_DENIED") {
            await finalizeNotice("denied");
            return failure("AUTH_DENIED");
          }
          if (!check.retryable && check.code !== "REQUEST_TIMEOUT") {
            await finalizeNotice("expired");
            return failure(check.code);
          }
          continue;
        }
        const pollState = check.data as LoginState;
        if (pollState.status === "success") {
          await finalizeNotice("signedIn");
          return {
            ok: true,
            status: "success",
            hint: "Douyin is now signed in and the QR card has been updated to signed in.",
          };
        }
        interval = pollSeconds(
          pollState.retry_after_seconds ?? pollState.interval_seconds,
          interval,
        );
      }
    } catch (error) {
      await finalizeNotice("expired");
      throw error;
    } finally {
      polling = false;
    }
  };
}

import { resolveLanguage, toBuiltinLanguage } from "@pibot/i18n";
import { openPushRoute, unbase64 } from "@pibot/link";
import { getLocales } from "expo-localization";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { z } from "zod";
import { readPhoneDataPrefs } from "../features/phone-data/prefs.ts";
import { en, zh } from "../i18n/messages.ts";
import { mobileOwner } from "../runtime/bootstrap.ts";
import { nativeLinkService } from "../runtime/link-service-native.ts";
import { readDisplayPrefs } from "../theme/display.tsx";
import { readCredential } from "../transport/credential.ts";
import {
  isApprovalNotificationAction,
  resolveApprovalNotificationAction,
} from "./approval-actions.ts";
import { ensureApprovalCategories } from "./local.ts";
import { readNotifyPrefs } from "./prefs.ts";

export const WAKE_TASK = "pibot-phone-wake-v1";
const Push = z.strictObject({ kind: z.literal("wake"), id: z.string().max(1024) });
const Ticket = z.strictObject({ id: z.string().uuid(), expires: z.string() });

let registration: Promise<boolean> | undefined;

function currentLanguage(): "zh" | "en" {
  return toBuiltinLanguage(
    resolveLanguage(readDisplayPrefs().language, getLocales()[0]?.languageTag ?? "en"),
  );
}

function isNotificationResponsePayload(data: unknown): data is Notifications.NotificationResponse {
  return (
    !!data &&
    typeof data === "object" &&
    "actionIdentifier" in data &&
    typeof (data as { actionIdentifier?: unknown }).actionIdentifier === "string" &&
    "notification" in data &&
    !!(data as { notification?: unknown }).notification
  );
}

function extractWakePayload(data: unknown): unknown {
  if (!data || typeof data !== "object") return undefined;
  let payload: unknown = "data" in data ? (data as { data?: unknown }).data : data;
  if (
    payload &&
    typeof payload === "object" &&
    "dataString" in payload &&
    typeof payload.dataString === "string"
  ) {
    try {
      payload = JSON.parse(payload.dataString);
    } catch {
      return undefined;
    }
  }
  if (Push.safeParse(payload).success) return payload;
  if ("notification" in data && data.notification && typeof data.notification === "object") {
    const req = (data.notification as { request?: { content?: { data?: unknown } } }).request;
    if (req?.content?.data !== undefined) return req.content.data;
  }
  return payload;
}

/**
 * Ensures the background notification task is registered before advertising `wake: true` to a
 * paired computer. Awaits any startup registration still in flight and retries once if needed.
 */
export async function ensureWakeTaskRegistered(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  try {
    if (await TaskManager.isTaskRegisteredAsync(WAKE_TASK)) return true;
  } catch {
    // Fall through to register below.
  }
  registration ??= Notifications.registerTaskAsync(WAKE_TASK)
    .then(() => TaskManager.isTaskRegisteredAsync(WAKE_TASK).catch(() => true))
    .catch(() => {
      console.warn(JSON.stringify({ module: "phone-wake", code: "registration_failed" }));
      return false;
    })
    .finally(() => {
      registration = undefined;
    });
  return registration;
}

/** True when this call started the service (not when "Stay connected" already runs it). */
async function startWakeService(): Promise<boolean> {
  const service = nativeLinkService(currentLanguage);
  if (!service) return false;
  try {
    if (await service.running?.()) return false;
    return await service.start(service.text("wake", ""));
  } catch {
    // Refused (vendor limits, no exemption left): the runtime still tries within the push window.
    return false;
  }
}

async function stopWakeService() {
  await nativeLinkService(currentLanguage)
    ?.stop()
    .catch(() => {
      // The service ends with the process anyway; a failed stop leaves nothing else behind.
    });
}

/** Installed from the entry module, including when Expo launches JS without mounting React. */
export function installWakeTask() {
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(
    WAKE_TASK,
    async ({ data, error }) => {
      if (error) return;
      // Killed-app notification action buttons (Allow / Deny) arrive here as NotificationResponse.
      if (
        isNotificationResponsePayload(data) &&
        isApprovalNotificationAction(data.actionIdentifier)
      ) {
        const language = currentLanguage();
        const runtime = await mobileOwner.acquire(currentLanguage);
        try {
          await resolveApprovalNotificationAction({
            runtime,
            data: data.notification.request.content.data,
            actionIdentifier: data.actionIdentifier,
            notificationId: data.notification.request.identifier,
            interactive: false,
            language,
          });
        } finally {
          await mobileOwner.release();
        }
        return;
      }
      if (Platform.OS !== "android") return;
      const parsed = Push.safeParse(extractWakePayload(data));
      if (!parsed.success || !(await Notifications.getPermissionsAsync()).granted) return;
      // Start the short foreground service first, while the high-priority push still allows it:
      // Samsung's freezer stops a background process within seconds, before the runtime, the
      // credential reads and the ticket check below are done (seen on a Galaxy S25: frozen 6 s
      // after the push, so the computer's 30 s wake ran out). A service already kept by
      // "Stay connected" is left as it is. Nothing is read or sent until the ticket checks out.
      const early = await startWakeService();
      let handedOver = false;
      const runtime = await mobileOwner.acquire(currentLanguage);
      try {
        for (const device of runtime.getSnapshot().devices) {
          const credential = await runtime.storage.secrets.get(device.id);
          if (!credential) continue;
          let key: Uint8Array | undefined;
          let ticket: z.infer<typeof Ticket>;
          try {
            key = unbase64(readCredential(credential).roomKey, 32);
            ticket = Ticket.parse(JSON.parse(openPushRoute(key, parsed.data.id)));
          } catch {
            continue;
          } finally {
            key?.fill(0);
          }
          const expires = Number(ticket.expires);
          // The computer stamps now + 30 s on its own clock; allow a minute of skew either way.
          if (
            !Number.isFinite(expires) ||
            expires < Date.now() - 60_000 ||
            expires > Date.now() + 90_000
          )
            return;
          const prefs = await readNotifyPrefs(runtime.storage.data, device.id);
          const phone = await readPhoneDataPrefs(runtime.storage.data, device.id);
          if (
            !prefs.enabled ||
            !(phone.media || phone.smsCode || phone.calls || phone.notifications)
          )
            return;
          const seenKey = `pref:${device.id}:wake`;
          if ((await runtime.storage.data.get(seenKey)) === ticket.id) return;
          await runtime.storage.data.put(seenKey, ticket.id);
          handedOver = true;
          await runtime.wake(device.id, AbortSignal.timeout(240_000), early);
          return;
        }
      } finally {
        // Any path that did not hand the service to the runtime (bad or stale ticket, phone data
        // off, already handled) ends it here; the runtime stops a handed-over one itself.
        if (early && !handedOver) await stopWakeService();
        await mobileOwner.release();
      }
    },
  );
  // Register approval notification categories early so actions work even before React mounts.
  const table = currentLanguage() === "zh" ? zh : en;
  void ensureApprovalCategories({
    allow: table.approvalActionAllow,
    deny: table.approvalActionDeny,
    verify: table.approvalActionVerify,
  }).catch(() => undefined);
  if (Platform.OS === "android") void ensureWakeTaskRegistered();
  else void Notifications.registerTaskAsync(WAKE_TASK).catch(() => undefined);
}

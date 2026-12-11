import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { z } from "zod";
import type { Notice, NoticeRoute } from "./decide.ts";

/**
 * Native side of in-app notifications: Android channels, categories, permission, presenting a
 * notice, the foreground display rule and taps. Local notices are created by this app only;
 * nothing here contacts a server.
 */
// The relay names the same channels and approval category for pushes (apps/relay/src/push/expo.ts).
export const CHANNELS = { approvals: "approvals", tasks: "tasks" } as const;
export const APPROVAL_CATEGORY = "approval_actions";
export const APPROVAL_DANGER_CATEGORY = "approval_danger";
export const APPROVAL_ALLOW_ACTION = "APPROVAL_ALLOW";
export const APPROVAL_DENY_ACTION = "APPROVAL_DENY";
export const APPROVAL_VERIFY_ACTION = "APPROVAL_VERIFY";
export type Permission = "granted" | "denied" | "undetermined";

export async function ensureChannels(names: { approvals: string; tasks: string }) {
  if (Platform.OS !== "android") return;
  // Re-setting an existing channel only updates its name (language switch); the person's own
  // importance and sound choices for it are kept by Android.
  await Promise.all([
    Notifications.setNotificationChannelAsync(CHANNELS.approvals, {
      name: names.approvals,
      importance: Notifications.AndroidImportance.HIGH,
    }),
    Notifications.setNotificationChannelAsync(CHANNELS.tasks, {
      name: names.tasks,
      importance: Notifications.AndroidImportance.DEFAULT,
    }),
  ]);
}
/**
 * Registers Allow / Deny notification buttons so approval pushes can be acted on even when the
 * app was swiped away. Dangerous approvals never auto-approve in the background: the danger
 * category opens the app for full unlock/biometric verification, and background Allow verifies
 * risk against the live host card before resolving.
 */
export async function ensureApprovalCategories(labels: {
  allow: string;
  deny: string;
  verify: string;
}) {
  await Promise.all([
    Notifications.setNotificationCategoryAsync(APPROVAL_CATEGORY, [
      {
        identifier: APPROVAL_ALLOW_ACTION,
        buttonTitle: labels.allow,
        options: { opensAppToForeground: false, isAuthenticationRequired: true },
      },
      {
        identifier: APPROVAL_DENY_ACTION,
        buttonTitle: labels.deny,
        options: { opensAppToForeground: false, isDestructive: true },
      },
    ]),
    Notifications.setNotificationCategoryAsync(APPROVAL_DANGER_CATEGORY, [
      {
        identifier: APPROVAL_VERIFY_ACTION,
        buttonTitle: labels.verify,
        options: { opensAppToForeground: true, isAuthenticationRequired: true },
      },
      {
        identifier: APPROVAL_DENY_ACTION,
        buttonTitle: labels.deny,
        options: { opensAppToForeground: false, isDestructive: true },
      },
    ]),
  ]);
}
const permissionOf = (value: Notifications.NotificationPermissionsStatus): Permission =>
  value.granted || value.status === "granted"
    ? "granted"
    : value.status === "undetermined" && value.canAskAgain
      ? "undetermined"
      : "denied";
export async function readPermission() {
  return permissionOf(await Notifications.getPermissionsAsync());
}
/** Android 13+ shows POST_NOTIFICATIONS only once a channel exists: call ensureChannels first. */
export async function askPermission() {
  return permissionOf(
    await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: true, allowBadge: false },
    }),
  );
}

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const RouteSchema: z.ZodType<NoticeRoute> = z.discriminatedUnion("screen", [
  z.strictObject({ screen: z.literal("approval"), id }),
  z.strictObject({ screen: z.literal("browser"), botId: id, topic: id.optional() }),
  z.strictObject({ screen: z.literal("chat"), kind: z.enum(["bot", "group"]), id }),
  z.strictObject({ screen: z.literal("task"), kind: z.enum(["run", "routine"]), id }),
]);
const LocalDataSchema = z.strictObject({
  source: z.literal("pibot-local"),
  computerId: id,
  route: RouteSchema,
});
export type LocalData = z.infer<typeof LocalDataSchema>;
export function parseLocalData(data: unknown) {
  const parsed = LocalDataSchema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}
export function noticeIdentifier(eventId: string) {
  return eventId.replace(/[^A-Za-z0-9_-]/g, "_");
}
export async function presentNotice(
  notice: Notice,
  content: { title: string; body: string },
  computerId: string,
) {
  const data: LocalData = { source: "pibot-local", computerId, route: notice.route };
  const channelId =
    notice.kind === "approval" || notice.kind === "takeover" ? CHANNELS.approvals : CHANNELS.tasks;
  const categoryIdentifier =
    notice.kind === "approval"
      ? notice.requiresUnlock
        ? APPROVAL_DANGER_CATEGORY
        : APPROVAL_CATEGORY
      : undefined;
  await Notifications.scheduleNotificationAsync({
    // Same identifier = the system replaces rather than stacks a repeat of one event.
    identifier: noticeIdentifier(notice.id),
    content: {
      title: content.title,
      body: content.body,
      data,
      sound: "default",
      ...(categoryIdentifier ? { categoryIdentifier } : {}),
    },
    trigger: Platform.OS === "android" ? { channelId } : null,
  });
}
export async function updateApprovalNotice(input: {
  identifier?: string;
  computerId: string;
  approvalId: string;
  title: string;
  body: string;
  danger?: boolean;
}) {
  const targetId = input.identifier || noticeIdentifier(`approval:${input.approvalId}`);
  const data: LocalData = {
    source: "pibot-local",
    computerId: input.computerId,
    route: { screen: "approval", id: input.approvalId },
  };
  await Notifications.scheduleNotificationAsync({
    identifier: targetId,
    content: {
      title: input.title,
      body: input.body,
      data,
      sound: "default",
      categoryIdentifier: input.danger ? APPROVAL_DANGER_CATEGORY : APPROVAL_CATEGORY,
    },
    trigger: Platform.OS === "android" ? { channelId: CHANNELS.approvals } : null,
  });
}
export async function dismissNotice(identifier: string | undefined) {
  if (!identifier) return;
  await Notifications.dismissNotificationAsync(identifier).catch(() => {
    // Notification may already have been swiped away by the user.
  });
}

/**
 * Foreground display rule. Local notices were already decided (decide.ts) and always show. A push
 * that arrives while the app is open shows only if no local notice announced that event; the
 * callback records it so a later live event is not announced again.
 */
export function installNotificationHandler(remoteIsNew: (data: unknown) => Promise<boolean>) {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const data: unknown = notification.request.content.data;
      const show =
        (data as { kind?: unknown } | null)?.kind === "wake"
          ? false
          : parseLocalData(data)
            ? true
            : await remoteIsNew(data).catch(() => true);
      return {
        shouldShowBanner: show,
        shouldShowList: show,
        shouldPlaySound: show,
        shouldSetBadge: false,
      };
    },
  });
  return () => Notifications.setNotificationHandler(null);
}
export interface NotificationTap {
  data: unknown;
  actionIdentifier: string;
  notificationId: string;
}
/** Taps and action buttons, including the one that cold-started the app. */
export function listenForTaps(open: (tap: NotificationTap) => void) {
  const handle = (response: Notifications.NotificationResponse) => {
    // Handled once: a remount (e.g. pairing again) must not replay an old tap.
    Notifications.clearLastNotificationResponse();
    open({
      data: response.notification.request.content.data,
      actionIdentifier: response.actionIdentifier,
      notificationId: response.notification.request.identifier,
    });
  };
  const subscription = Notifications.addNotificationResponseReceivedListener(handle);
  const previous = Notifications.getLastNotificationResponse();
  if (previous) handle(previous);
  return () => subscription.remove();
}
/**
 * A notice this phone shows later by itself (a reminder set while no host was reachable, a
 * routine due then). Scheduled with the system, so it appears even if the app is not running.
 */
export async function scheduleLocal(
  identifier: string,
  content: { title: string; body: string },
  at: Date,
  route: NoticeRoute,
  computerId: string,
) {
  const data: LocalData = { source: "pibot-local", computerId, route };
  await Notifications.scheduleNotificationAsync({
    identifier: identifier.replace(/[^A-Za-z0-9_-]/g, "_"),
    content: { title: content.title, body: content.body, data, sound: "default" },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: at,
      ...(Platform.OS === "android" ? { channelId: CHANNELS.tasks } : {}),
    },
  });
}
export async function cancelLocal(identifier: string) {
  await Notifications.cancelScheduledNotificationAsync(identifier.replace(/[^A-Za-z0-9_-]/g, "_"));
}

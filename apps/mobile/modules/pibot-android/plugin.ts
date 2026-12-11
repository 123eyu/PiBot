import { AndroidConfig, type ConfigPlugin, withAndroidManifest } from "expo/config-plugins";

const NOTIFICATIONS_SERVICE = "space.pibot.android.PhoneNotifications";
const LINK_SERVICE = "space.pibot.android.RemoteLinkService";
const ACCESSIBILITY_SERVICE = "space.pibot.android.PibotAccessibilityService";
const SCREEN_CAPTURE_SERVICE = "space.pibot.android.ScreenCaptureService";
const FILE_PROVIDER = "androidx.core.content.FileProvider";

/**
 * Config plugin of the Android local module. The module's own manifest declares nothing;
 * READ_SMS (the opt-in fallback for phones without Google services) is added here only when
 * `readSms` is true. A Google Play build passes false: Play restricts SMS permissions to default
 * SMS apps, and even an unused declaration needs a policy exception. `expo prebuild` regenerates
 * the native project from this, so nothing is edited by hand.
 * READ_CALL_LOG (also Play-restricted) and the notification listener service share the same
 * sideload-only boundary; without them the phone reports both capabilities unsupported.
 * Amendment (2026-11-11): the remote-control foreground service (type connectedDevice) is
 * declared in every build. Play accepts the type with a Console declaration (a link to the user's
 * own paired computer); its prerequisite CHANGE_WIFI_MULTICAST_STATE is in app.config.ts.
 */
export const withPibotAndroid: ConfigPlugin<{ readSms: boolean }> = (config, { readSms }) =>
  withAndroidManifest(config, (next) => {
    const manifest = next.modResults;
    const permissions = [
      "android.permission.READ_SMS",
      "android.permission.READ_CALL_LOG",
      "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION",
    ];
    for (const permission of [
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE",
      "android.permission.WAKE_LOCK",
      "android.permission.REQUEST_INSTALL_PACKAGES",
    ])
      AndroidConfig.Permissions.addPermission(manifest, permission);
    if (readSms)
      for (const permission of permissions)
        AndroidConfig.Permissions.addPermission(manifest, permission);
    else AndroidConfig.Permissions.removePermissions(manifest, permissions);
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    const services = (app.service ?? []).filter(
      (service) =>
        service.$["android:name"] !== NOTIFICATIONS_SERVICE &&
        service.$["android:name"] !== LINK_SERVICE &&
        service.$["android:name"] !== ACCESSIBILITY_SERVICE &&
        service.$["android:name"] !== SCREEN_CAPTURE_SERVICE,
    );
    services.push({
      $: {
        "android:name": LINK_SERVICE,
        "android:exported": "false",
        "android:foregroundServiceType": "connectedDevice",
        "android:stopWithTask": "true",
      },
    } as (typeof services)[number]);
    // BIND_NOTIFICATION_LISTENER_SERVICE and BIND_ACCESSIBILITY_SERVICE guard system bindings
    // (only the system holds them); access is granted by the owner in system Settings. Both
    // services and optional MediaProjection screen capture stay in sideload builds only.
    if (readSms) {
      services.push({
        $: {
          "android:name": NOTIFICATIONS_SERVICE,
          "android:permission": "android.permission.BIND_NOTIFICATION_LISTENER_SERVICE",
          "android:exported": "true",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.service.notification.NotificationListenerService" } },
            ],
          },
        ],
      });
      services.push({
        $: {
          "android:name": ACCESSIBILITY_SERVICE,
          "android:permission": "android.permission.BIND_ACCESSIBILITY_SERVICE",
          "android:exported": "false",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.accessibilityservice.AccessibilityService" } },
            ],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.accessibilityservice",
              "android:resource": "@xml/pibot_accessibility_service",
            },
          },
        ],
      } as (typeof services)[number]);
      services.push({
        $: {
          "android:name": SCREEN_CAPTURE_SERVICE,
          "android:exported": "false",
          "android:foregroundServiceType": "mediaProjection",
          "android:stopWithTask": "true",
        },
      } as (typeof services)[number]);
    }
    app.service = services;
    // Package visibility on Android 11+ so open_app can resolve installed launchable apps by name.
    const manifestRoot = manifest.manifest as typeof manifest.manifest & {
      queries?: Array<{
        intent?: Array<{
          action?: Array<{ $: { "android:name": string } }>;
          category?: Array<{ $: { "android:name": string } }>;
        }>;
      }>;
    };
    if (readSms) {
      const queries = manifestRoot.queries ?? [];
      const hasLauncherQuery = queries.some((q) =>
        q.intent?.some(
          (item) =>
            item.action?.some((a) => a.$["android:name"] === "android.intent.action.MAIN") &&
            item.category?.some((c) => c.$["android:name"] === "android.intent.category.LAUNCHER"),
        ),
      );
      if (!hasLauncherQuery) {
        queries.push({
          intent: [
            {
              action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
              category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }],
            },
          ],
        });
      }
      manifestRoot.queries = queries;
    }
    const application = app as typeof app & {
      provider?: Array<Record<string, unknown>>;
    };
    application.provider = (application.provider ?? []).filter((provider) => {
      const attributes = provider.$ as Record<string, string> | undefined;
      return attributes?.["android:name"] !== FILE_PROVIDER;
    });
    application.provider.push({
      $: {
        "android:name": FILE_PROVIDER,
        "android:authorities": `\${applicationId}.pibot.files`,
        "android:exported": "false",
        "android:grantUriPermissions": "true",
      },
      "meta-data": [
        {
          $: {
            "android:name": "android.support.FILE_PROVIDER_PATHS",
            "android:resource": "@xml/pibot_file_paths",
          },
        },
      ],
    });
    return next;
  });

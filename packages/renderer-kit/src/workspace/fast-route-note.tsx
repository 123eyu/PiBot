import { fastRouteOn } from "@pibot/protocol";
import { Button } from "@pibot/ui";
import { useSettings, useT } from "../settings/context.ts";
import styles from "../widgets/layout-hints.module.css";

/**
 * Says once that "Faster" is on, who gets the content and where to turn it off. The brain marks it
 * due with the first request that takes the fast route, whichever topic, Bot or helper sent it, so
 * nobody else sees it. It goes with the user's own choice of the switch, or when dismissed. While
 * "Faster" starts off it never shows: a mark kept from a build where it started on must not say so.
 */
export function FastRouteNote() {
  const t = useT();
  const { settings, update } = useSettings();
  if (
    settings?.fastRouteNotice !== "due" ||
    settings.fastRoute !== undefined ||
    !fastRouteOn(settings)
  )
    return null;
  return (
    <div className={styles.hint} role="status">
      <p>{t("models.fastRoute.notice")}</p>
      <Button
        variant="ghost"
        onClick={() =>
          void update({ fastRouteNotice: "seen" }).catch(() => {
            // Not saved: the note stays and can be dismissed again.
          })
        }
      >
        {t("layoutHint.dismiss")}
      </Button>
    </div>
  );
}

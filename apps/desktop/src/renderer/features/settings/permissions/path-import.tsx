import type { MethodResults } from "@pibot/protocol";
import { layoutStyles, useRpc, useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import type { PermissionEditorProps } from "./permission-editor.ts";

export function PathImport({ data, disabled, save }: PermissionEditorProps) {
  const t = useT();
  const { peer } = useRpc();
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<MethodResults["permissions.paths.discover"]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const epoch = useRef(0);
  useEffect(() => {
    if (peer) setFailed(false);
    setPreview(undefined);
    setConfirm(false);
    setBusy(false);
    epoch.current++;
    return () => {
      epoch.current++;
    };
  }, [peer]);
  const discover = async () => {
    if (!peer || disabled || busy) return;
    const token = ++epoch.current;
    setConfirm(false);
    setBusy(true);
    setFailed(false);
    try {
      const result = await peer.call("permissions.paths.discover", { source: "terminal" });
      if (epoch.current === token) setPreview(result);
    } catch {
      if (epoch.current === token) setFailed(true);
    } finally {
      if (epoch.current === token) setBusy(false);
    }
  };
  const merged = [...new Set([...(data.pathEntries ?? []), ...(preview?.paths ?? [])])];
  return (
    <>
      <div className={layoutStyles.labelled}>
        {window.pibot.platform !== "win32" && (
          <Button
            variant="secondary"
            className={layoutStyles.small}
            disabled={disabled || busy}
            onClick={() => {
              setPreview(undefined);
              setConfirm(true);
            }}
          >
            {t("paths.terminal")}
          </Button>
        )}
      </div>
      {confirm && (
        <div className={layoutStyles.banner} role="note">
          <span>{t("paths.shellWarning")}</span>
          <Button
            className={layoutStyles.small}
            disabled={disabled || busy}
            onClick={() => void discover()}
          >
            {t("paths.read")}
          </Button>
          <Button variant="ghost" className={layoutStyles.small} onClick={() => setConfirm(false)}>
            {t("common.cancel")}
          </Button>
        </div>
      )}
      {busy && (
        <p role="status" className={layoutStyles.note}>
          {t("paths.loading")}
        </p>
      )}
      {failed && (
        <p role="alert" className={layoutStyles.alert}>
          {t("paths.error")}
        </p>
      )}
      {preview && (
        <div className={layoutStyles.inset}>
          <p className={layoutStyles.note}>
            {t("paths.sourceTerminal", {
              shell: preview.shell ?? "",
            })}
          </p>
          <ul className={layoutStyles.pathList}>
            {preview.paths.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
          <div className={layoutStyles.labelled}>
            <Button
              className={layoutStyles.small}
              disabled={disabled || busy || merged.length > 200 || !preview.paths.length}
              onClick={() =>
                void save({ pathEntries: merged }).then((ok) => {
                  if (ok) setPreview(undefined);
                })
              }
            >
              {t("paths.apply")}
            </Button>
            <Button
              variant="ghost"
              className={layoutStyles.small}
              onClick={() => setPreview(undefined)}
            >
              {t("common.cancel")}
            </Button>
          </div>
          {merged.length > 200 && (
            <p role="alert" className={layoutStyles.alert}>
              {t("paths.tooMany")}
            </p>
          )}
        </div>
      )}
    </>
  );
}

export function LaunchPaths() {
  const { peer } = useRpc();
  const t = useT();
  const [paths, setPaths] = useState<string[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setPaths(undefined);
    setFailed(false);
    if (!peer) return;
    const controller = new AbortController();
    void peer
      .call("permissions.paths.discover", { source: "process" }, { signal: controller.signal })
      .then(
        (result) => {
          if (!controller.signal.aborted) setPaths(result.paths);
        },
        () => {
          if (!controller.signal.aborted) setFailed(true);
        },
      );
    return () => controller.abort();
  }, [peer]);
  if (!paths) return <p role="status">{t(failed || !peer ? "paths.error" : "paths.loading")}</p>;
  return (
    <details className={layoutStyles.inset}>
      <summary>
        {t(paths.length === 1 ? "paths.automaticOne" : "paths.automaticMany", {
          count: paths.length,
        })}
        {paths.length > 0 && <> · {t("paths.view")}</>}
      </summary>
      <ul className={layoutStyles.pathList}>
        {paths.map((path) => (
          <li key={path}>{path}</li>
        ))}
      </ul>
    </details>
  );
}

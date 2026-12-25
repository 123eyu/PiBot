import { create } from "qrcode";
import { useMemo } from "react";
import styles from "./channels.module.css";

/** Dark on light in every theme, with the quiet margin that phone cameras need. */
export function QrCode({
  content,
  label,
  failed,
}: {
  content: string;
  label: string;
  failed: string;
}) {
  const qr = useMemo(() => {
    try {
      const { modules } = create(content, { errorCorrectionLevel: "M" });
      const cells: string[] = [];
      for (let y = 0; y < modules.size; y++)
        for (let x = 0; x < modules.size; x++)
          if (modules.get(y, x)) cells.push(`M${x + 4} ${y + 4}h1v1h-1z`);
      return { size: modules.size + 8, path: cells.join("") };
    } catch {
      return undefined;
    }
  }, [content]);
  if (!qr) return <p role="alert">{failed}</p>;
  return (
    <svg className={styles.qr} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={label}>
      <title>{label}</title>
      <path d={qr.path} fill="currentColor" />
    </svg>
  );
}

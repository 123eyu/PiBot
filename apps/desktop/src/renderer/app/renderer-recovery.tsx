import { rendererRecoveryText } from "@pibot/i18n/renderer-recovery";
import { Component, type ReactNode, useEffect } from "react";
import type { RendererRecoveryFault } from "../../shared/renderer-recovery.ts";
import styles from "./startup-display.module.css";
import { useStartupTheme } from "./startup-theme.ts";

type Language = keyof typeof rendererRecoveryText;

export function RendererRecovery({
  language,
  fault,
}: {
  language: Language;
  fault: RendererRecoveryFault;
}) {
  const text = rendererRecoveryText[language];
  const theme = useStartupTheme("system");
  useEffect(() => {
    window.pibotStartup?.reportFault(fault);
  }, [fault]);
  return (
    <main className={styles.recovery} lang={language} style={theme}>
      <h1 role="alert">{text.title}</h1>
      <p>{text.detail}</p>
      <button type="button" onClick={() => window.pibotStartup?.reloadWindow()}>
        {text.reload}
      </button>
    </main>
  );
}

export class RendererBoundary extends Component<
  { language: Language; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? (
      <RendererRecovery language={this.props.language} fault="render_error" />
    ) : (
      this.props.children
    );
  }
}

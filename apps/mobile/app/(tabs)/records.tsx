import { RecordsScreen } from "../../src/features/records/RecordsScreen.tsx";
import { BlurTarget } from "../../src/theme/glass.tsx";
import { PageTint } from "../../src/theme/page-tint.tsx";
import { TAB_TINT } from "../../src/theme/tint.ts";

// The floating tab bar blurs this page while it is in front (Android needs the target).
export default function Tab() {
  return (
    <PageTint name={TAB_TINT.records}>
      <BlurTarget name="records">
        <RecordsScreen asTab />
      </BlurTarget>
    </PageTint>
  );
}

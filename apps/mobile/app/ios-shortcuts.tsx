import { IosShortcutsScreen } from "../src/features/phone-control/IosShortcutsScreen.tsx";
import { PageTint } from "../src/theme/page-tint.tsx";

// Page colour: the phone-data page it opens from.
export default function Screen() {
  return (
    <PageTint name="pink">
      <IosShortcutsScreen />
    </PageTint>
  );
}

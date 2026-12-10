import { SmsShortcutScreen } from "../src/features/phone-data/SmsShortcutScreen.tsx";
import { PageTint } from "../src/theme/page-tint.tsx";

// Page colour: the phone-data page it opens from.
export default function Screen() {
  return (
    <PageTint name="pink">
      <SmsShortcutScreen />
    </PageTint>
  );
}

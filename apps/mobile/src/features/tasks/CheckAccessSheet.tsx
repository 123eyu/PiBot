import type { RoutineCheckAccessNeeds } from "@pibot/protocol";
import { Text, View } from "react-native";
import { useSharedText } from "../../runtime/context.tsx";
import { type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Button, ListCard, Separator } from "../../ui/controls.tsx";
import { Sheet, SheetIcon, SheetText, SheetTitle } from "../../ui/sheet.tsx";

export type CheckAccessCard = Extract<RoutineCheckAccessNeeds, { status: "confirm" }>;

/**
 * The phone's copy of the desktop check access card: the same lines (what is read, where the data
 * goes, scope, how to undo) before a routine may read a local-network page or an "ask every time"
 * site in the background.
 */
export function CheckAccessSheet({
  card,
  disabled,
  onAllow,
  onClose,
}: {
  card: CheckAccessCard | undefined;
  disabled: boolean;
  onAllow: () => void;
  onClose: () => void;
}) {
  const colors = useColors(),
    shared = useSharedText();
  const rows = card
    ? ([
        [
          "routines.checkAccess.row.reads",
          shared("routines.checkAccess.row.readsValue", { origin: card.origin }),
        ],
        ["routines.checkAccess.row.data", shared("routines.checkAccess.row.dataValue")],
        [
          "routines.checkAccess.row.scope",
          shared("routines.checkAccess.row.scopeValue", { origin: card.origin }),
        ],
        ["routines.checkAccess.row.undo", shared("routines.checkAccess.row.undoValue")],
      ] as const)
    : [];
  return (
    <Sheet visible={!!card} onClose={onClose}>
      {card && (
        <>
          <SheetIcon name={card.local ? "network" : "globe"} tone="warn" />
          <SheetTitle text={shared("routines.checkAccess.title")} center />
          {card.local && (
            <SheetText text={shared("routines.checkAccess.leadLocal", { host: card.host })} />
          )}
          {card.background && (
            <SheetText text={shared("routines.checkAccess.leadBackground", { host: card.host })} />
          )}
          <ListCard>
            {rows.map(([label, value], index) => (
              <View key={label}>
                {index > 0 && <Separator />}
                <View style={{ gap: 2, paddingVertical: 8 }}>
                  <Text style={[type.small, { color: colors.text2 }]}>{shared(label)}</Text>
                  <Text style={[type.preview, { color: colors.text }]}>{value}</Text>
                </View>
              </View>
            ))}
          </ListCard>
          <Button
            size="lg"
            variant="prim"
            title={shared("routines.checkAccess.allow")}
            disabled={disabled}
            onPress={onAllow}
          />
          <Button
            size="lg"
            variant="ghost"
            title={shared("routines.checkAccess.cancel")}
            onPress={onClose}
          />
        </>
      )}
    </Sheet>
  );
}

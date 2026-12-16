import { Modal, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../ui/Button";
import { usePalette } from "../../theme/Theme";
import { brand } from "../../theme/tokens";
import { Text } from "../ui/Typography";

/**
 * Shown right after a destination is picked: GPS guesses the pickup, so the
 * rider gets one chance to fix it before fares are quoted.
 */
export function PickupConfirmSheet({
  open,
  label,
  onConfirm,
  onChange,
}: {
  open: boolean;
  label: string;
  onConfirm: () => void;
  onChange: () => void;
}) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onConfirm}>
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.45)",
          justifyContent: "flex-end",
          padding: 16,
          paddingBottom: insets.bottom + 16,
        }}
      >
        <View style={{ backgroundColor: palette.paper, borderRadius: 24, padding: 20, gap: 12 }}>
          <View style={{ alignSelf: "center", width: 42, height: 5, borderRadius: 3, backgroundColor: palette.line, marginBottom: 2 }} />
          <Text style={{ color: palette.muted, fontSize: 12, fontWeight: "800", letterSpacing: 0.5 }}>
            CONFIRM PICKUP
          </Text>
          <View
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 12,
              borderRadius: 18,
              backgroundColor: palette.raised,
              borderWidth: 1,
              borderColor: palette.line,
              padding: 14,
            }}
          >
            <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: brand.lemonDeep, marginTop: 4 }} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: palette.ink, fontSize: 17, fontWeight: "800" }} numberOfLines={3}>
                {label}
              </Text>
              <Text style={{ color: palette.muted }}>We send your driver to this spot.</Text>
            </View>
          </View>
          <Text style={{ color: palette.muted, lineHeight: 20 }}>
            Check the pin. If you are not here, change the pickup before you see fares.
          </Text>
          <Button label="Yes, this is my pickup" onPress={onConfirm} />
          <Button label="Change pickup" kind="quiet" onPress={onChange} />
        </View>
      </View>
    </Modal>
  );
}

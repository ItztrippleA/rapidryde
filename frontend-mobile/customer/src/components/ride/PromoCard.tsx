import { useState } from "react";
import { Pressable, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { usePalette } from "../../theme/Theme";
import { Text, TextInput } from "../ui/Typography";
import { naira } from "../../lib/format";

type Props = {
  /** Applied code, uppercase; empty when none. */
  code: string;
  /** Money off the current quote, in naira. */
  discount: number;
  onApply: (code: string) => void;
  onRemove: () => void;
};

/**
 * Promo entry as a card rather than a bare link: the accent frame, tag badge and
 * filled CTA make it findable next to the payment row, and an applied code keeps
 * the accent tint plus the amount it saved.
 */
export function PromoCard({ code, discount, onApply, onRemove }: Props) {
  const palette = usePalette();
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const applied = code.length > 0;
  const subtitle = applied
    ? discount > 0
      ? `${naira(discount)} off this ride`
      : "Applied to this quote"
    : "Add a code and pay less on this ride.";

  function submit() {
    const next = draft.trim().toUpperCase();
    if (!next) return;
    onApply(next);
    setDraft("");
    setOpen(false);
  }

  return (
    <View
      style={{
        borderRadius: 18,
        borderWidth: 1.5,
        borderColor: applied ? palette.accent : palette.line,
        backgroundColor: applied ? palette.accentSoft : palette.paper,
        padding: 14,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: 19,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: applied ? palette.accent : palette.accentSoft,
          }}
        >
          <Ionicons name="pricetag" size={18} color={applied ? palette.accentInk : palette.accent} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: palette.ink, fontWeight: "800" }}>
            {applied ? `Promo ${code} applied` : "Have a promo code?"}
          </Text>
          <Text style={{ color: palette.muted, fontSize: 12, lineHeight: 16 }}>{subtitle}</Text>
        </View>
        {applied ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Remove promo code" onPress={onRemove} hitSlop={10}>
            <Text style={{ color: palette.accent, fontWeight: "800" }}>Remove</Text>
          </Pressable>
        ) : open ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add a promo code"
            onPress={() => setOpen(true)}
            style={{
              minHeight: 34,
              paddingHorizontal: 14,
              borderRadius: 999,
              backgroundColor: palette.accent,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ color: palette.accentInk, fontWeight: "800", fontSize: 13 }}>Add</Text>
          </Pressable>
        )}
      </View>

      {open && !applied ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={submit}
            returnKeyType="done"
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="Enter code"
            placeholderTextColor={palette.muted}
            style={{
              flex: 1,
              minHeight: 46,
              borderRadius: 12,
              paddingHorizontal: 14,
              color: palette.ink,
              backgroundColor: palette.paper,
              borderWidth: 1,
              borderColor: palette.fieldLine,
              fontWeight: "700",
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Apply promo code"
            onPress={submit}
            style={{
              minHeight: 46,
              paddingHorizontal: 16,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: palette.accent,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ color: palette.accent, fontWeight: "800" }}>Apply</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

import { useEffect, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../ui/Button";
import { usePalette } from "../../theme/Theme";
import { Text, TextInput } from "../ui/Typography";

const PRE_TRIP = [
  { id: "changed_plans", label: "Changed my plans" },
  { id: "driver_late", label: "Driver taking too long" },
  { id: "wrong_place", label: "Wrong pickup or dropoff" },
  { id: "found_another", label: "Found another ride" },
] as const;

/** Trip-in-progress reasons — distance-based settlement applies. */
const MID_TRIP = [
  { id: "harassment", label: "Harassment" },
  { id: "rude", label: "Rude" },
  { id: "stopping_here", label: "Stopping here" },
  { id: "accident", label: "Accident" },
] as const;

export function CancelReasonSheet({
  open,
  onClose,
  onConfirm,
  busy,
  midTrip,
  fareHint,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
  busy?: boolean;
  /** Trip already started — distance-based fare applies. */
  midTrip?: boolean;
  /** e.g. "About ₦1,200 for 3.2 km so far" */
  fareHint?: string;
}) {
  const suggestions = midTrip ? MID_TRIP : PRE_TRIP;
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const [reasonId, setReasonId] = useState("");
  const [extra, setExtra] = useState("");
  const [canDismiss, setCanDismiss] = useState(false);
  const selected = suggestions.find((item) => item.id === reasonId);
  const canConfirm = Boolean(selected);

  useEffect(() => {
    if (!open) {
      setReasonId("");
      setExtra("");
      setCanDismiss(false);
      return;
    }
    // Same tap that opens the sheet can hit the backdrop and close it instantly.
    setCanDismiss(false);
    const timer = setTimeout(() => setCanDismiss(true), 400);
    return () => clearTimeout(timer);
  }, [open]);

  function dismiss() {
    if (busy) return;
    setReasonId("");
    setExtra("");
    onClose();
  }

  function dismissBackdrop() {
    if (!canDismiss) return;
    dismiss();
  }

  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      onRequestClose={dismiss}
    >
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.45)",
          justifyContent: "flex-end",
          padding: 16,
          paddingBottom: insets.bottom + 16,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss cancel"
          onPress={dismissBackdrop}
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
          }}
        />
        <View
          style={{
            backgroundColor: palette.paper,
            borderRadius: 24,
            padding: 20,
            gap: 12,
          }}
        >
          <Text style={{ color: palette.ink, fontSize: 22, fontWeight: "800" }}>
            {midTrip ? "End trip here?" : "Cancel this trip?"}
          </Text>
          <Text style={{ color: palette.muted, lineHeight: 22 }}>
            {midTrip
              ? "Pick a reason. You pay for the distance already covered; your driver keeps that amount."
              : "Tell us why you are cancelling. This helps us improve the next ride."}
          </Text>
          {fareHint ? (
            <Text style={{ color: palette.ink, fontWeight: "700", lineHeight: 22 }}>
              {fareHint}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {suggestions.map((item) => {
              const on = reasonId === item.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => setReasonId(item.id)}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: on ? palette.accent : palette.line,
                    backgroundColor: on ? palette.accentSoft : palette.raised,
                  }}
                >
                  <Text
                    style={{
                      color: palette.ink,
                      fontWeight: "600",
                      fontSize: 13,
                    }}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <TextInput
            value={extra}
            onChangeText={setExtra}
            placeholder="Add a short note (optional)"
            placeholderTextColor={palette.muted}
            multiline
            style={{
              minHeight: 72,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: palette.fieldLine,
              backgroundColor: palette.raised,
              color: palette.ink,
              paddingHorizontal: 14,
              paddingVertical: 12,
              textAlignVertical: "top",
              fontSize: 15,
            }}
          />
          <Button
            label={midTrip ? "End trip & settle" : "Confirm cancel"}
            kind="danger"
            loading={busy}
            disabled={!canConfirm}
            onPress={() => {
              if (!selected || busy) return;
              const note = extra.trim()
                ? `${selected.id}: ${selected.label} — ${extra.trim()}`
                : `${selected.id}: ${selected.label}`;
              onConfirm(note);
            }}
          />
          <Button
            label={midTrip ? "Continue trip" : "Keep trip"}
            kind="quiet"
            disabled={busy}
            onPress={dismiss}
          />
        </View>
      </View>
    </Modal>
  );
}

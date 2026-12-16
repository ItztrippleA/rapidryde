import { useState, type ReactNode } from "react";
import { Pressable, View, type KeyboardTypeOptions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { usePalette } from "../../theme/Theme";
import { Text, TextInput } from "./Typography";

export function Field({
  label,
  value,
  onChangeText,
  error,
  hint,
  placeholder,
  keyboardType,
  secureTextEntry,
  autoCapitalize = "sentences",
  maxLength,
  multiline,
  /** Fixed decoration inside the box, left of the text — a flag, a country code. */
  prefix,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  error?: string;
  hint?: string;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  secureTextEntry?: boolean;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  maxLength?: number;
  multiline?: boolean;
  prefix?: ReactNode;
}) {
  const palette = usePalette();
  const [revealed, setRevealed] = useState(false);
  const isSecret = Boolean(secureTextEntry);

  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: palette.muted, fontSize: 13, fontWeight: "600" }}>{label}</Text>
      <View style={{ position: "relative", justifyContent: "center" }}>
        <View
          style={{
            minHeight: multiline ? 96 : 56,
            borderRadius: 14,
            paddingHorizontal: 16,
            paddingRight: isSecret ? 48 : 16,
            paddingVertical: multiline ? 12 : 0,
            backgroundColor: palette.raised,
            borderWidth: 1,
            borderColor: error ? "#C4482D" : palette.fieldLine,
            flexDirection: "row",
            alignItems: multiline ? "flex-start" : "center",
          }}
        >
          {prefix ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginRight: 10 }}>{prefix}</View>
          ) : null}
          <TextInput
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            placeholderTextColor={palette.muted}
            keyboardType={keyboardType}
            secureTextEntry={isSecret && !revealed}
            autoCapitalize={autoCapitalize}
            autoCorrect={false}
            maxLength={maxLength}
            multiline={multiline}
            style={{
              flex: 1,
              minHeight: multiline ? 72 : undefined,
              color: palette.ink,
              fontSize: 16,
              paddingVertical: 0,
              textAlignVertical: multiline ? "top" : "center",
            }}
          />
        </View>
        {isSecret ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? "Hide password" : "Show password"}
            onPress={() => setRevealed((open) => !open)}
            hitSlop={8}
            style={{
              position: "absolute",
              right: 4,
              top: 0,
              bottom: 0,
              width: 44,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons name={revealed ? "eye-off-outline" : "eye-outline"} size={22} color={palette.muted} />
          </Pressable>
        ) : null}
      </View>
      {error ? <Text style={{ color: "#C4482D", fontSize: 13 }}>{error}</Text> : null}
      {hint && !error ? <Text style={{ color: palette.muted, fontSize: 13, lineHeight: 18 }}>{hint}</Text> : null}
    </View>
  );
}

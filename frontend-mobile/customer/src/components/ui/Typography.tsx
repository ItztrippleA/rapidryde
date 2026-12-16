import { forwardRef } from "react";
import {
  StyleSheet,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputInstance,
  type TextInputProps,
  type TextProps,
  type TextStyle,
} from "react-native";
import { fontForWeight } from "../../theme/fonts";

/**
 * App text in Bricolage Grotesque. RN has no global default font, so screens use
 * these wrappers instead of Text/TextInput. The style's fontWeight picks the face
 * (a custom family plus a numeric weight does not resolve on Android), and an
 * explicit fontFamily still wins.
 */
function resolveFont(style: TextProps["style"] | TextInputProps["style"]) {
  const flat = (StyleSheet.flatten(style) || {}) as TextStyle;
  if (flat.fontFamily) return { fontFamily: flat.fontFamily, fontWeight: flat.fontWeight };
  return { fontFamily: fontForWeight(flat.fontWeight), fontWeight: "normal" as const };
}

export function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[style, resolveFont(style)]} />;
}

export const TextInput = forwardRef<TextInputInstance, TextInputProps>(function TextInput({ style, ...rest }, ref) {
  return <RNTextInput ref={ref} {...rest} style={[style, resolveFont(style)]} />;
});

import { useFonts } from "expo-font";
import type { TextStyle } from "react-native";

/**
 * Bricolage Grotesque (SIL OFL, see assets/fonts/OFL.txt).
 *
 * Keys are the fonts' PostScript names — iOS resolves a loaded font by that name,
 * Android by the key passed to `useFonts`, so the same strings work on both.
 */
const assets = {
  "BricolageGrotesque-Regular": require("../../assets/fonts/BricolageGrotesque-Regular.ttf"),
  "BricolageGrotesque-Medium": require("../../assets/fonts/BricolageGrotesque-Medium.ttf"),
  "BricolageGrotesque-SemiBold": require("../../assets/fonts/BricolageGrotesque-SemiBold.ttf"),
  "BricolageGrotesque-Bold": require("../../assets/fonts/BricolageGrotesque-Bold.ttf"),
  "BricolageGrotesque-ExtraBold": require("../../assets/fonts/BricolageGrotesque-ExtraBold.ttf"),
};

export const font = {
  regular: "BricolageGrotesque-Regular",
  medium: "BricolageGrotesque-Medium",
  semibold: "BricolageGrotesque-SemiBold",
  bold: "BricolageGrotesque-Bold",
  extraBold: "BricolageGrotesque-ExtraBold",
} as const;

/** Bricolage ships 200–800, so 900 maps down to ExtraBold. */
export function fontForWeight(weight?: TextStyle["fontWeight"]) {
  const numeric = Number(weight) || 400;
  if (numeric <= 400) return font.regular;
  if (numeric <= 500) return font.medium;
  if (numeric <= 600) return font.semibold;
  if (numeric <= 700) return font.bold;
  return font.extraBold;
}

/**
 * Loads the family and reports whether text may render yet.
 * A font failure must not block the app — system text beats a stuck splash.
 */
export function useBricolageFonts() {
  const [loaded, error] = useFonts(assets);
  if (error && __DEV__) console.warn("[fonts] Bricolage Grotesque failed to load", error.message);
  return loaded || Boolean(error);
}

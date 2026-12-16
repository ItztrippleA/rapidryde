import { useId } from "react";
import { Defs, G, LinearGradient, Mask, Path, Rect, Stop, Svg } from "react-native-svg";
import { usePalette } from "../../theme/Theme";

/**
 * Adire-inspired lattice — alternating rings and diamonds — used as a quiet
 * brand band on the first screen. Scales to its container, so give it a size.
 */
const TILES = [
  "M30 20C30 25.5228 25.5228 30 20 30C14.4772 30 10 25.5228 10 20C10 14.4772 14.4772 10 20 10C25.5228 10 30 14.4772 30 20Z",
  "M48 20L60 8L72 20L60 32L48 20Z",
  "M110 20C110 25.5228 105.523 30 100 30C94.4772 30 90 25.5228 90 20C90 14.4772 94.4772 10 100 10C105.523 10 110 14.4772 110 20Z",
  "M128 20L140 8L152 20L140 32L128 20Z",
  "M190 20C190 25.5228 185.523 30 180 30C174.477 30 170 25.5228 170 20C170 14.4772 174.477 10 180 10C185.523 10 190 14.4772 190 20Z",
  "M208 20L220 8L232 20L220 32L208 20Z",
  "M270 20C270 25.5228 265.523 30 260 30C254.477 30 250 25.5228 250 20C250 14.4772 254.477 10 260 10C265.523 10 270 14.4772 270 20Z",
  "M288 20L300 8L312 20L300 32L288 20Z",
  "M8 60L20 48L32 60L20 72L8 60Z",
  "M70 60C70 65.5228 65.5228 70 60 70C54.4772 70 50 65.5228 50 60C50 54.4772 54.4772 50 60 50C65.5228 50 70 54.4772 70 60Z",
  "M88 60L100 48L112 60L100 72L88 60Z",
  "M150 60C150 65.5228 145.523 70 140 70C134.477 70 130 65.5228 130 60C130 54.4772 134.477 50 140 50C145.523 50 150 54.4772 150 60Z",
  "M168 60L180 48L192 60L180 72L168 60Z",
  "M230 60C230 65.5228 225.523 70 220 70C214.477 70 210 65.5228 210 60C210 54.4772 214.477 50 220 50C225.523 50 230 54.4772 230 60Z",
  "M248 60L260 48L272 60L260 72L248 60Z",
  "M310 60C310 65.5228 305.523 70 300 70C294.477 70 290 65.5228 290 60C290 54.4772 294.477 50 300 50C305.523 50 310 54.4772 310 60Z",
  "M30 100C30 105.523 25.5228 110 20 110C14.4772 110 10 105.523 10 100C10 94.4772 14.4772 90 20 90C25.5228 90 30 94.4772 30 100Z",
  "M48 100L60 88L72 100L60 112L48 100Z",
  "M110 100C110 105.523 105.523 110 100 110C94.4772 110 90 105.523 90 100C90 94.4772 94.4772 90 100 90C105.523 90 110 94.4772 110 100Z",
  "M128 100L140 88L152 100L140 112L128 100Z",
  "M190 100C190 105.523 185.523 110 180 110C174.477 110 170 105.523 170 100C170 94.4772 174.477 90 180 90C185.523 90 190 94.4772 190 100Z",
  "M208 100L220 88L232 100L220 112L208 100Z",
  "M270 100C270 105.523 265.523 110 260 110C254.477 110 250 105.523 250 100C250 94.4772 254.477 90 260 90C265.523 90 270 94.4772 270 100Z",
  "M288 100L300 88L312 100L300 112L288 100Z",
];

export function AdirePattern({ color, opacity = 0.08 }: { color?: string; opacity?: number }) {
  const palette = usePalette();
  const stroke = color ?? (palette.mode === "dark" ? palette.ink : "#263A2C");
  /** useId keeps the mask unique; its colons are stripped so url(#…) resolves. */
  const maskId = `adireFade${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <Svg width="100%" height="100%" viewBox="0 0 320 128" fill="none">
      <Defs>
        {/* Fades the band in at the top and out at the bottom. */}
        <LinearGradient id={`${maskId}-grad`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0" />
          <Stop offset="0.28" stopColor="#FFFFFF" stopOpacity="1" />
          <Stop offset="0.72" stopColor="#FFFFFF" stopOpacity="1" />
          <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </LinearGradient>
        <Mask id={maskId} x="0" y="0" width="320" height="128">
          <Rect x="0" y="0" width="320" height="128" fill={`url(#${maskId}-grad)`} />
        </Mask>
      </Defs>
      <G opacity={opacity} mask={`url(#${maskId})`}>
        {TILES.map((d) => (
          <Path key={d} d={d} strokeWidth={2} stroke={stroke} />
        ))}
      </G>
    </Svg>
  );
}

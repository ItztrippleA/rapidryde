import { useEffect, useState } from "react";
import { View } from "react-native";
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { usePalette } from "../../theme/Theme";
import { Text } from "../ui/Typography";
import { naira } from "../../lib/format";
import type { Promo } from "../../lib/fare";

/** "10% off city rides, capped at ₦2,000" — built from the fare engine's promo record. */
function detailFor(promo: Promo) {
  if (promo.kind === "percent") {
    return `${promo.value}% off city rides${promo.cap ? `, capped at ${naira(promo.cap)}` : ""}`;
  }
  return `${naira(promo.value)} off city rides${promo.minFare ? ` on fares from ${naira(promo.minFare)}` : ""}`;
}

/**
 * Highlights a live promo above the booking card: accent-tinted card, a slow
 * breathing tag badge, and a light sweep across the surface so the offer reads
 * as active without a spinner or a blinking element.
 */
export function PromoBanner({ promo }: { promo: Promo }) {
  const palette = usePalette();
  const [width, setWidth] = useState(0);
  const sweep = useSharedValue(0);
  const breathe = useSharedValue(0);

  useEffect(() => {
    sweep.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.ease) }),
        withDelay(2600, withTiming(0, { duration: 0 })),
      ),
      -1,
      false,
    );
    breathe.value = withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.ease) }), -1, true);
  }, [breathe, sweep]);

  const sweepStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: interpolate(sweep.value, [0, 1], [-100, width + 100]) }, { rotate: "16deg" }],
    opacity: interpolate(sweep.value, [0, 0.15, 0.85, 1], [0, 0.5, 0.5, 0]),
  }));
  const badgeStyle = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(breathe.value, [0, 1], [1, 1.08]) }],
  }));

  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{
        overflow: "hidden",
        borderRadius: 18,
        borderWidth: 1.5,
        borderColor: palette.accent,
        backgroundColor: palette.accentSoft,
        padding: 12,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      <Animated.View
        style={[
          badgeStyle,
          {
            width: 38,
            height: 38,
            borderRadius: 19,
            backgroundColor: palette.accent,
            alignItems: "center",
            justifyContent: "center",
          },
        ]}
      >
        <Ionicons name="pricetag" size={18} color={palette.accentInk} />
      </Animated.View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: palette.ink, fontWeight: "800", letterSpacing: 0.4 }}>{promo.code}</Text>
        <Text style={{ color: palette.muted, fontSize: 12, lineHeight: 16 }}>{detailFor(promo)}</Text>
      </View>
      <Animated.View
        pointerEvents="none"
        style={[
          { position: "absolute", top: -24, bottom: -24, width: 72, backgroundColor: "rgba(255,255,255,0.5)" },
          sweepStyle,
        ]}
      />
    </View>
  );
}

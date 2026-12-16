import { useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { router } from "expo-router";
import { usePalette } from "../../theme/Theme";
import { Text } from "../ui/Typography";
import {
  completeGoogleSignIn,
  googleErrorMessage,
  googleSignInConfigured,
  promptGoogleIdToken,
} from "../../lib/googleAuth";
import { SKIP_NIN_VERIFICATION } from "../../lib/flags";
import { useCustomerStore } from "../../store/useCustomerStore";

export function GoogleSignInButton({
  label = "Continue with Google",
  onError,
}: {
  label?: string;
  onError?: (message: string) => void;
}) {
  const palette = usePalette();
  const [loading, setLoading] = useState(false);
  const configured = googleSignInConfigured();

  if (!configured) return null;

  async function onPress() {
    onError?.("");
    setLoading(true);
    try {
      const idToken = await promptGoogleIdToken();
      if (!idToken) return;
      const { needsProfile } = await completeGoogleSignIn(idToken);
      const identity = useCustomerStore.getState().identity;
      if (needsProfile) {
        router.replace("/(app)/home");
        return;
      }
      if (
        !SKIP_NIN_VERIFICATION &&
        identity.status !== "approved" &&
        identity.status !== "pending"
      ) {
        router.replace("/identity");
        return;
      }
      router.replace("/(app)/home");
    } catch (err) {
      const message = googleErrorMessage(err);
      if (message) onError?.(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Pressable
      accessibilityRole="button"
      disabled={loading}
      onPress={() => {
        void onPress();
      }}
      style={({ pressed }) => ({
        minHeight: 56,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: palette.line,
        backgroundColor: palette.paper,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        opacity: loading ? 0.55 : pressed ? 0.86 : 1,
        paddingHorizontal: 16,
      })}
    >
      {loading ? (
        <ActivityIndicator color={palette.ink} />
      ) : (
        <>
          <GoogleMark />
          <Text style={{ color: palette.ink, fontWeight: "700", fontSize: 16 }}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

function GoogleMark() {
  return (
    <View style={{ width: 20, height: 20 }}>
      <Svg width={20} height={20} viewBox="0 0 48 48">
        <Path
          fill="#FFC107"
          d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 8 3l5.7-5.7C34.2 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.3-.4-3.5z"
        />
        <Path
          fill="#FF3D00"
          d="M6.3 14.7 12.9 19.6C14.7 15.1 18.9 12 24 12c3.1 0 5.8 1.1 8 3l5.7-5.7C34.2 6.1 29.3 4 24 4 16.3 4 9.6 8.3 6.3 14.7z"
        />
        <Path
          fill="#4CAF50"
          d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.3 35.5 26.8 36.5 24 36.5c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"
        />
        <Path
          fill="#1976D2"
          d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4.1 5.5l.1.1 6.2 5.2C39.1 37.1 44 32.5 44 24c0-1.2-.1-2.3-.4-3.5z"
        />
      </Svg>
    </View>
  );
}

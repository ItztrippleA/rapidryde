import { useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { Screen } from "../../components/ui/Screen";
import { Logo } from "../../components/ui/Logo";
import { AdirePattern } from "../../components/ui/AdirePattern";
import { Button } from "../../components/ui/Button";
import { GoogleSignInButton } from "../../components/auth/GoogleSignInButton";
import { usePalette } from "../../theme/Theme";
import { hasApi } from "../../lib/api";
import { saveSession } from "../../lib/session";
import { uid } from "../../lib/format";
import { useCustomerStore } from "../../store/useCustomerStore";
import { Text } from "../../components/ui/Typography";

export default function Welcome() {
  const palette = usePalette();
  const [googleError, setGoogleError] = useState("");
  // Nudge the display down on short/narrow phones so the band and headline fit.
  const { width, height } = useWindowDimensions();
  const small = width < 360 || height < 680;
  const headSize = small ? 32 : 38;
  const headLine = Math.round(headSize * 1.16);

  async function enter() {
    await saveSession(uid("tok"), uid("ref"));
    useCustomerStore.getState().setOnboarded();
    useCustomerStore.getState().completeAuth("preview");
    useCustomerStore.getState().saveIdentity({
      maskedNin: "*******0000",
      selfieUri: "",
      slipUri: "",
      status: "approved",
      failureReason: "",
      consented: true,
      matchConfidence: 100,
    });
    router.replace("/(app)/home");
  }

  return (
    <Screen
      footer={
        <>
          {hasApi() ? null : <Button label="Continue" onPress={() => void enter()} />}
          {hasApi() ? (
            <>
              <GoogleSignInButton label="Continue with Google" onError={setGoogleError} />
              {googleError ? (
                <Text style={{ color: "#C4482D", textAlign: "center", lineHeight: 20 }}>{googleError}</Text>
              ) : null}
              <Text style={{ color: palette.muted, textAlign: "center", fontSize: 13 }}>or</Text>
            </>
          ) : null}
          <Button label="Create an account" kind={hasApi() ? "primary" : "quiet"} onPress={() => router.push("/signup")} />
          <Button label="Sign in" kind="quiet" onPress={() => router.push("/login")} />
        </>
      }
    >
      <View>
        <Logo width={132} />
        <View
          style={{
            width: "100%",
            maxHeight: 160,
            aspectRatio: 320 / 128,
            marginTop: small ? 10 : 16,
            marginBottom: small ? 18 : 26,
          }}
        >
          <AdirePattern />
        </View>
        <Text style={{ color: palette.ink, fontSize: headSize, lineHeight: headLine, fontWeight: "800" }}>
          Your city{"\n"}your culture{"\n"}your ryd
        </Text>
        <Text style={{ color: palette.muted, fontSize: 16, lineHeight: 24, marginTop: small ? 10 : 14 }}>
          Book in seconds. Know your driver. Know where you are going.
        </Text>
      </View>
    </Screen>
  );
}

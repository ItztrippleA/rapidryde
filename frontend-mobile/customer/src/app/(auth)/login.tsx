import { useState } from "react";
import { Pressable } from "react-native";
import { router } from "expo-router";
import { Screen } from "../../components/ui/Screen";
import { Field } from "../../components/ui/Field";
import { Button } from "../../components/ui/Button";
import { GoogleSignInButton } from "../../components/auth/GoogleSignInButton";
import { usePalette } from "../../theme/Theme";
import { formatNational, normalizeNigerian } from "../../lib/phone";
import { useCustomerStore } from "../../store/useCustomerStore";
import { api, hasApi } from "../../lib/api";
import { showAuthError } from "../../lib/authErrors";
import { saveSession } from "../../lib/session";
import { uid } from "../../lib/format";
import { Text } from "../../components/ui/Typography";
import { NigeriaFlag } from "../../components/ui/NigeriaFlag";

export default function Login() {
  const palette = usePalette();
  const known = useCustomerStore((s) => s.phone);
  const completeAuth = useCustomerStore((s) => s.completeAuth);
  // The +234 prefix is fixed in the field, so state holds only the 10 national digits.
  const [phone, setPhone] = useState(hasApi() ? formatNational(known || "") : known || "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function signIn() {
    const typed = phone.trim();
    const normalised = normalizeNigerian(phone);
    if (hasApi()) {
      if (!normalised) {
        setError("Enter a Nigerian mobile number.");
        return;
      }
      if (password.length < 8) {
        setError("Enter your password.");
        return;
      }
    }
    setLoading(true);
    setError("");
    try {
      if (hasApi()) {
        const body = await api<{
          token: string;
          refresh: string;
          user?: {
            publicCode?: string | null;
            identity?: {
              maskedNin?: string | null;
              status?: string | null;
              failureReason?: string | null;
              matchConfidence?: number | null;
              consented?: boolean;
            } | null;
          };
        }>("/auth/login", {
          method: "POST",
          body: JSON.stringify({ phone: normalised, password, role: "customer" }),
        });
        await saveSession(body.token, body.refresh);
        // completeAuth marks onboarded + skips unfinished NIN so home always opens.
        completeAuth(normalised ?? typed, undefined, { publicCode: body.user?.publicCode ?? undefined });
        // Always refresh profile / identity so local persist is not stale after server changes.
        const { syncCustomerProfileFromApi } = await import("../../lib/syncProfile");
        await syncCustomerProfileFromApi();
      } else {
        await saveSession(uid("tok"), uid("ref"));
        completeAuth(typed || "preview");
      }
      const { SKIP_NIN_VERIFICATION } = await import("../../lib/flags");
      const identity = useCustomerStore.getState().identity;
      if (
        !SKIP_NIN_VERIFICATION &&
        identity.status !== "approved" &&
        identity.status !== "pending"
      ) {
        router.replace("/identity");
      } else {
        router.replace("/(app)/home");
      }
    } catch (err) {
      const message = showAuthError(err, "Sign in failed");
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen
      footer={
        <>
          {hasApi() ? (
            <>
              <GoogleSignInButton label="Continue with Google" onError={setError} />
              <Text style={{ color: palette.muted, textAlign: "center", fontSize: 13 }}>or</Text>
            </>
          ) : null}
          <Button label="Sign in" onPress={() => void signIn()} loading={loading} />
          <Button label="Create an account" kind="quiet" onPress={() => router.push("/signup")} />
        </>
      }
    >
      <Text style={{ color: palette.ink, fontSize: 32, fontWeight: "700" }}>Welcome back</Text>
      <Text style={{ color: palette.muted, fontSize: 16, lineHeight: 24 }}>
        Sign in with Google or your mobile number.
      </Text>
      <Field
        label="Mobile number"
        value={phone}
        onChangeText={(text) => setPhone(hasApi() ? formatNational(text) : text)}
        keyboardType={hasApi() ? "phone-pad" : "default"}
        autoCapitalize="none"
        prefix={
          hasApi() ? (
            <>
              <NigeriaFlag width={24} />
              <Text style={{ color: palette.ink, fontSize: 16, fontWeight: "700" }}>+234</Text>
            </>
          ) : undefined
        }
      />
      <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" error={error} />
      <Pressable onPress={() => router.push("/forgot")} style={{ minHeight: 44, justifyContent: "center" }}>
        <Text style={{ color: palette.accent, fontWeight: "700" }}>Forgot password</Text>
      </Pressable>
    </Screen>
  );
}

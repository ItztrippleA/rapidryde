import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { router } from "expo-router";
import { Screen } from "../../components/ui/Screen";
import { Field } from "../../components/ui/Field";
import { Button } from "../../components/ui/Button";
import { PhotoSlot } from "../../components/kyc/PhotoSlot";
import { usePalette } from "../../theme/Theme";
import { useCustomerStore, type IdentityStatus } from "../../store/useCustomerStore";
import { api, ApiError, hasApi } from "../../lib/api";
import { maskTail } from "../../lib/format";
import { SKIP_NIN_VERIFICATION } from "../../lib/flags";
import { Text } from "../../components/ui/Typography";

function statusCopy(status: IdentityStatus): { title: string; body: string; tone: string } {
  if (status === "approved") {
    return {
      title: "Identification verified",
      body: "Your NIN was verified. You can book rides.",
      tone: "#8FB800",
    };
  }
  if (status === "pending") {
    return {
      title: "Verification in progress",
      body: "We have your NIN. Our team will review it shortly. You can leave this screen and come back later.",
      tone: "#C9A227",
    };
  }
  if (status === "rejected") {
    return {
      title: "Identification not verified",
      body: "The last check did not pass. Fix the issue below and try again.",
      tone: "#C4482D",
    };
  }
  return {
    title: "Identification not verified",
    body: "Add your NIN and a photo of your NIN slip before booking. This phone only keeps a masked NIN.",
    tone: "#C9A227",
  };
}

export default function Identity() {
  const palette = usePalette();
  const profile = useCustomerStore((s) => s.profile);
  const saved = useCustomerStore((s) => s.identity);
  const saveIdentity = useCustomerStore((s) => s.saveIdentity);
  const [editing, setEditing] = useState(saved.status === "missing" || saved.status === "rejected");
  const [nin, setNin] = useState("");
  const [slip, setSlip] = useState(saved.slipUri || "");
  const [consent, setConsent] = useState(saved.consented);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const copy = useMemo(() => statusCopy(saved.status), [saved.status]);
  const showForm = editing && saved.status !== "approved" && saved.status !== "pending";

  function skipForNow() {
    saveIdentity({
      maskedNin: saved.maskedNin || "*******skip",
      selfieUri: "",
      slipUri: saved.slipUri || "",
      status: "approved",
      failureReason: "",
      consented: true,
      matchConfidence: 100,
    });
    router.replace("/(app)/home");
  }

  async function submit() {
    if (!/^\d{11}$/.test(nin)) {
      setError("Enter the 11-digit NIN. You can find it on your NIN slip or by dialling *346#.");
      return;
    }
    if (!slip) {
      setError("Upload a clear photo of your NIN slip or NIN card.");
      return;
    }
    if (!consent) {
      setError("Tick the consent box before this is submitted.");
      return;
    }

    const snapshot = nin;
    setNin("");
    setLoading(true);
    setError("");
    try {
      let status: "pending" | "approved" | "rejected" = "pending";
      let failureReason = "";
      let masked = maskTail(snapshot, 4);

      if (hasApi()) {
        const payload = {
          nin: snapshot,
          slipAttached: Boolean(slip),
          slipUrl: slip,
        };
        // Optimistic "verifying" so the UI is not just the blank form again.
        saveIdentity({
          maskedNin: masked,
          slipUri: slip,
          selfieUri: "",
          status: "pending",
          failureReason: "",
          consented: true,
        });
        setEditing(false);
        const body = await api<{
          status?: string;
          masked?: string;
          failureReason?: string;
        }>("/kyc/nin", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        masked = body.masked || masked;
        if (body.status === "approved") {
          status = "approved";
        } else if (body.status === "rejected") {
          status = "rejected";
          failureReason =
            body.failureReason ||
            "This NIN could not be verified. Check the number and try again.";
        } else {
          status = "pending";
        }
      } else {
        status = "approved";
      }

      saveIdentity({
        maskedNin: masked,
        slipUri: slip,
        selfieUri: "",
        status,
        failureReason,
        consented: true,
      });

      if (status === "rejected") {
        setError(failureReason);
        setEditing(true);
        return;
      }
      if (status === "approved") {
        router.replace("/(app)/home");
        return;
      }
      setEditing(false);
    } catch (err) {
      const reason =
        err instanceof ApiError
          ? err.message
          : "The verification service could not accept this attempt.";
      saveIdentity({
        maskedNin: maskTail(snapshot, 4),
        slipUri: slip,
        selfieUri: "",
        status: "rejected",
        failureReason: reason,
        consented: true,
      });
      setError(reason);
      setEditing(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen
      footer={
        <>
          {showForm ? (
            <Button
              label={loading ? "Verifying…" : "Verify my identity"}
              onPress={() => void submit()}
              loading={loading}
            />
          ) : saved.status === "approved" ? (
            <Button label="Continue" onPress={() => router.replace("/(app)/home")} />
          ) : saved.status === "pending" ? (
            <Button label="Back to home" kind="quiet" onPress={() => router.replace("/(app)/home")} />
          ) : (
            <Button
              label="Start verification"
              onPress={() => {
                setEditing(true);
                setError("");
              }}
            />
          )}
          {!showForm && saved.status !== "approved" ? (
            <Button label="Not now" kind="quiet" onPress={() => router.replace("/(app)/home")} />
          ) : null}
          {SKIP_NIN_VERIFICATION && saved.status !== "approved" ? (
            <Button label="Skip for now" kind="quiet" onPress={skipForNow} />
          ) : null}
          {showForm ? (
            <Button label="Cancel" kind="quiet" onPress={() => setEditing(false)} />
          ) : null}
        </>
      }
    >
      <Text style={{ color: palette.muted, fontWeight: "700", letterSpacing: 0.4 }}>IDENTITY</Text>
      <Text style={{ color: copy.tone, fontSize: 32, fontWeight: "700", letterSpacing: -0.6 }}>{copy.title}</Text>
      <Text style={{ color: palette.muted, lineHeight: 22 }}>{copy.body}</Text>

      <View style={{ padding: 16, borderRadius: 16, backgroundColor: palette.raised, gap: 8 }}>
        <Text style={{ color: palette.ink, fontWeight: "700" }}>Status</Text>
        <Text style={{ color: copy.tone, fontWeight: "800", textTransform: "capitalize" }}>
          {saved.status === "missing" ? "Not verified" : saved.status === "pending" ? "Under review" : saved.status}
        </Text>
        {saved.maskedNin ? (
          <Text style={{ color: palette.muted }}>NIN {saved.maskedNin}</Text>
        ) : (
          <Text style={{ color: palette.muted }}>No NIN on file yet</Text>
        )}
        {saved.failureReason ? (
          <Text style={{ color: "#C4482D", lineHeight: 20 }}>{saved.failureReason}</Text>
        ) : null}
      </View>

      {showForm ? (
        <>
          <View style={{ padding: 16, borderRadius: 16, backgroundColor: palette.raised, gap: 6 }}>
            <Text style={{ color: palette.ink, fontWeight: "700" }}>Where to find it</Text>
            <Text style={{ color: palette.muted, lineHeight: 20 }}>
              The NIN is 11 digits on your NIN slip, or retrieve it with *346#. Name on this account:{" "}
              {profile.firstName} {profile.lastName}.
            </Text>
          </View>
          <Field
            label="National Identification Number"
            value={nin}
            onChangeText={(text) => setNin(text.replace(/\D/g, "").slice(0, 11))}
            keyboardType="number-pad"
            placeholder="11 digits"
            error={error}
            hint="Only the last 4 digits stay on this phone."
          />
          <PhotoSlot
            label="Photo of your NIN slip"
            uri={slip}
            onChange={setSlip}
            minWidth={320}
            hint="Upload the slip or a clear photo of your NIN card. It must show your name and photo."
          />
          <Pressable
            onPress={() => setConsent((value) => !value)}
            style={{ flexDirection: "row", gap: 12, alignItems: "flex-start", minHeight: 44 }}
          >
            <View
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: palette.accent,
                backgroundColor: consent ? palette.accent : "transparent",
                marginTop: 2,
              }}
            />
            <Text style={{ color: palette.ink, flex: 1, lineHeight: 22 }}>
              I agree to Rapyd Ryd sending my NIN to its identity partner to verify this account.
            </Text>
          </Pressable>
        </>
      ) : null}
    </Screen>
  );
}

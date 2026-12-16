import { useState } from "react";

import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Screen } from "../components/ui/Screen";
import { Field } from "../components/ui/Field";
import { Button } from "../components/ui/Button";
import { usePalette } from "../theme/Theme";
import { api, ApiError, hasApi } from "../lib/api";
import { useCustomerStore } from "../store/useCustomerStore";
import { naira } from "../lib/format";
import { Text } from "../components/ui/Typography";

export default function Fund() {
  const palette = usePalette();
  const wallet = useCustomerStore((s) => s.wallet);
  const hydrateWallet = useCustomerStore((s) => s.hydrateWallet);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function fund() {
    const value = Number(amount.replace(/\D/g, ""));
    if (!value || value < 100) {
      setError("Enter at least ₦100.");
      return;
    }
    if (!hasApi()) {
      setNote("Wallet funding needs the API. Set EXPO_PUBLIC_API_URL.");
      return;
    }
    setLoading(true);
    setError("");
    setNote("");
    setDone(false);
    try {
      const init = await api<{ authorizationUrl: string; reference: string }>(
        "/wallet/fund/init",
        { method: "POST", body: JSON.stringify({ amount: value }) },
      );
      // Checkout runs in the system browser; nothing is credited until the API
      // verifies the reference with Paystack below.
      await WebBrowser.openBrowserAsync(init.authorizationUrl);
      setNote("Checking the payment…");
      const body = await api<{ balance: number }>(
        `/wallet/fund/${encodeURIComponent(init.reference)}`,
      );
      await hydrateWallet();
      setNote(`Wallet is now ${naira(body.balance)}.`);
      setDone(true);
    } catch (err) {
      setNote("");
      setError(
        err instanceof ApiError
          ? err.message
          : "The top-up did not complete. Nothing was added.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen
      footer={
        done ? (
          <Button label="Done" onPress={() => router.back()} />
        ) : (
          <>
            <Button label="Continue" onPress={() => void fund()} loading={loading} />
            <Button label="Back" kind="quiet" onPress={() => router.back()} />
          </>
        )
      }
    >
      <Text style={{ color: palette.ink, fontSize: 32, fontWeight: "700" }}>
        Add money
      </Text>
      <Text style={{ color: palette.muted, lineHeight: 22 }}>
        Wallet balance {naira(wallet)}. Enter an amount and pay with Paystack.
        The balance updates once the payment is verified on our server.
      </Text>
      <Field
        label="Amount"
        value={amount}
        onChangeText={setAmount}
        keyboardType="number-pad"
        error={error}
        hint={note}
      />
    </Screen>
  );
}

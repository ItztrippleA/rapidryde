import { useEffect, useState } from "react";
import { AppState, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Updates from "expo-updates";
import { Button } from "./ui/Button";
import { usePalette } from "../theme/Theme";

async function fetchReadyUpdate() {
  if (!Updates.isEnabled) return;
  try {
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable) return;
    await Updates.fetchUpdateAsync();
  } catch {
    /* No network, or this launch is a development build on Metro. */
  }
}

export function UpdateReady() {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const { isUpdatePending } = Updates.useUpdates();
  const [later, setLater] = useState(false);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    if (!Updates.isEnabled) return;
    void fetchReadyUpdate();
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      setLater(false);
      void fetchReadyUpdate();
    });
    return () => sub.remove();
  }, []);

  if (!Updates.isEnabled || !isUpdatePending || later) return null;

  return (
    <View
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        backgroundColor: "rgba(0,0,0,0.45)",
        justifyContent: "flex-end",
        padding: 16,
        paddingBottom: insets.bottom + 16,
        zIndex: 1000,
      }}
    >
      <View style={{ borderRadius: 24, padding: 20, gap: 12, backgroundColor: palette.paper }}>
        <Text style={{ color: palette.ink, fontSize: 28, fontWeight: "700" }}>Update ready</Text>
        <Text style={{ color: palette.muted, lineHeight: 22 }}>
          A new version has been downloaded. Restart Rapyd Ryd to use it.
        </Text>
        <Button
          label="Restart"
          loading={restarting}
          onPress={() => {
            setRestarting(true);
            void Updates.reloadAsync().catch(() => setRestarting(false));
          }}
        />
        <Button label="Later" kind="quiet" disabled={restarting} onPress={() => setLater(true)} />
      </View>
    </View>
  );
}

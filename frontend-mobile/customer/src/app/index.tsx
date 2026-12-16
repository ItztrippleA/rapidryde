import { useEffect } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { Logo } from "../components/ui/Logo";
import { useCustomerStore } from "../store/useCustomerStore";
import { hasApi } from "../lib/api";
import { ALLOW_INCOMPLETE_ACCOUNT, SKIP_NIN_VERIFICATION } from "../lib/flags";
import { isOpenCustomerTrip, pathForOpenTrip } from "../lib/openTrip";
import { syncCustomerProfileFromApi } from "../lib/syncProfile";

export default function Index() {
  const hydrated = useCustomerStore((s) => s.hydrated);
  const onboarded = useCustomerStore((s) => s.onboarded);
  const hasSession = useCustomerStore((s) => s.hasSession);
  const trip = useCustomerStore((s) => s.trip);

  useEffect(() => {
    if (!hydrated) return;
    let alive = true;

    // Incomplete accounts still open home while ALLOW_INCOMPLETE_ACCOUNT is on.
    if (!onboarded && !ALLOW_INCOMPLETE_ACCOUNT) {
      router.replace("/onboarding");
      return () => {
        alive = false;
      };
    }
    if (!hasSession) {
      router.replace("/welcome");
      return () => {
        alive = false;
      };
    }

    void (async () => {
      if (hasApi()) await syncCustomerProfileFromApi();
      if (!alive) return;
      const state = useCustomerStore.getState();
      const live = state.trip;
      if (isOpenCustomerTrip(live)) {
        router.replace(pathForOpenTrip(live));
        return;
      }
      if (
        !SKIP_NIN_VERIFICATION &&
        state.identity.status !== "approved" &&
        state.identity.status !== "pending"
      ) {
        router.replace("/identity");
        return;
      }
      router.replace("/(app)/home");
    })();

    return () => {
      alive = false;
    };
  }, [hasSession, hydrated, onboarded, trip?.id, trip?.stage]);

  return (
    <View style={{ flex: 1, backgroundColor: "#070707", alignItems: "center", justifyContent: "center" }}>
      <Logo width={210} tone="onDark" />
    </View>
  );
}

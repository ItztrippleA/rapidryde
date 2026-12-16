import "react-native-gesture-handler";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ThemeProvider, usePalette } from "../theme/Theme";
import { useCustomerStore } from "../store/useCustomerStore";
import { quietAnimatedWarn } from "../lib/ignoreRnNoise";
import { readToken } from "../lib/session";
import { hydratePricingFromApi } from "../lib/fare";
import { startCustomerShell } from "../services/device";
import { useTripStatusPoll } from "../hooks/useTripStatusPoll";
import { useOpenTripLock } from "../hooks/useOpenTripLock";
import { useBricolageFonts } from "../theme/fonts";
import { UpdateReady } from "../components/UpdateReady";
import { ProfileCompleteSheet } from "../components/auth/ProfileCompleteSheet";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
quietAnimatedWarn();

const queryClient = new QueryClient();

export default function RootLayout() {
  const [secureReady, setSecureReady] = useState(false);
  const fontsReady = useBricolageFonts();
  const hydrated = useCustomerStore((s) => s.hydrated);
  const hasSession = useCustomerStore((s) => s.hasSession);

  useEffect(() => {
    quietAnimatedWarn();
    // Expo/LogBox sometimes rebinds console.warn after boot — re-wrap a few times.
    const quietTimers = [400, 1200, 3000].map((ms) => setTimeout(quietAnimatedWarn, ms));
    void useCustomerStore.persist.rehydrate().finally(() => useCustomerStore.getState().setHydrated(true));
    void readToken().then((token) => {
      useCustomerStore.getState().setHasSession(Boolean(token));
      setSecureReady(true);
    });
    void startCustomerShell();
    void hydratePricingFromApi();
    return () => quietTimers.forEach(clearTimeout);
  }, []);

  // Seed after rehydration — seeding while the persisted store is still loading
  // lets the stored booking overwrite the GPS pickup.
  const seededFromGps = useRef(false);
  useEffect(() => {
    if (!hydrated || !hasSession || seededFromGps.current) return;
    seededFromGps.current = true;
    void import("../lib/seedPickup").then(({ seedPickupFromGps }) => seedPickupFromGps());
  }, [hasSession, hydrated]);

  useEffect(() => {
    if (hydrated && secureReady && fontsReady) void SplashScreen.hideAsync().catch(() => undefined);
  }, [hydrated, secureReady, fontsReady]);

  // Poll ride status over HTTP whenever signed in — covers socket drops + background resume.
  useTripStatusPoll(hydrated && secureReady && hasSession);

  // Hold the splash until text can render in the brand face — no system-font flash.
  if (!hydrated || !secureReady || !fontsReady) {
    return <View style={{ flex: 1, backgroundColor: "#070707" }} />;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <Routed />
            <ProfileCompleteSheet />
            <UpdateReady />
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Routed() {
  const palette = usePalette();
  const hasSession = useCustomerStore((s) => s.hasSession);
  // Live trip owns the app until completed or cancelled.
  useOpenTripLock(hasSession);
  return (
    <>
      <StatusBar style={palette.mode === "dark" ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: palette.bg }, animation: "slide_from_right" }}>
        <Stack.Screen name="book" options={{ animation: "slide_from_bottom" }} />
        <Stack.Screen name="matching" options={{ animation: "fade" }} />
      </Stack>
    </>
  );
}

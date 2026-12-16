import { useEffect } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Tabs, router } from "expo-router";
import { usePalette } from "../../theme/Theme";
import { useCustomerStore } from "../../store/useCustomerStore";
import { clearAccount, ensureSession, readToken } from "../../lib/session";
import { clearAuthDraft } from "../../lib/authDraft";
import { useLiveLocation } from "../../hooks/useLiveLocation";

/** Expo Router 58+: prefer `anchor` over deprecated `initialRouteName`. */
export const unstable_settings = {
  anchor: "home",
};

/**
 * JS Tabs (not NativeTabs). Expo Router 58 NativeTabs can resolve the first
 * tab href back to `/` and render a blank screen after sign-in / sign-up —
 * especially on Android.
 */
export default function AppTabs() {
  const palette = usePalette();
  const signOut = useCustomerStore((s) => s.signOut);
  useLiveLocation(true);

  useEffect(() => {
    let alive = true;
    void ensureSession()
      .then(async (ok) => {
        if (!alive || ok) return;
        const token = await readToken();
        if (!alive || token) return;
        clearAuthDraft();
        await clearAccount();
        signOut();
        router.replace("/welcome");
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [signOut]);

  return (
    <Tabs
      backBehavior="initialRoute"
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.accent,
        tabBarInactiveTintColor: palette.muted,
        tabBarStyle: {
          backgroundColor: palette.paper,
          borderTopColor: palette.line,
          borderTopWidth: 1,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: "600" },
        sceneStyle: { backgroundColor: palette.bg },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          title: "Home",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="map" size={size} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="trips"
        options={{
          title: "Trips",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="time-outline" size={size} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="wallet"
        options={{
          title: "Wallet",
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="wallet-outline" size={size} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="support"
        options={{
          title: "Support",
          tabBarIcon: ({ color, size }) => (
            <Ionicons
              name="chatbubbles-outline"
              size={size}
              color={String(color)}
            />
          ),
        }}
      />
    </Tabs>
  );
}

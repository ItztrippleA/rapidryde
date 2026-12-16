import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const TOKEN = "rapyd.customer.token";
const REFRESH = "rapyd.customer.refresh";
const PIN = "rapyd.customer.pin";

/** Access + refresh both last a week on the server; keep them on disk until then. */
const WEEK_MS = 7 * 86_400_000;

function webStore() {
  if (typeof localStorage === "undefined") return null;
  return localStorage;
}

async function setItem(key: string, value: string) {
  if (Platform.OS === "web") {
    webStore()?.setItem(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function getItem(key: string) {
  if (Platform.OS === "web") return webStore()?.getItem(key) ?? null;
  return SecureStore.getItemAsync(key);
}

async function deleteItem(key: string) {
  if (Platform.OS === "web") {
    webStore()?.removeItem(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

/** True while the JWT `exp` claim is still in the future (opaque local tokens stay valid). */
export function accessTokenFresh(token: string | null | undefined, skewMs = 60_000) {
  if (!token) return false;
  // Preview / non-JWT tokens have no exp claim — keep the local session.
  if (!token.includes(".")) return true;
  try {
    const payload = JSON.parse(
      globalThis.atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")),
    ) as { exp?: number };
    if (typeof payload.exp !== "number") return true;
    return payload.exp * 1000 > Date.now() + skewMs;
  } catch {
    return true;
  }
}

export async function readToken() {
  return getItem(TOKEN);
}

export async function readRefresh() {
  return getItem(REFRESH);
}

export async function saveSession(token: string, refresh: string) {
  await setItem(TOKEN, token);
  await setItem(REFRESH, refresh);
}

export async function clearSession() {
  await deleteItem(TOKEN);
  await deleteItem(REFRESH);
}

export async function clearAccount() {
  await clearSession();
  await deleteItem(PIN);
  try {
    const { signOutGoogle } = await import("./googleAuth");
    await signOutGoogle();
  } catch {
    // Ignore — Google module may be unavailable on web / Expo Go.
  }
}

export async function saveTripPin(pin: string) {
  await setItem(PIN, pin);
}

export async function readTripPin() {
  return getItem(PIN);
}

export async function clearTripPin() {
  await deleteItem(PIN);
}

/**
 * Rotate tokens when possible. If refresh fails but the access JWT is still
 * valid, keep the local session — do not treat that as logged out.
 */
export async function refreshSession() {
  const access = await getItem(TOKEN);
  const refresh = await getItem(REFRESH);
  if (!refresh) return accessTokenFresh(access);

  const base = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, "");
  if (!base) {
    await saveSession(access || `local.${Date.now().toString(36)}`, refresh);
    return true;
  }

  try {
    const response = await fetch(`${base}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh }),
    });
    if (!response.ok) {
      return accessTokenFresh(access);
    }
    const body = (await response.json()) as { token?: string; refresh?: string };
    if (!body.token || !body.refresh) {
      return accessTokenFresh(access);
    }
    await saveSession(body.token, body.refresh);
    return true;
  } catch {
    return accessTokenFresh(access);
  }
}

/** Quiet boot check — refresh only when the access token is near expiry. */
export async function ensureSession() {
  const access = await readToken();
  if (!access) return false;
  if (accessTokenFresh(access, 6 * 60 * 60_000)) {
    // Still more than ~6h left in the week-long token — keep local storage as-is.
    return true;
  }
  return refreshSession();
}

export { WEEK_MS };

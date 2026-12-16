import { Platform } from "react-native";
import {
  GoogleOneTapSignIn,
  isCancelledResponse,
  isErrorWithCode,
  isNoSavedCredentialFoundResponse,
  isSuccessResponse,
  statusCodes,
} from "react-native-nitro-google-signin";
import { api, ApiError, hasApi } from "./api";
import { saveSession } from "./session";
import { useCustomerStore } from "../store/useCustomerStore";
import { syncCustomerProfileFromApi } from "./syncProfile";

export type GoogleAuthResult = {
  needsProfile: boolean;
};

let configured = false;

export function googleClientIds() {
  return {
    webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() || undefined,
    iosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim() || undefined,
    androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID?.trim() || undefined,
  };
}

export function googleSignInConfigured() {
  const ids = googleClientIds();
  // Nitro requires an explicit Web client ID (used as ID-token audience).
  if (!ids.webClientId) return false;
  if (Platform.OS === "ios") return Boolean(ids.iosClientId);
  return Platform.OS === "android";
}

function ensureGoogleConfigured() {
  if (configured) return;
  const ids = googleClientIds();
  if (!ids.webClientId) {
    throw new Error("Missing EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID.");
  }
  GoogleOneTapSignIn.configure({
    webClientId: ids.webClientId,
    iosClientId: ids.iosClientId || null,
    scopes: ["email", "profile"],
  });
  configured = true;
}

/**
 * Native Google One Tap / Sign in with Google → ID token.
 * Backend verifies the token at POST /auth/google.
 */
export async function promptGoogleIdToken(): Promise<string | null> {
  ensureGoogleConfigured();

  if (Platform.OS === "android") {
    await GoogleOneTapSignIn.checkPlayServices(true);
  }

  let response = await GoogleOneTapSignIn.signIn();
  if (isNoSavedCredentialFoundResponse(response)) {
    response = await GoogleOneTapSignIn.createAccount();
  }
  if (isCancelledResponse(response)) return null;
  if (!isSuccessResponse(response)) {
    throw new Error("Google sign-in failed.");
  }

  const idToken = response.data.idToken;
  if (!idToken) throw new Error("Google did not return an ID token.");
  return idToken;
}

export function googleErrorMessage(err: unknown): string {
  if (isErrorWithCode(err)) {
    if (err.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
      return "Google Play Services is missing or outdated.";
    }
    if (err.code === statusCodes.SIGN_IN_CANCELLED) {
      return "";
    }
    return err.message || "Google sign-in failed.";
  }
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Google sign-in failed.";
}

/** Clear the native Google session (One Tap / Sign in with Google). */
export async function signOutGoogle() {
  if (!googleSignInConfigured()) return;
  try {
    ensureGoogleConfigured();
    await GoogleOneTapSignIn.signOut();
  } catch {
    // Local logout should still succeed if Google sign-out fails.
  }
}

/**
 * Exchange a Google ID token for a Rapyd customer session.
 */
export async function completeGoogleSignIn(idToken: string): Promise<GoogleAuthResult> {
  if (!hasApi()) throw new ApiError(0, "API is not configured.");
  const body = await api<{
    token: string;
    refresh: string;
    needsProfile?: boolean;
    user?: {
      phone?: string | null;
      publicCode?: string | null;
      firstName?: string | null;
      lastName?: string | null;
      email?: string | null;
      photoUrl?: string | null;
      needsProfile?: boolean;
      googleLinked?: boolean;
    };
  }>("/auth/google", {
    method: "POST",
    body: JSON.stringify({ idToken, role: "customer" }),
  });

  await saveSession(body.token, body.refresh);
  const user = body.user;
  useCustomerStore.getState().completeAuth(
    user?.phone || "google",
    {
      firstName: user?.firstName || "",
      lastName: user?.lastName || "",
      email: user?.email || "",
      photo: user?.photoUrl || "",
    },
    { publicCode: user?.publicCode ?? undefined },
  );
  await syncCustomerProfileFromApi();

  const needsProfile =
    body.needsProfile === true ||
    user?.needsProfile === true ||
    customerNeedsProfile();

  useCustomerStore.getState().setNeedsProfile(needsProfile);
  return { needsProfile };
}

export function customerNeedsProfile() {
  const state = useCustomerStore.getState();
  const phone = state.phone || "";
  const nigerian = /^\+234[789]\d{9}$/.test(phone);
  const first = (state.profile.firstName || "").trim();
  const last = (state.profile.lastName || "").trim();
  return !nigerian || first.length < 1 || last.length < 1;
}

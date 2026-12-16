import { Alert } from "react-native";
import { ApiError } from "./api";

/** Human copy for login / register / OTP failures. Never show raw codes like SESSION. */
export function authErrorMessage(err: unknown, fallback = "Something went wrong. Try again.") {
  if (!(err instanceof ApiError)) {
    return err instanceof Error && err.message ? err.message : fallback;
  }
  const raw = (err.message || "").trim();
  const lower = raw.toLowerCase();

  if (raw === "SESSION" || lower.includes("refresh expired") || lower.includes("jwt")) {
    return "Your session expired. Sign in again.";
  }
  if (
    lower.includes("bad credentials") ||
    lower.includes("invalid credentials") ||
    lower.includes("wrong password") ||
    lower.includes("incorrect password")
  ) {
    return "Wrong mobile number or password.";
  }
  if (lower.includes("invalid role") || lower.includes("not a customer") || lower.includes("not a driver")) {
    return "This account is not set up for this app.";
  }
  if (lower.includes("invalid code") || lower.includes("otp")) {
    return "That code is wrong. Check the message and try again.";
  }
  if (lower.includes("phone already") || lower.includes("already registered")) {
    return "That number already has an account. Sign in instead.";
  }
  if (lower.includes("account not found") || lower.includes("unknown user")) {
    return "No account found for that number.";
  }
  if (raw === "NO_API" || lower.includes("could not reach")) {
    return "Cannot reach the server. Check your connection.";
  }
  if (raw && raw !== "SESSION" && !/^[A-Z_]+$/.test(raw)) {
    return raw;
  }
  return fallback;
}

export function showAuthError(err: unknown, title = "Sign in failed") {
  const message = authErrorMessage(err);
  Alert.alert(title, message, [{ text: "OK" }]);
  return message;
}

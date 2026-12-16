import { api, hasApi } from "./api";
import { SKIP_NIN_VERIFICATION } from "./flags";
import { useCustomerStore, type IdentityStatus } from "../store/useCustomerStore";

/**
 * Pull `/users/me` and overwrite local profile / identity so every login
 * sees fresh server state (not a stale AsyncStorage snapshot).
 */
export async function syncCustomerProfileFromApi(): Promise<IdentityStatus | null> {
  if (!hasApi()) return null;
  try {
    const body = await api<{
      user?: {
        phone?: string | null;
        publicCode?: string | null;
        firstName?: string | null;
        lastName?: string | null;
        email?: string | null;
        identity?: {
          maskedNin?: string | null;
          status?: string | null;
          failureReason?: string | null;
          matchConfidence?: number | null;
          consented?: boolean;
        } | null;
      };
      ridePrefs?: { alongEnabled?: boolean } | null;
    }>("/users/me");
    const me = body?.user;
    if (!me) return null;
    if (body.ridePrefs && typeof body.ridePrefs.alongEnabled === "boolean") {
      useCustomerStore.setState({ alongEnabled: body.ridePrefs.alongEnabled });
    }
    const remote = me.identity;
    const current = useCustomerStore.getState().identity;
    // Keep a local skip only while the NIN gate is intentionally disabled.
    if (SKIP_NIN_VERIFICATION && current.status === "approved") {
      return current.status;
    }
    const status: IdentityStatus =
      remote?.status === "approved" || remote?.status === "rejected" || remote?.status === "pending"
        ? remote.status
        : remote?.maskedNin
          ? "pending"
          : "missing";
    useCustomerStore.getState().saveIdentity({
      maskedNin: remote?.maskedNin || current.maskedNin || "",
      selfieUri: current.selfieUri || "",
      slipUri: current.slipUri || "",
      status,
      failureReason: remote?.failureReason || "",
      consented: Boolean(remote?.consented),
      matchConfidence:
        typeof remote?.matchConfidence === "number" ? remote.matchConfidence : undefined,
    });
    if (me.publicCode) {
      useCustomerStore.setState({ publicCode: me.publicCode });
    }
    if (me.phone || me.firstName || me.lastName || me.email) {
      const profile = useCustomerStore.getState().profile;
      useCustomerStore.getState().saveProfile({
        ...profile,
        firstName: me.firstName || profile.firstName,
        lastName: me.lastName || profile.lastName,
        email: me.email || profile.email,
      });
      if (me.phone) useCustomerStore.setState({ phone: me.phone });
    }
    return status;
  } catch {
    return null;
  }
}

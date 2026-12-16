import { useEffect, useState } from "react";
import { Modal, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Text } from "../ui/Typography";
import { NigeriaFlag } from "../ui/NigeriaFlag";
import { usePalette } from "../../theme/Theme";
import { formatNational, normalizeNigerian } from "../../lib/phone";
import { api, ApiError, hasApi } from "../../lib/api";
import { customerNeedsProfile } from "../../lib/googleAuth";
import { useCustomerStore } from "../../store/useCustomerStore";

/**
 * Persistent once-in sheet after Google sign-in (or any incomplete profile).
 * Cannot be dismissed until phone + names are saved.
 */
export function ProfileCompleteSheet() {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const open = useCustomerStore((s) => s.needsProfile && s.hasSession);
  const profile = useCustomerStore((s) => s.profile);
  const phone = useCustomerStore((s) => s.phone);
  const setNeedsProfile = useCustomerStore((s) => s.setNeedsProfile);
  const saveProfile = useCustomerStore((s) => s.saveProfile);

  const [firstName, setFirstName] = useState(profile.firstName);
  const [lastName, setLastName] = useState(profile.lastName);
  const [mobile, setMobile] = useState(
    /^\+234/.test(phone) ? formatNational(phone) : "",
  );
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFirstName(profile.firstName || "");
    setLastName(profile.lastName || "");
    setMobile(/^\+234/.test(phone) ? formatNational(phone) : "");
    setError("");
  }, [open, profile.firstName, profile.lastName, phone]);

  async function save() {
    const first = firstName.trim();
    const last = lastName.trim();
    const normalised = normalizeNigerian(mobile);
    if (first.length < 1) {
      setError("Enter your first name.");
      return;
    }
    if (last.length < 1) {
      setError("Enter your last name.");
      return;
    }
    if (!normalised) {
      setError("Enter a Nigerian mobile number.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      if (hasApi()) {
        const user = await api<{
          phone?: string | null;
          firstName?: string | null;
          lastName?: string | null;
          email?: string | null;
          needsProfile?: boolean;
        }>("/users/me", {
          method: "PUT",
          body: JSON.stringify({
            firstName: first,
            lastName: last,
            phone: normalised,
          }),
        });
        saveProfile({
          firstName: user.firstName || first,
          lastName: user.lastName || last,
          email: user.email || profile.email,
        });
        useCustomerStore.setState({ phone: user.phone || normalised });
        setNeedsProfile(Boolean(user.needsProfile) || customerNeedsProfile());
      } else {
        saveProfile({ firstName: first, lastName: last });
        useCustomerStore.setState({ phone: normalised });
        setNeedsProfile(false);
      }
      if (!customerNeedsProfile()) setNeedsProfile(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your details.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal visible={open} transparent animationType="fade">
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.55)",
          justifyContent: "flex-end",
          padding: 16,
          paddingBottom: insets.bottom + 16,
        }}
      >
        <View
          style={{
            backgroundColor: palette.paper,
            borderRadius: 24,
            padding: 20,
            gap: 12,
          }}
        >
          <Text style={{ color: palette.ink, fontSize: 24, fontWeight: "800" }}>
            Finish your profile
          </Text>
          <Text style={{ color: palette.muted, lineHeight: 22 }}>
            Add your name and Nigerian mobile so we can book rides and reach you.
            This only appears once until it is complete.
          </Text>
          <Field
            label="First name"
            value={firstName}
            onChangeText={setFirstName}
            autoCapitalize="words"
          />
          <Field
            label="Last name"
            value={lastName}
            onChangeText={setLastName}
            autoCapitalize="words"
          />
          <Field
            label="Mobile number"
            value={mobile}
            onChangeText={(text) => setMobile(formatNational(text))}
            keyboardType="phone-pad"
            autoCapitalize="none"
            prefix={
              <>
                <NigeriaFlag width={24} />
                <Text style={{ color: palette.ink, fontSize: 16, fontWeight: "700" }}>+234</Text>
              </>
            }
          />
          {error ? <Text style={{ color: "#C4482D", lineHeight: 20 }}>{error}</Text> : null}
          <Button label="Save and continue" loading={loading} onPress={() => void save()} />
        </View>
      </View>
    </Modal>
  );
}

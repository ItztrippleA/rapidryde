import { useState } from "react";
import { ActivityIndicator, Image, Pressable, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { File } from "expo-file-system";
import { usePalette } from "../../theme/Theme";
import { Text } from "../ui/Typography";
import { uploadImageUri } from "../../lib/cloudinary";
import { ApiError } from "../../lib/api";

export function PhotoSlot({
  label,
  uri,
  onChange,
  cameraOnly,
  encodeBase64 = false,
  minWidth = 500,
  hint,
  folder = "customers",
}: {
  label: string;
  uri: string;
  onChange: (uri: string) => void;
  cameraOnly?: boolean;
  /** Keep the photo as a data URL instead of uploading it (used for selfies). */
  encodeBase64?: boolean;
  minWidth?: number;
  hint?: string;
  folder?: "drivers" | "customers" | "admin" | "misc";
}) {
  const palette = usePalette();
  const [note, setNote] = useState("");
  const [uploading, setUploading] = useState(false);

  async function pick(camera: boolean) {
    const permission = camera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setNote(camera ? "Camera permission is off." : "Photo library permission is off.");
      return;
    }
    const result = camera
      ? await ImagePicker.launchCameraAsync({
          quality: 0.7,
          allowsEditing: true,
          cameraType: cameraOnly ? ImagePicker.CameraType.front : ImagePicker.CameraType.back,
        })
      : await ImagePicker.launchImageLibraryAsync({ quality: 0.7, allowsEditing: true, mediaTypes: ["images"] });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const width = asset.width ?? 0;
    if (width > 0 && width < minWidth) {
      setNote(
        cameraOnly
          ? "That selfie is too small. Retake facing the camera in even light."
          : "That photo is too small. Retake it in even light, with the whole document in frame.",
      );
      return;
    }
    setNote("");
    setUploading(true);
    try {
      const remote = encodeBase64
        ? `data:image/jpeg;base64,${(await new File(asset.uri).base64()).replace(/\s/g, "")}`
        : await uploadImageUri(asset.uri, folder);
      onChange(remote);
    } catch (error) {
      setNote(error instanceof ApiError ? error.message : "Could not upload that photo. Try again.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: palette.muted, fontSize: 13, fontWeight: "600" }}>{label}</Text>
      {uri ? (
        <Image source={{ uri }} style={{ width: "100%", height: 160, borderRadius: 14, backgroundColor: palette.raised }} />
      ) : (
        <View
          style={{
            height: 120,
            borderRadius: 14,
            borderWidth: 1,
            borderStyle: "dashed",
            borderColor: palette.line,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: palette.raised,
          }}
        >
          {uploading ? (
            <ActivityIndicator color={palette.accent} />
          ) : (
            <Text style={{ color: palette.muted }}>No photo yet</Text>
          )}
        </View>
      )}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Pressable
          disabled={uploading}
          onPress={() => void pick(true)}
          style={pill(palette.paper, palette.line, uploading)}
        >
          <Text style={{ color: palette.ink, fontWeight: "700" }}>
            {uploading ? "Uploading…" : uri ? "Retake" : cameraOnly ? "Take selfie" : "Camera"}
          </Text>
        </Pressable>
        {cameraOnly ? null : (
          <Pressable
            disabled={uploading}
            onPress={() => void pick(false)}
            style={pill(palette.paper, palette.line, uploading)}
          >
            <Text style={{ color: palette.ink, fontWeight: "700" }}>{uploading ? "Uploading…" : "Upload"}</Text>
          </Pressable>
        )}
      </View>
      {hint ? <Text style={{ color: palette.muted, fontSize: 13, lineHeight: 18 }}>{hint}</Text> : null}
      {note ? <Text style={{ color: "#C4482D", fontSize: 13 }}>{note}</Text> : null}
    </View>
  );
}

function pill(backgroundColor: string, borderColor: string, disabled?: boolean) {
  return {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor,
    borderWidth: 1,
    borderColor,
    opacity: disabled ? 0.55 : 1,
  };
}

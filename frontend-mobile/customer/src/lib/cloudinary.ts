import { File } from "expo-file-system";
import { api, ApiError, hasApi } from "./api";

type SignResponse = {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  signature: string;
  publicId?: string;
};

type UploadResult = { url: string; publicId: string };

/**
 * Upload a local image URI to Cloudinary (signed via the Rapyd API).
 * Falls back to the local URI when the API / Cloudinary is unavailable (offline preview).
 */
export async function uploadImageUri(
  uri: string,
  folder: "drivers" | "customers" | "admin" | "misc" = "customers",
): Promise<string> {
  if (!uri || uri.startsWith("https://") || uri.startsWith("http://")) return uri;
  if (!hasApi()) return uri;

  try {
    const signed = await api<SignResponse>("/uploads/sign", {
      method: "POST",
      body: JSON.stringify({ folder }),
    });

    const form = new FormData();
    form.append("file", {
      uri,
      name: "photo.jpg",
      type: "image/jpeg",
    } as unknown as Blob);
    form.append("api_key", signed.apiKey);
    form.append("timestamp", String(signed.timestamp));
    form.append("signature", signed.signature);
    form.append("folder", signed.folder);
    if (signed.publicId) form.append("public_id", signed.publicId);

    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${signed.cloudName}/image/upload`,
      { method: "POST", body: form },
    );
    if (!response.ok) {
      const text = await response.text();
      throw new Error(text || `Cloudinary ${response.status}`);
    }
    const body = (await response.json()) as { secure_url?: string; url?: string };
    const url = body.secure_url || body.url;
    if (!url) throw new Error("Cloudinary did not return a URL.");
    return url;
  } catch (error) {
    try {
      const raw = await new File(uri).base64();
      const uploaded = await api<UploadResult>("/uploads/image", {
        method: "POST",
        body: JSON.stringify({
          data: `data:image/jpeg;base64,${raw.replace(/\s/g, "")}`,
          folder,
        }),
      });
      return uploaded.url;
    } catch (inner) {
      const message =
        inner instanceof ApiError
          ? inner.message
          : error instanceof Error
            ? error.message
            : "Upload failed.";
      throw new ApiError(0, message);
    }
  }
}

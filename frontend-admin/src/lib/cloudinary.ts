import { adminLogin, api, hasApi } from "./api";

type SignResponse = {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  signature: string;
  publicId?: string;
};

type UploadResult = { url: string; publicId: string };

/** Upload a File / Blob to Cloudinary via signed direct upload (API fallback). */
export async function uploadImageFile(
  file: File,
  folder: "drivers" | "customers" | "admin" | "misc" = "admin",
): Promise<string> {
  if (!hasApi()) {
    throw new Error("Set NEXT_PUBLIC_API_URL to upload images.");
  }
  const { token } = await adminLogin();

  try {
    const signed = await api<SignResponse>("/uploads/sign", {
      method: "POST",
      token,
      body: JSON.stringify({ folder }),
    });

    const form = new FormData();
    form.append("file", file);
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
  } catch {
    const data = await fileToDataUrl(file);
    const uploaded = await api<UploadResult>("/uploads/image", {
      method: "POST",
      token,
      body: JSON.stringify({ data, folder }),
    });
    return uploaded.url;
  }
}

function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.readAsDataURL(file);
  });
}

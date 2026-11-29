import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';
import { createHash } from 'crypto';

export type UploadFolder = 'drivers' | 'customers' | 'admin' | 'misc';

@Injectable()
export class CloudinaryService {
  private ready = false;

  constructor(private readonly config: ConfigService) {
    this.configure();
  }

  configured() {
    return this.ready;
  }

  cloudName() {
    return (
      this.config.get<string>('CLOUDINARY_CLOUD_NAME')?.trim() ||
      this.parseUrl()?.cloud_name ||
      ''
    );
  }

  apiKey() {
    return (
      this.config.get<string>('CLOUDINARY_API_KEY')?.trim() ||
      this.parseUrl()?.api_key ||
      ''
    );
  }

  /** Signed params so clients can upload straight to Cloudinary. */
  signUpload(input?: { folder?: string; publicId?: string }) {
    this.requireConfigured();
    const folder = this.normalizeFolder(input?.folder);
    const timestamp = Math.floor(Date.now() / 1000);
    const params: Record<string, string | number> = {
      folder,
      timestamp,
    };
    if (input?.publicId?.trim()) params.public_id = input.publicId.trim();

    const toSign = Object.keys(params)
      .sort()
      .map((key) => `${key}=${params[key]}`)
      .join('&');
    const signature = createHash('sha1')
      .update(toSign + this.apiSecret())
      .digest('hex');

    return {
      cloudName: this.cloudName(),
      apiKey: this.apiKey(),
      timestamp,
      folder,
      signature,
      ...(input?.publicId?.trim()
        ? { publicId: input.publicId.trim() }
        : {}),
    };
  }

  /** Server-side upload from a data URL or raw base64. */
  async uploadBase64(
    data: string,
    opts?: { folder?: string; publicId?: string },
  ): Promise<{ url: string; publicId: string; bytes: number }> {
    this.requireConfigured();
    const folder = this.normalizeFolder(opts?.folder);
    const payload = data.startsWith('data:')
      ? data
      : `data:image/jpeg;base64,${data.replace(/\s/g, '')}`;
    if (payload.length < 80) {
      throw new BadRequestException('Image data is missing or too small.');
    }

    let result: UploadApiResponse;
    try {
      result = await cloudinary.uploader.upload(payload, {
        folder,
        resource_type: 'image',
        overwrite: Boolean(opts?.publicId),
        ...(opts?.publicId?.trim()
          ? { public_id: opts.publicId.trim() }
          : {}),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Cloudinary upload failed.';
      throw new BadRequestException(message);
    }

    return {
      url: result.secure_url || result.url,
      publicId: result.public_id,
      bytes: result.bytes || 0,
    };
  }

  private configure() {
    const parsed = this.parseUrl();
    const cloud_name =
      this.config.get<string>('CLOUDINARY_CLOUD_NAME')?.trim() ||
      parsed?.cloud_name ||
      '';
    const api_key =
      this.config.get<string>('CLOUDINARY_API_KEY')?.trim() ||
      parsed?.api_key ||
      '';
    const api_secret =
      this.config.get<string>('CLOUDINARY_API_SECRET')?.trim() ||
      parsed?.api_secret ||
      '';
    if (cloud_name && api_key && api_secret) {
      cloudinary.config({ cloud_name, api_key, api_secret, secure: true });
      this.ready = true;
    }
  }

  private apiSecret() {
    return (
      this.config.get<string>('CLOUDINARY_API_SECRET')?.trim() ||
      this.parseUrl()?.api_secret ||
      ''
    );
  }

  private parseUrl() {
    const raw = this.config.get<string>('CLOUDINARY_URL')?.trim();
    if (!raw) return null;
    try {
      const match =
        /^cloudinary:\/\/([^:]+):([^@]+)@([^/?]+)/i.exec(raw) || null;
      if (!match) return null;
      return {
        api_key: match[1],
        api_secret: match[2],
        cloud_name: match[3],
      };
    } catch {
      return null;
    }
  }

  private normalizeFolder(folder?: string) {
    const raw = String(folder || 'misc')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9/_-]/g, '');
    const allowed: UploadFolder[] = ['drivers', 'customers', 'admin', 'misc'];
    const root = (allowed.includes(raw as UploadFolder)
      ? raw
      : raw.split('/')[0]) as string;
    const safe = allowed.includes(root as UploadFolder) ? root : 'misc';
    return `rapyd-ryd/${safe}`;
  }

  private requireConfigured() {
    if (!this.ready) {
      throw new ServiceUnavailableException(
        'Cloudinary is not configured. Set CLOUDINARY_URL on the API.',
      );
    }
  }
}

import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PgStore } from '../storage/pg-store';

export type DojahSelfieMatch = {
  match: boolean;
  confidence: number;
};

export type DojahNinVerifyResult = {
  maskedNin: string;
  firstName: string;
  lastName: string;
  middleName: string;
  gender: string;
  birthdate: string;
  selfie: DojahSelfieMatch;
  raw: Record<string, unknown>;
};

export type DojahFaceHit = {
  subjectId: string;
  faceId: string;
  confidence: number;
};

/** Result of Dojah document analysis for an uploaded NIN slip. */
export type DojahDocumentResult = {
  /** true = VALID, false = INVALID, null = Dojah could not tell. */
  valid: boolean | null;
  reason: string;
  documentType: string;
  /** Extracted fields keyed by Dojah field_key (only readable ones). */
  extracted: Record<string, string>;
  checkedAt: number;
};

/**
 * Dojah REST client (server-only).
 * Auth: Authorization = secret key (raw, no Bearer) + AppId header.
 * Docs: https://docs.dojah.io/api-reference/individual-verification/nigeria/bvn-nin-selfie
 */
@Injectable()
export class DojahService {
  private readonly log = new Logger(DojahService.name);
  private static readonly COLLECTION_KV = 'dojah_face_collection_id';

  constructor(
    private readonly config: ConfigService,
    private readonly store: PgStore,
  ) {}

  configured() {
    return Boolean(this.appId() && this.secretKey());
  }

  baseUrl() {
    // A prod_ key only works on the live host; sandbox returns 401 for it.
    if (this.secretKey().toLowerCase().startsWith('prod_')) {
      return 'https://api.dojah.io';
    }
    const raw =
      this.config.get<string>('DOJAH_BASE_URL')?.trim() ||
      'https://sandbox.dojah.io';
    return raw.replace(/\/$/, '');
  }

  /** Dojah wallet balance in NGN. GET /api/v1/balance */
  async walletBalance(): Promise<number> {
    this.requireConfigured();
    const json = await this.request<Record<string, unknown>>(
      'GET',
      '/api/v1/balance',
    );
    const entity = (json.entity || json) as Record<string, unknown>;
    const balance = Number(entity.wallet_balance);
    if (!Number.isFinite(balance)) {
      throw new BadGatewayException('Dojah did not return a wallet balance.');
    }
    return balance;
  }

  /**
   * Basic NIN lookup (no selfie). Returns the holder details from Dojah.
   * GET /api/v1/kyc/nin?nin=
   */
  async lookupNin(ninRaw: string): Promise<DojahNinVerifyResult> {
    this.requireConfigured();
    const nin = ninRaw.replace(/\D/g, '');
    if (!/^\d{11}$/.test(nin)) {
      throw new BadRequestException('NIN must be 11 digits.');
    }

    const json = await this.request<Record<string, unknown>>(
      'GET',
      `/api/v1/kyc/nin?nin=${encodeURIComponent(nin)}`,
    );
    const entity = (json.entity || json) as Record<string, unknown>;
    return {
      maskedNin: String(entity.nin || `*******${nin.slice(-4)}`),
      firstName: String(entity.firstname || entity.first_name || ''),
      lastName: String(entity.surname || entity.last_name || ''),
      middleName: String(entity.middlename || entity.middle_name || ''),
      gender: String(entity.gender || ''),
      birthdate: String(entity.birthdate || entity.date_of_birth || ''),
      // No selfie was sent, so there is no face match score.
      selfie: { match: false, confidence: 0 },
      raw: entity,
    };
  }

  /**
   * NIN + face match against NIMC photo in one call.
   * POST /api/v1/kyc/nin/verify
   */
  async verifyNinWithSelfie(input: {
    nin: string;
    selfieImage: string;
    firstName?: string;
    lastName?: string;
    threshold?: number;
  }): Promise<DojahNinVerifyResult> {
    this.requireConfigured();

    const nin = input.nin.replace(/\D/g, '');
    if (!/^\d{11}$/.test(nin)) {
      throw new BadRequestException('NIN must be 11 digits.');
    }

    const selfie = stripDataUrl(input.selfieImage);
    if (!selfie || selfie.length < 80) {
      throw new BadRequestException('Selfie image is missing or too small.');
    }

    const rawThreshold =
      typeof input.threshold === 'number'
        ? input.threshold
        : Number(this.config.get<string>('DOJAH_FACE_THRESHOLD') || 90);
    const threshold = Number.isFinite(rawThreshold)
      ? Math.min(100, Math.max(50, Math.round(rawThreshold)))
      : 90;

    // Dojah /kyc/nin/verify accepts nin, selfie_image and optional names only.
    // The cutoff is applied locally to the returned confidence_value (0–100).
    const body: Record<string, unknown> = {
      nin,
      selfie_image: selfie,
    };
    if (input.firstName?.trim()) body.first_name = input.firstName.trim();
    if (input.lastName?.trim()) body.last_name = input.lastName.trim();

    const json = await this.request<Record<string, unknown>>(
      'POST',
      '/api/v1/kyc/nin/verify',
      body,
    );

    const entity = (json.entity || json) as Record<string, unknown>;
    const selfieBlock = (entity.selfie_verification ||
      entity.selfie ||
      {}) as Record<string, unknown>;
    const rawConfidence = Number(
      selfieBlock.confidence_value ?? selfieBlock.confidence ?? 0,
    );
    const confidence = Number.isFinite(rawConfidence) ? rawConfidence : 0;
    const dojahMatch =
      selfieBlock.match === true ||
      String(selfieBlock.match).toLowerCase() === 'true';
    const match = dojahMatch && confidence >= threshold;

    return {
      maskedNin: String(entity.nin || `*******${nin.slice(-4)}`),
      firstName: String(entity.firstname || entity.first_name || ''),
      lastName: String(entity.surname || entity.last_name || ''),
      middleName: String(entity.middlename || entity.middle_name || ''),
      gender: String(entity.gender || ''),
      birthdate: String(entity.birthdate || entity.date_of_birth || ''),
      selfie: { match, confidence },
      raw: entity,
    };
  }

  /**
   * Analyse an uploaded NIN slip image by URL.
   * POST /api/v1/document/analysis with document_type NIN_SLIP.
   */
  async analyseDocument(input: {
    imageUrl: string;
    documentType?: string;
  }): Promise<DojahDocumentResult> {
    this.requireConfigured();
    const imageUrl = input.imageUrl?.trim() || '';
    if (!/^https?:\/\//i.test(imageUrl)) {
      throw new BadRequestException(
        'The NIN slip must be a public image URL for Dojah to read it.',
      );
    }

    const json = await this.request<Record<string, unknown>>(
      'POST',
      '/api/v1/document/analysis',
      {
        input_type: 'url',
        imagefrontside: imageUrl,
        document_type: input.documentType || 'NIN_SLIP',
      },
    );
    const entity = (json.entity || json) as Record<string, unknown>;
    const status = (entity.status || {}) as Record<string, unknown>;
    const rawOverall = Number(status.overall_status);
    const valid = rawOverall === 1 ? true : rawOverall === 0 ? false : null;
    const docType = (entity.document_type || {}) as Record<string, unknown>;
    const rows = Array.isArray(entity.text_data) ? entity.text_data : [];
    const extracted: Record<string, string> = {};
    for (const row of rows) {
      const item = (row || {}) as Record<string, unknown>;
      const key = String(item.field_key || '').trim();
      const value = String(item.value ?? '').trim();
      if (!key || !value || Number(item.status) !== 1) continue;
      extracted[key] = value;
    }
    return {
      valid,
      reason: String(status.reason || '').trim(),
      documentType: String(docType.document_name || '').trim(),
      extracted,
      checkedAt: Date.now(),
    };
  }

  /** 1:N search — detect if this face already belongs to another account. */
  async searchFace(selfieImage: string, collectionId: string) {
    this.requireConfigured();
    const selfie = stripDataUrl(selfieImage);
    // Dojah expects a 0–1 similarity cutoff; accept a 0–100 value too.
    const rawThreshold = Number(
      this.config.get<string>('DOJAH_FACE_SEARCH_THRESHOLD') || 0.75,
    );
    const threshold = Number.isFinite(rawThreshold)
      ? rawThreshold > 1
        ? Math.min(1, rawThreshold / 100)
        : Math.max(0, rawThreshold)
      : 0.75;

    const json = await this.request<Record<string, unknown>>(
      'POST',
      '/api/v1/face/search',
      {
        face: { image: selfie, image_type: 'base64' },
        collection_id: collectionId,
        threshold,
      },
    );

    const entity = (json.entity || json) as Record<string, unknown>;
    const hitsRaw = Array.isArray(entity.hits) ? entity.hits : [];
    const hits: DojahFaceHit[] = hitsRaw.map((row) => {
      const item = row as Record<string, unknown>;
      return {
        subjectId: String(item.subject_id || ''),
        faceId: String(item.face_id || ''),
        confidence: Number(item.confidence || 0),
      };
    });
    return hits.filter((hit) => hit.subjectId);
  }

  /** Enroll face after a successful NIN + selfie match. */
  async enrollFace(input: {
    selfieImage: string;
    subjectId: string;
    collectionId: string;
  }) {
    this.requireConfigured();
    const selfie = stripDataUrl(input.selfieImage);
    const json = await this.request<Record<string, unknown>>(
      'POST',
      '/api/v1/face/enroll',
      {
        face: { image: selfie, image_type: 'base64' },
        subject_id: input.subjectId,
        collection_id: input.collectionId,
      },
    );
    const entity = (json.entity || json) as Record<string, unknown>;
    return {
      faceId: String(entity.face_id || ''),
      subjectId: String(entity.subject_id || input.subjectId),
      collectionId: String(entity.collection_id || input.collectionId),
      deduplicated: Boolean(entity.deduplicated),
    };
  }

  /** List the faces in a collection. GET /api/v1/face/collection/faces */
  async listFaces(collectionId: string): Promise<DojahFaceHit[]> {
    this.requireConfigured();
    const json = await this.request<Record<string, unknown>>(
      'GET',
      `/api/v1/face/collection/faces?collection_id=${encodeURIComponent(collectionId)}`,
    );
    const entity = (json.entity || {}) as Record<string, unknown>;
    const facesRaw = Array.isArray(entity.faces) ? entity.faces : [];
    return facesRaw.map((row) => {
      const item = (row || {}) as Record<string, unknown>;
      return {
        subjectId: String(item.subject_id || ''),
        faceId: String(item.face_id || ''),
        confidence: 0,
      };
    });
  }

  /** Delete a whole collection and its faces. DELETE /api/v1/face/collection */
  async deleteCollection(collectionId: string): Promise<boolean> {
    this.requireConfigured();
    const json = await this.request<Record<string, unknown>>(
      'DELETE',
      `/api/v1/face/collection?collection_id=${encodeURIComponent(collectionId)}`,
    );
    const entity = (json.entity || {}) as Record<string, unknown>;
    return entity.deleted === true;
  }

  /**
   * Remove one user's enrolled face from Dojah when an account is deleted.
   *
   * Dojah has no endpoint to delete a single face. The only delete call is the
   * whole face collection. So this deletes the collection only when it holds
   * no other user's face, and clears the stored collection id. A new collection
   * is made on the next enrollment. When other faces exist, nothing is deleted
   * and the caller gets "skipped_shared" so ops can ask Dojah support.
   */
  async deleteFaceForSubject(
    subjectId: string,
  ): Promise<
    | 'none'
    | 'collection_deleted'
    | 'skipped_shared'
    | 'skipped_pinned'
    | 'failed'
  > {
    if (!this.configured()) return 'none';
    const pinned = this.config.get<string>('DOJAH_FACE_COLLECTION_ID')?.trim();
    const collectionId = pinned || (await this.store.getKv(DojahService.COLLECTION_KV));
    if (!collectionId) return 'none';
    try {
      const faces = await this.listFaces(collectionId);
      if (!faces.some((face) => face.subjectId === subjectId)) return 'none';
      if (faces.some((face) => face.subjectId !== subjectId)) {
        this.log.warn(
          `[Dojah] collection ${collectionId} holds other faces. Cannot delete one face for ${subjectId}. Ask Dojah support to remove it.`,
        );
        return 'skipped_shared';
      }
      if (pinned) {
        this.log.warn(
          `[Dojah] collection ${collectionId} is pinned by DOJAH_FACE_COLLECTION_ID. Remove the env var before deleting it.`,
        );
        return 'skipped_pinned';
      }
      const deleted = await this.deleteCollection(collectionId);
      if (!deleted) return 'failed';
      await this.store.deleteKv(DojahService.COLLECTION_KV);
      this.log.log(
        `[Dojah] deleted face collection ${collectionId} after account ${subjectId} was removed.`,
      );
      return 'collection_deleted';
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.log.warn(`[Dojah] face cleanup failed for ${subjectId}: ${reason}`);
      return 'failed';
    }
  }

  /**
   * Resolve the Rapyd Ryd face collection (env → kv → create once).
   */
  async ensureFaceCollection() {
    const fromEnv = this.config.get<string>('DOJAH_FACE_COLLECTION_ID')?.trim();
    if (fromEnv) return fromEnv;

    const stored = await this.store.getKv(DojahService.COLLECTION_KV);
    if (stored) return stored;

    this.requireConfigured();
    const json = await this.request<Record<string, unknown>>(
      'POST',
      '/api/v1/face/collection',
      { name: 'Rapyd Ryd identities' },
    );
    const entity = (json.entity || json) as Record<string, unknown>;
    const id = String(entity.collection_id || '');
    if (!id) {
      throw new BadGatewayException('Dojah did not return a face collection id.');
    }
    await this.store.setKv(DojahService.COLLECTION_KV, id);
    this.log.warn(
      `Created Dojah face collection ${id}. Set DOJAH_FACE_COLLECTION_ID=${id} to pin it.`,
    );
    return id;
  }

  private requireConfigured() {
    if (!this.configured()) {
      throw new ServiceUnavailableException(
        'Dojah is not configured. Set DOJAH_APP_ID and DOJAH_SECRET_KEY.',
      );
    }
  }

  private appId() {
    return this.config.get<string>('DOJAH_APP_ID')?.trim() || '';
  }

  private secretKey() {
    return (
      this.config.get<string>('DOJAH_SECRET_KEY')?.trim() ||
      this.config.get<string>('DOJAH_PRIVATE_KEY')?.trim() ||
      ''
    );
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const url = `${this.baseUrl()}${path}`;
    this.log.log(
      `[Dojah] → ${method} ${redactUrl(url)}${body ? ` body=${JSON.stringify(sanitizeForLog(body))}` : ''}`,
    );

    let response: Response;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: this.secretKey(),
          AppId: this.appId(),
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      const timedOut = (error as Error)?.name === 'AbortError';
      this.log.error(
        `Dojah ${timedOut ? 'timeout' : 'network error'} ${method} ${path}`,
        error as Error,
      );
      throw new BadGatewayException(
        timedOut ? 'Dojah did not answer in time.' : 'Could not reach Dojah.',
      );
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { message: text };
    }

    this.log.log(
      `[Dojah] ← ${response.status} ${method} ${redactUrl(url)} response=${JSON.stringify(sanitizeForLog(json))}`,
    );

    if (!response.ok) {
      const message = dojahErrorMessage(response.status, json);
      this.log.warn(
        `Dojah ${response.status} ${method} ${redactUrl(url)}: ${message}`,
      );
      if (response.status === 400) throw new BadRequestException(message);
      if (response.status === 402) {
        throw new ServiceUnavailableException(
          'Dojah wallet needs funding before verification can run.',
        );
      }
      if (response.status === 401 || response.status === 403) {
        const host = this.baseUrl().includes('sandbox.')
          ? ' The server is calling the Dojah sandbox host; a live key needs https://api.dojah.io.'
          : '';
        throw new ServiceUnavailableException(
          `Dojah rejected the API keys. Check DOJAH_APP_ID and DOJAH_SECRET_KEY (no Bearer prefix).${host}`,
        );
      }
      if (response.status === 429) {
        throw new BadGatewayException(
          'Dojah rate limit reached. Try again in a moment.',
        );
      }
      throw new BadGatewayException(message);
    }

    return json as T;
  }
}

/** Mask all but the last 4 digits of a NIN in query strings for logs. */
function redactUrl(url: string) {
  return url.replace(/([?&]nin=)\d*(\d{4})(?!\d)/gi, '$1*******$2');
}

/** Truncate base64 blobs so logs stay readable. */
function sanitizeForLog(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeForLog);
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && value.length > 120 && looksBase64(value)) {
      return `[base64 ${value.length} chars]`;
    }
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (
      /selfie|image|photo|face|signature/i.test(key) &&
      typeof item === 'string' &&
      item.length > 80
    ) {
      out[key] = `[base64 ${item.length} chars]`;
      continue;
    }
    if (
      typeof item === 'string' &&
      item.length > 200 &&
      looksBase64(item)
    ) {
      out[key] = `[base64 ${item.length} chars]`;
      continue;
    }
    if (key === 'nin' && typeof item === 'string' && /^\d{11}$/.test(item)) {
      out[key] = `*******${item.slice(-4)}`;
      continue;
    }
    out[key] = sanitizeForLog(item);
  }
  return out;
}

function looksBase64(value: string) {
  return /^[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 80));
}

function stripDataUrl(input: string) {
  const value = input.trim();
  const marker = ';base64,';
  const at = value.indexOf(marker);
  if (at >= 0) return value.slice(at + marker.length).replace(/\s/g, '');
  return value.replace(/\s/g, '');
}

function dojahErrorMessage(status: number, json: Record<string, unknown>) {
  const error = json.error;
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  if (typeof json.message === 'string' && json.message.trim()) {
    return json.message;
  }
  return `Dojah request failed (${status}).`;
}

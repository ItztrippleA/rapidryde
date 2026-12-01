import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

const BASE = 'https://api.paystack.co';

type Envelope<T> = { status: boolean; message?: string; data?: T };

/**
 * Thin Paystack client. The secret key never leaves the server; the mobile app
 * only ever sees the authorization URL for a transaction we created.
 */
@Injectable()
export class PaystackService {
  private readonly log = new Logger(PaystackService.name);

  constructor(private readonly config: ConfigService) {}

  private secret() {
    return (this.config.get<string>('PAYSTACK_SECRET_KEY') || '').trim();
  }

  isConfigured() {
    return this.secret().length > 0;
  }

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const secret = this.secret();
    if (!secret) {
      throw new ServiceUnavailableException(
        'Wallet funding is not configured. Set PAYSTACK_SECRET_KEY on the API.',
      );
    }
    let response: Response;
    try {
      response = await fetch(`${BASE}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
          ...(init?.headers ?? {}),
        },
      });
    } catch (err) {
      this.log.error(
        `Paystack unreachable (${path})`,
        err instanceof Error ? err.stack : String(err),
      );
      throw new ServiceUnavailableException(
        'Could not reach Paystack. Try again in a moment.',
      );
    }
    const body = (await response
      .json()
      .catch(() => null)) as Envelope<T> | null;
    if (!response.ok || !body?.status || body.data == null) {
      const message =
        body?.message || `Paystack rejected the request (${response.status}).`;
      this.log.warn(`Paystack ${path} → ${response.status}: ${message}`);
      throw new BadRequestException(message);
    }
    return body.data;
  }

  initialize(input: {
    email: string;
    amount: number;
    reference: string;
    callbackUrl?: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.call<{
      authorization_url: string;
      access_code: string;
      reference: string;
    }>('/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email: input.email,
        // Paystack works in kobo; our ledger is integer naira.
        amount: Math.round(input.amount * 100),
        reference: input.reference,
        ...(input.callbackUrl ? { callback_url: input.callbackUrl } : {}),
        metadata: input.metadata ?? {},
      }),
    });
  }

  async verify(reference: string) {
    const data = await this.call<{
      status: string;
      amount: number;
      reference: string;
      channel?: string;
      currency?: string;
      gateway_response?: string;
    }>(`/transaction/verify/${encodeURIComponent(reference)}`);
    return {
      status: data.status,
      /** Kobo. */
      amountKobo: Number(data.amount),
      reference: data.reference,
      channel: data.channel,
      currency: data.currency,
      raw: data as unknown as Record<string, unknown>,
    };
  }

  /** Paystack signs the exact raw body with HMAC-SHA512 of the secret key. */
  verifySignature(rawBody: Buffer, signature?: string) {
    const secret = this.secret();
    if (!secret || !signature) return false;
    const expected = createHmac('sha512', secret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature.trim().toLowerCase(), 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}

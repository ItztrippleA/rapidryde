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

export type PaystackDynamicSplit = {
  name: string;
  type: 'flat' | 'percentage';
  currency: string;
  subaccounts: Array<{ subaccount: string; share: number }>;
  bearer_type?: 'account' | 'subaccount' | 'all' | 'all-proportional';
  bearer_subaccount?: string;
};

type PaystackSubaccountInput = {
  businessName: string;
  bankCode: string;
  accountNumber: string;
  percentageCharge: number;
  description?: string;
  email?: string;
  phone?: string;
};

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
        'Payments are not configured yet. Set PAYSTACK_SECRET_KEY on the API.',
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
    /** Integer naira. */
    amount: number;
    reference: string;
    metadata?: Record<string, unknown>;
    split?: PaystackDynamicSplit;
  }) {
    return this.call<{
      authorization_url: string;
      reference: string;
    }>('/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email: input.email,
        // Paystack works in kobo; our ledger is integer naira.
        amount: Math.round(input.amount * 100),
        currency: 'NGN',
        reference: input.reference,
        metadata: input.metadata ?? {},
        ...(input.split ? { split: input.split } : {}),
      }),
    });
  }

  /** Resolve a Nigerian account and return the account holder name. */
  async resolveAccount(accountNumber: string, bankCode: string) {
    const data = await this.call<{ account_name?: string }>(
      `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
    );
    return String(data.account_name || '').trim();
  }

  private subaccountPayload(
    input: PaystackSubaccountInput,
    active = false,
  ) {
    return {
      business_name: input.businessName,
      settlement_bank: input.bankCode,
      account_number: input.accountNumber,
      percentage_charge: input.percentageCharge,
      ...(active ? { active: true } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...(input.email ? { primary_contact_email: input.email } : {}),
      ...(input.phone ? { primary_contact_phone: input.phone } : {}),
    };
  }

  /**
   * A Paystack subaccount sends the driver's share to their bank. The default
   * percentage is only a fallback; ride payments pass a dynamic flat split so
   * the exact driver share and platform commission apply to each trip.
   */
  async createSubaccount(input: PaystackSubaccountInput) {
    const data = await this.call<{
      subaccount_code?: string;
      account_name?: string;
    }>('/subaccount', {
      method: 'POST',
      body: JSON.stringify(this.subaccountPayload(input)),
    });
    const code = String(data.subaccount_code || '').trim();
    if (!code.startsWith('ACCT_')) {
      throw new BadRequestException('Paystack did not return a subaccount code.');
    }
    return {
      subaccountCode: code,
      accountName: String(data.account_name || '').trim(),
    };
  }

  async updateSubaccount(code: string, input: PaystackSubaccountInput) {
    const data = await this.call<{
      subaccount_code?: string;
      account_name?: string;
    }>(`/subaccount/${encodeURIComponent(code)}`, {
      method: 'PUT',
      body: JSON.stringify(this.subaccountPayload(input, true)),
    });
    return {
      subaccountCode: String(data.subaccount_code || code).trim(),
      accountName: String(data.account_name || '').trim(),
    };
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

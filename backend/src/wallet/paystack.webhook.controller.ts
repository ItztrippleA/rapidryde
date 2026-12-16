import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { PaystackService } from './paystack.service';
import { RidePaymentsService } from './ride-payments.service';
import { WalletService } from './wallet.service';

/**
 * Public by necessity, protected by the Paystack HMAC signature over the raw
 * body. Requires NestFactory.create(AppModule, { rawBody: true }).
 */
@Controller('webhooks')
export class PaystackWebhookController {
  constructor(
    private readonly wallet: WalletService,
    private readonly subscriptions: SubscriptionsService,
    private readonly ridePayments: RidePaymentsService,
    private readonly paystack: PaystackService,
  ) {}

  @Post('paystack')
  @HttpCode(200)
  async handle(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-paystack-signature') signature?: string,
  ) {
    const raw = req.rawBody;
    if (!raw?.length) {
      throw new BadRequestException('Missing raw webhook body.');
    }
    if (!this.paystack.verifySignature(raw, signature)) {
      throw new UnauthorizedException('Invalid Paystack signature.');
    }

    let event: { event?: string; data?: Record<string, unknown> };
    try {
      event = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new BadRequestException('Webhook body is not JSON.');
    }

    // Always 200 once authentic — Paystack retries anything else. Each handler
    // ignores payments it does not own, so metadata shape cannot misroute one.
    await this.wallet.handleWebhook(event);
    await this.subscriptions.handleWebhook(event);
    await this.ridePayments.handleWebhook(event);
    return { received: true };
  }
}

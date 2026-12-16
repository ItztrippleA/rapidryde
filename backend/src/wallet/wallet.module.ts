import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { CommissionService } from './commission.service';
import { LedgerService } from './ledger.service';
import { PaystackService } from './paystack.service';
import { PaystackWebhookController } from './paystack.webhook.controller';
import { RidePaymentsService } from './ride-payments.service';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [SubscriptionsModule],
  controllers: [WalletController, PaystackWebhookController],
  providers: [
    WalletService,
    LedgerService,
    CommissionService,
    PaystackService,
    RidePaymentsService,
  ],
  exports: [
    WalletService,
    LedgerService,
    CommissionService,
    PaystackService,
    RidePaymentsService,
  ],
})
export class WalletModule {}

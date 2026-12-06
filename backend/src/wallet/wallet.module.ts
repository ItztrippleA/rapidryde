import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { LedgerService } from './ledger.service';
import { PaystackService } from './paystack.service';
import { PaystackWebhookController } from './paystack.webhook.controller';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [SubscriptionsModule],
  controllers: [WalletController, PaystackWebhookController],
  providers: [WalletService, LedgerService, PaystackService],
  exports: [WalletService, LedgerService, PaystackService],
})
export class WalletModule {}

import { Module } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { PaystackService } from './paystack.service';
import { PaystackWebhookController } from './paystack.webhook.controller';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  controllers: [WalletController, PaystackWebhookController],
  providers: [WalletService, LedgerService, PaystackService],
  exports: [WalletService, LedgerService, PaystackService],
})
export class WalletModule {}

import { Module } from '@nestjs/common';
import { PaystackService } from '../wallet/paystack.service';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';

@Module({
  controllers: [SubscriptionsController],
  // PaystackService is a stateless HTTP client; this module keeps its own
  // instance so the wallet module can stay independent of subscriptions.
  providers: [SubscriptionsService, PaystackService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}

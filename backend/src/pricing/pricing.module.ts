import { Module, forwardRef } from '@nestjs/common';
import { PromosModule } from '../promos/promos.module';
import { PricingController } from './pricing.controller';
import { PricingService } from './pricing.service';

@Module({
  imports: [forwardRef(() => PromosModule)],
  controllers: [PricingController],
  providers: [PricingService],
  exports: [PricingService],
})
export class PricingModule {}

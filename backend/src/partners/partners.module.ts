import { Module } from '@nestjs/common';
import { WalletModule } from '../wallet/wallet.module';
import { PartnersController } from './partners.controller';
import { DojahService } from './dojah.service';
import { KycService } from './kyc.service';

@Module({
  imports: [WalletModule],
  controllers: [PartnersController],
  providers: [DojahService, KycService],
  exports: [DojahService, KycService],
})
export class PartnersModule {}

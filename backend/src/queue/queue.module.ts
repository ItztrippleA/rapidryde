import { Global, Module } from '@nestjs/common';
import { WalletModule } from '../wallet/wallet.module';
import { JobsService } from './jobs.service';

@Global()
@Module({
  imports: [WalletModule],
  providers: [JobsService],
  exports: [JobsService],
})
export class QueueModule {}

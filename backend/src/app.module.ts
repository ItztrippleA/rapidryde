import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AdminStaffModule } from './admin-staff/admin-staff.module';
import { AuthModule } from './auth/auth.module';
import { DriversModule } from './drivers/drivers.module';
import { DownloadsModule } from './downloads/downloads.module';
import { MailModule } from './mail/mail.module';
import { PartnersModule } from './partners/partners.module';
import { PlacesModule } from './places/places.module';
import { PricingModule } from './pricing/pricing.module';
import { PromosModule } from './promos/promos.module';
import { QueueModule } from './queue/queue.module';
import { RidesModule } from './rides/rides.module';
import { RoutingModule } from './routing/routing.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { StorageModule } from './storage/storage.module';
import { UsersModule } from './users/users.module';
import { WaitlistModule } from './waitlist/waitlist.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { SupportModule } from './support/support.module';
import { PresenceModule } from './presence/presence.module';
import { UploadsModule } from './uploads/uploads.module';
import { WalletModule } from './wallet/wallet.module';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    StorageModule,
    MailModule,
    QueueModule,
    SchedulerModule,
    AuthModule,
    AdminStaffModule,
    UsersModule,
    DriversModule,
    PricingModule,
    PromosModule,
    RidesModule,
    PartnersModule,
    PlacesModule,
    RoutingModule,
    WaitlistModule,
    DownloadsModule,
    SupportModule,
    PresenceModule,
    UploadsModule,
    WalletModule,
    SubscriptionsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}

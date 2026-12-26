import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from './mail/mail.service';
import { PlacesService } from './places/places.service';
import { JobsService } from './queue/jobs.service';
import { QUEUED_ACTIONS, SYNC_ACTIONS } from './queue/job.types';
import { DojahService } from './partners/dojah.service';
import { KycService } from './partners/kyc.service';

@Controller()
export class HealthController {
  constructor(
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly places: PlacesService,
    private readonly config: ConfigService,
    private readonly kyc: KycService,
    private readonly dojah: DojahService,
  ) {}

  @Get('health')
  async health() {
    const kycSettings = await this.kyc.settings();
    const dojahConfigured = kycSettings.dojahConfigured;
    return {
      ok: true,
      service: 'rapyd-ryd-api',
      env: this.config.get<string>('NODE_ENV') || 'development',
      database: Boolean(this.config.get<string>('DATABASE_URL')),
      queueMode: this.jobs.modeLabel(),
      resend: this.mail.enabled(),
      places: this.places.enabled(),
      googleAuth: Boolean(
        this.config.get<string>('GOOGLE_CLIENT_ID_WEB') ||
        this.config.get<string>('GOOGLE_CLIENT_ID_IOS') ||
        this.config.get<string>('GOOGLE_CLIENT_ID_ANDROID'),
      ),
      dojah: dojahConfigured,
      kycAutoVerify: kycSettings.autoVerify,
      kycVerifyMode: kycSettings.mode,
      dojahLive: this.dojah.baseUrl().includes('api.dojah.io'),
      formula: 'Fare = B + (D × Rd) + (T × Rt) + E',
    };
  }

  @Get()
  root() {
    return {
      name: 'Rapyd Ryd API',
      formula: 'Fare = B + (D × Rd) + (T × Rt) + E',
      sync: SYNC_ACTIONS,
      queued: QUEUED_ACTIONS,
      queueMode: this.jobs.modeLabel(),
      resend: this.mail.enabled(),
      places: this.places.enabled(),
    };
  }
}

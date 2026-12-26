import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import type { JwtPayload } from '../auth/auth.types';
import { JobsService } from '../queue/jobs.service';
import { RidePaymentsService } from '../wallet/ride-payments.service';
import { PaystackService } from '../wallet/paystack.service';
import { KycService } from './kyc.service';

class NinDto {
  @IsString()
  nin!: string;

  /** Base64 selfie (optional in development). */
  @IsOptional()
  @IsString()
  selfieImage?: string;

  @IsOptional()
  @IsBoolean()
  slipAttached?: boolean;

  /** Cloudinary URL of the uploaded NIN slip, for manual review. */
  @IsOptional()
  @IsString()
  slipUrl?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(50)
  @Max(100)
  threshold?: number;
}

class DojahStatusDto {
  @IsString()
  nin!: string;
}

class DojahRerunDto {
  @IsString()
  userId!: string;
}

class KycModeDto {
  @IsString()
  @IsIn(['auto', 'manual'])
  mode!: 'auto' | 'manual';
}

class ResolveDto {
  @IsString()
  bankCode!: string;

  @IsString()
  accountNumber!: string;
}

class BvnDto {
  @IsString()
  bvn!: string;
}

/**
 * Partner-facing routes from the mobile contract.
 * NIN runs via Dojah in auto mode (admin toggle); the selfie is never stored and the
 * NIN is kept only hashed/masked plus encrypted for admin re-checks.
 * Bank/BVN still enqueue.
 */
@Controller()
export class PartnersController {
  constructor(
    private readonly jobs: JobsService,
    private readonly kyc: KycService,
    private readonly ridePayments: RidePaymentsService,
    private readonly paystack: PaystackService,
  ) {}

  /** Bank picker list for the driver and admin apps, from Paystack with a cached fallback. */
  @Get('banks')
  async banks() {
    return { banks: await this.paystack.listBanks() };
  }

  @UseGuards(JwtAuthGuard)
  @Post('kyc/nin')
  async nin(@Req() req: { user: JwtPayload }, @Body() body: NinDto) {
    return this.kyc.verifyNin(req.user.sub, {
      nin: body.nin,
      selfieImage: body.selfieImage,
      slipAttached: body.slipAttached,
      slipUrl: body.slipUrl,
      threshold: body.threshold,
    });
  }

  /** Admin desk: fetch live Dojah status for a NIN without storing it. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/kyc/dojah-status')
  async dojahStatus(@Body() body: DojahStatusDto) {
    return this.kyc.lookupNinForAdmin(body.nin);
  }

  /** Admin desk: re-run Dojah using the user's saved (encrypted) NIN. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/kyc/dojah-rerun')
  async dojahRerun(@Body() body: DojahRerunDto) {
    return this.kyc.rerunDojahForUser(body.userId);
  }

  /** Admin desk: read the current automatic / manual NIN verification mode. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/kyc/settings')
  async kycSettings() {
    return this.kyc.settings();
  }

  /** Admin desk: Dojah wallet balance for the verification panel. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/kyc/wallet')
  async kycWallet() {
    return this.kyc.walletStatus();
  }

  /** Admin desk: switch NIN verification between Dojah auto and manual review. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/kyc/settings')
  async setKycSettings(@Body() body: KycModeDto) {
    return this.kyc.setVerifyMode(body.mode);
  }

  /**
   * Driver payout setup: resolve the bank account with Paystack and create or
   * update the driver's split subaccount. Only masked details are stored.
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Post('payouts/resolve')
  async resolve(@Req() req: { user: JwtPayload }, @Body() body: ResolveDto) {
    return this.ridePayments.setupDriverPayoutAccount(
      req.user.sub,
      body.bankCode,
      body.accountNumber,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('payouts/bvn')
  async bvn(@Req() req: { user: JwtPayload }, @Body() body: BvnDto) {
    await this.jobs.enqueue('kyc.verify', {
      userId: req.user.sub,
      kind: 'bvn',
      payload: { bvn: body.bvn },
    });
    return { status: 'pending' };
  }
}

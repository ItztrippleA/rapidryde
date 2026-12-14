import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { JwtPayload } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { SubscriptionsService } from './subscriptions.service';

class CheckoutDto {
  @IsString()
  planId!: string;
}

class GrantSubscriptionDto {
  @IsString()
  planId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  days?: number;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  note?: string;

  @IsOptional()
  @IsBoolean()
  comp?: boolean;
}

class UpdateCommissionDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  percent?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  driverId?: string;
}

class UpdatePlanDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  name?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(100)
  @Max(1_000_000)
  price?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  days?: number;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  perk?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

@Controller()
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Get('subscriptions/me')
  me(@Req() req: { user: JwtPayload }) {
    return this.subscriptions.me(req.user.sub);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Get('subscriptions/plans')
  async plans() {
    return { plans: await this.subscriptions.plans() };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Get('subscriptions/history')
  history(@Req() req: { user: JwtPayload }) {
    return this.subscriptions.history(req.user.sub);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Post('subscriptions/commission')
  commission(@Req() req: { user: JwtPayload }) {
    return this.subscriptions.chooseCommission(req.user.sub);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Post('subscriptions/checkout')
  checkout(@Req() req: { user: JwtPayload }, @Body() body: CheckoutDto) {
    return this.subscriptions.checkout(req.user.sub, body.planId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('driver')
  @Get('subscriptions/checkout/:reference')
  confirm(
    @Req() req: { user: JwtPayload },
    @Param('reference') reference: string,
  ) {
    return this.subscriptions.confirmCheckout(req.user.sub, reference);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/subscriptions')
  adminList(
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    return this.subscriptions.listForAdmin({ status, q });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Put('admin/subscriptions/plans/:id')
  updatePlan(@Param('id') id: string, @Body() body: UpdatePlanDto) {
    return this.subscriptions.updatePlan(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/subscriptions/:driverId/grant')
  grant(
    @Param('driverId') driverId: string,
    @Body() body: GrantSubscriptionDto,
  ) {
    return this.subscriptions.grant(driverId, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/subscriptions/:driverId/cancel')
  cancel(@Param('driverId') driverId: string) {
    return this.subscriptions.cancel(driverId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/subscriptions/commission')
  getCommission() {
    return this.subscriptions.globalCommissionPercent().then((percent) => ({ percent }));
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Put('admin/subscriptions/commission')
  setCommission(@Body() body: UpdateCommissionDto) {
    return this.subscriptions
      .setGlobalCommissionPercent(body.percent ?? 0)
      .then((percent) => ({ percent }));
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Put('admin/subscriptions/:driverId/commission')
  setDriverCommission(
    @Param('driverId') driverId: string,
    @Body() body: UpdateCommissionDto,
  ) {
    return this.subscriptions
      .setDriverCommissionPercent(driverId, body.percent ?? null)
      .then((percent) => ({ percent }));
  }
}

import {
  Body,
  Controller,
  Delete,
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
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import type { JwtPayload } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import type { PromoAudience, PromoKind, PromoRules } from './promo.types';
import { PromosService } from './promos.service';

class PromoRulesDto implements PromoRules {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minTrips?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxTrips?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minRating?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxRating?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minDaysSinceLastTrip?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxDaysSinceLastTrip?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minAccountAgeDays?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxAccountAgeDays?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minDaysSinceLastPromoUse?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxUsesPerUser?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  birthdayWithinDays?: number | null;

  @IsOptional()
  @IsBoolean()
  firstTripOnly?: boolean | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  cities?: string[];
}

class SavePromoDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  code!: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsIn(['percent', 'amount'])
  kind?: PromoKind;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  value?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  cap?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minFare?: number;

  @IsOptional()
  @IsIn(['customers', 'drivers', 'both'])
  audience?: PromoAudience;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  uses?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxUses?: number;

  @IsOptional()
  @IsString()
  expires?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => PromoRulesDto)
  rules?: PromoRulesDto;
}

class PreviewDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => PromoRulesDto)
  rules?: PromoRulesDto;

  @IsOptional()
  @IsIn(['customers', 'drivers', 'both'])
  audience?: 'customers' | 'drivers' | 'both';
}

@Controller()
export class PromosController {
  constructor(private readonly promos: PromosService) {}

  /**
   * Unauthenticated catalog (admin tools / offline). Prefer /promos/mine for banners.
   */
  @Get('promos/active')
  active(@Query('audience') audience?: string) {
    const who =
      audience === 'drivers' ? ('drivers' as const) : ('customers' as const);
    return this.promos.listLiveForAudience(who);
  }

  /** Banner: only promos this signed-in customer or driver is eligible for. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('customer', 'driver')
  @Get('promos/mine')
  mine(@Req() req: { user: JwtPayload }) {
    const role = req.user.role === 'driver' ? 'driver' : 'customer';
    return this.promos.listEligibleForUser(req.user.sub, role);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('customer', 'driver')
  @Post('promos/validate')
  async validate(
    @Req() req: { user: JwtPayload },
    @Body() body: { code?: string },
  ) {
    const code = String(body?.code || '').trim();
    const role = req.user.role === 'driver' ? 'driver' : 'customer';
    const { promo, stats } = await this.promos.assertUserEligible(
      code,
      req.user.sub,
      role,
    );
    return {
      ok: true,
      code: promo.code,
      name: promo.name,
      kind: promo.kind,
      value: promo.value,
      cap: promo.cap,
      minFare: promo.minFare,
      stats: {
        trips: stats.trips,
        daysSinceLastTrip: stats.daysSinceLastTrip,
        daysUntilBirthday: stats.daysUntilBirthday,
        usesOfCode: stats.usesOfCode,
      },
    };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/promos')
  adminList() {
    return this.promos.list(false);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/promos/birthdays')
  birthdays(
    @Query('withinDays') withinDays?: string,
    @Query('role') role?: string,
  ) {
    const who =
      role === 'customer' || role === 'driver' || role === 'both'
        ? role
        : 'both';
    return this.promos.upcomingBirthdays(
      withinDays != null ? Number(withinDays) : 30,
      who,
    );
  }

  /** Promo balance sheet: subsidy, driver pay, customers who redeemed. */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/promos/ledger')
  ledger(@Query('limit') limit?: string) {
    return this.promos.promoLedger(limit != null ? Number(limit) : 200);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/promos')
  create(@Body() body: SavePromoDto) {
    return this.promos.save(body, true);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Put('admin/promos/:id')
  update(@Param('id') id: string, @Body() body: SavePromoDto) {
    return this.promos.save({ ...body, id }, false);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Delete('admin/promos/:id')
  remove(@Param('id') id: string) {
    return this.promos.remove(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/promos/preview')
  preview(@Body() body: PreviewDto) {
    return this.promos.previewAudience(
      body.rules || {},
      body.audience || 'customers',
    );
  }
}

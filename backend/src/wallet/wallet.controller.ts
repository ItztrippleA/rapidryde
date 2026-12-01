import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsNumber, Max, Min } from 'class-validator';
import type { JwtPayload } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { WalletService } from './wallet.service';

class FundInitDto {
  @Type(() => Number)
  @IsNumber()
  @Min(100)
  @Max(1_000_000)
  amount!: number;
}

@Controller()
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('customer', 'driver', 'admin')
  @Get('wallet')
  overview(@Req() req: { user: JwtPayload }) {
    return this.wallet.overview(req.user.sub);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('customer', 'driver')
  @Post('wallet/fund/init')
  init(@Req() req: { user: JwtPayload }, @Body() body: FundInitDto) {
    return this.wallet.initFunding(req.user.sub, body.amount);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('customer', 'driver')
  @Get('wallet/fund/:reference')
  confirm(
    @Req() req: { user: JwtPayload },
    @Param('reference') reference: string,
  ) {
    return this.wallet.confirmFunding(req.user.sub, reference);
  }

  @UseGuards(JwtAuthGuard)
  @Get('rides/:id/receipt')
  receipt(@Req() req: { user: JwtPayload }, @Param('id') id: string) {
    return this.wallet.receipt(id, req.user.sub, req.user.role);
  }
}

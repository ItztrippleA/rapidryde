import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';
import type { Request } from 'express';
import type { JwtPayload } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminStaffService } from './admin-staff.service';

class StaffLoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;
}

class CreateInviteDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsIn(['owner', 'operations', 'support', 'finance', 'viewer'])
  role!: 'owner' | 'operations' | 'support' | 'finance' | 'viewer';
}

class AcceptInviteDto {
  @IsString()
  @MinLength(2)
  name!: string;

  @IsString()
  @MinLength(8)
  password!: string;
}

@Controller()
export class AdminStaffController {
  constructor(private readonly staff: AdminStaffService) {}

  /** Public: an invited operator signs in with email and password. */
  @Post('admin/staff/login')
  login(@Req() req: Request, @Body() body: StaffLoginDto) {
    return this.staff.login(body.email, body.password, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/staff')
  listStaff() {
    return this.staff.listStaff();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Delete('admin/staff/:id')
  deleteStaff(@Req() req: { user: JwtPayload }, @Param('id') id: string) {
    return this.staff.deleteStaff(id, req.user.sub);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Post('admin/staff/invites')
  createInvite(
    @Req() req: { user: JwtPayload },
    @Body() body: CreateInviteDto,
  ) {
    return this.staff.createInvite(
      { email: body.email, name: body.name, role: body.role },
      req.user.sub,
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/staff/invites')
  listInvites() {
    return this.staff.listInvites();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Delete('admin/staff/invites/:token')
  revokeInvite(@Param('token') token: string) {
    return this.staff.revokeInvite(token);
  }

  /** Public: the invite page reads the email and role before accepting. */
  @Get('admin-invites/:token')
  inviteInfo(@Param('token') token: string) {
    return this.staff.getInvite(token);
  }

  /** Public: accept the invite and create the operator login. */
  @Post('admin-invites/:token/accept')
  acceptInvite(
    @Req() req: Request,
    @Param('token') token: string,
    @Body() body: AcceptInviteDto,
  ) {
    return this.staff.acceptInvite(token, body, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
}

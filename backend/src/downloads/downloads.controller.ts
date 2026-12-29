import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { DownloadsService } from './downloads.service';

@Controller()
export class DownloadsController {
  constructor(private readonly downloads: DownloadsService) {}

  /** Public — landing page app download buttons. */
  @Post('downloads')
  track(@Body() body: { app?: string; platform?: string }) {
    return this.downloads.track(body || {});
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/downloads')
  counts() {
    return this.downloads.counts();
  }
}

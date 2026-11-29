import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import type { JwtPayload } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CloudinaryService } from './cloudinary.service';

class SignUploadDto {
  @IsOptional()
  @IsString()
  folder?: string;

  @IsOptional()
  @IsString()
  publicId?: string;
}

class UploadImageDto {
  /** data:image/...;base64,... or raw base64 */
  @IsString()
  data!: string;

  @IsOptional()
  @IsString()
  folder?: string;

  @IsOptional()
  @IsString()
  publicId?: string;
}

@Controller('uploads')
export class UploadsController {
  constructor(private readonly cloudinary: CloudinaryService) {}

  @UseGuards(JwtAuthGuard)
  @Get('status')
  status() {
    return {
      configured: this.cloudinary.configured(),
      cloudName: this.cloudinary.configured()
        ? this.cloudinary.cloudName()
        : null,
    };
  }

  /** Signed params for direct browser / app upload to Cloudinary. */
  @UseGuards(JwtAuthGuard)
  @Post('sign')
  sign(@Body() body: SignUploadDto, @Req() req: { user: JwtPayload }) {
    const folder = body.folder || folderForRole(req.user.role);
    return this.cloudinary.signUpload({
      folder,
      publicId: body.publicId,
    });
  }

  /** Upload via API (base64) — useful for admin desk and small photos. */
  @UseGuards(JwtAuthGuard)
  @Post('image')
  upload(@Body() body: UploadImageDto, @Req() req: { user: JwtPayload }) {
    const folder = body.folder || folderForRole(req.user.role);
    return this.cloudinary.uploadBase64(body.data, {
      folder,
      publicId: body.publicId,
    });
  }
}

function folderForRole(role: string) {
  if (role === 'driver') return 'drivers';
  if (role === 'customer') return 'customers';
  if (role === 'admin') return 'admin';
  return 'misc';
}

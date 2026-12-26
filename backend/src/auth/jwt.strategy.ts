import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PgStore } from '../storage/pg-store';
import type { JwtPayload } from './auth.types';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService, private readonly store: PgStore) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('JWT_SECRET') || 'rapyd-dev-secret',
    });
  }

  async validate(payload: JwtPayload): Promise<JwtPayload> {
    if (!payload?.sub || !payload.role) {
      throw new UnauthorizedException('Invalid token');
    }
    // Reject tokens for accounts that no longer exist (deleted). This makes a
    // deleted user's next request fail with 401 so the client logs them out.
    const user = await this.store.findUserById(payload.sub);
    if (!user) {
      throw new UnauthorizedException('Account no longer exists');
    }
    // Suspended accounts may stay signed in, but every action is blocked so the
    // client can show the "account suspended" popup.
    if (user.status === 'suspended') {
      throw new ForbiddenException(
        'Your account is suspended. Contact the Rapyd Ryd desk.',
      );
    }
    return payload;
  }
}
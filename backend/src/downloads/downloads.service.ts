import { BadRequestException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PgStore } from '../storage/pg-store';

@Injectable()
export class DownloadsService {
  constructor(private readonly store: PgStore) {}

  async track(input: { app?: string; platform?: string }) {
    const app = normaliseApp(input.app);
    const platform = normalisePlatform(input.platform);
    const id = `dl_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    await this.store.recordAppDownload({
      id,
      app,
      platform,
      createdAt: Date.now(),
    });
    return { ok: true };
  }

  counts() {
    return this.store.countAppDownloads();
  }
}

function normaliseApp(raw?: string): 'driver' | 'rider' {
  const value = String(raw || '')
    .trim()
    .toLowerCase();
  if (value === 'driver') return 'driver';
  if (value === 'rider' || value === 'customer' || value === 'passenger') {
    return 'rider';
  }
  throw new BadRequestException('app must be driver or rider.');
}

function normalisePlatform(raw?: string): 'android' | 'ios' {
  const value = String(raw || 'android')
    .trim()
    .toLowerCase();
  if (value === 'android') return 'android';
  if (value === 'ios' || value === 'iphone') return 'ios';
  throw new BadRequestException('platform must be android or ios.');
}

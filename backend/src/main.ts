import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded, type Request } from 'express';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Selfie base64 for Dojah NIN verify can exceed the default 100kb JSON limit.
  // Capture the raw bytes on this same parser so Paystack's HMAC signature can
  // be verified — Nest's own rawBody parser would skip an already-parsed body.
  app.use(
    json({
      limit: '6mb',
      verify: (req, _res, buf) => {
        // Only webhooks need the raw bytes — don't copy 6mb selfie payloads.
        if (req.url?.startsWith('/webhooks/')) {
          (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
        }
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '6mb' }));
  app.enableCors({ origin: true, credentials: true });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidUnknownValues: false,
    }),
  );
  const port = Number(process.env.PORT || 4000);
  // Dual-stack (::) so "localhost" via IPv6 works in React Native / simulators.
  await app.listen(port, '::');

  console.log(`Rapyd Ryd API on http://localhost:${port}`);
}
void bootstrap();

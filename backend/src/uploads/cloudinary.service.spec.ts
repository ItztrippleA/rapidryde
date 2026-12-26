// Keep this unit test free of Nest bootstrap/ESM-only config imports.
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));

import { publicIdFromCloudinaryUrl } from './cloudinary.service';

describe('publicIdFromCloudinaryUrl', () => {
  it('reads the public id from a plain delivery URL', () => {
    expect(
      publicIdFromCloudinaryUrl(
        'https://res.cloudinary.com/demo/image/upload/v1700000000/rapyd-ryd/customers/nin.jpg',
        'demo',
      ),
    ).toBe('rapyd-ryd/customers/nin');
  });

  it('reads the public id without a version segment', () => {
    expect(
      publicIdFromCloudinaryUrl(
        'https://res.cloudinary.com/demo/image/upload/rapyd-ryd/drivers/nin.png',
        'demo',
      ),
    ).toBe('rapyd-ryd/drivers/nin');
  });

  it('drops a transformation segment', () => {
    expect(
      publicIdFromCloudinaryUrl(
        'https://res.cloudinary.com/demo/image/upload/w_300/rapyd-ryd/customers/nin.jpg',
        'demo',
      ),
    ).toBe('rapyd-ryd/customers/nin');
  });

  it('skips other hosts, other cloud names and empty values', () => {
    expect(
      publicIdFromCloudinaryUrl(
        'https://lh3.googleusercontent.com/a/photo.jpg',
        'demo',
      ),
    ).toBeNull();
    expect(
      publicIdFromCloudinaryUrl(
        'https://res.cloudinary.com/other/image/upload/rapyd-ryd/customers/nin.jpg',
        'demo',
      ),
    ).toBeNull();
    expect(publicIdFromCloudinaryUrl('', 'demo')).toBeNull();
    expect(publicIdFromCloudinaryUrl(undefined, 'demo')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { resolveS3Source, type PlatformS3 } from '../src/index.ts';

const platform: PlatformS3 = {
  endpoint: 'https://fsn1.your-objectstorage.com',
  region: 'fsn1',
  forcePathStyle: true,
  bucket: 'yacrag-platform',
  accessKeyId: 'PLATFORM_KEY',
  secretAccessKey: 'platform-secret',
};

describe('S3 source with the platform access', () => {
  it('keeps the keys of the source when the platform access is off', () => {
    const r = resolveS3Source({ bucket: 'daten' }, { accessKeyId: 'own', secretAccessKey: 'own-secret' }, platform);
    expect(r.creds).toEqual({ accessKeyId: 'own', secretAccessKey: 'own-secret' });
    expect(r.cfg.endpoint).toBeUndefined();
  });

  it('takes keys, endpoint, region and path style from the platform', () => {
    const r = resolveS3Source({ bucket: 'daten', platformCredentials: true }, {}, platform);
    expect(r.creds).toEqual({ accessKeyId: 'PLATFORM_KEY', secretAccessKey: 'platform-secret' });
    expect(r.cfg).toMatchObject({ bucket: 'daten', endpoint: platform.endpoint, region: 'fsn1', forcePathStyle: true });
  });

  it('lets the source override endpoint and region', () => {
    const r = resolveS3Source(
      { bucket: 'daten', platformCredentials: true, endpoint: 'https://nbg1.your-objectstorage.com', region: 'nbg1' },
      {},
      platform,
    );
    expect(r.cfg).toMatchObject({ endpoint: 'https://nbg1.your-objectstorage.com', region: 'nbg1' });
  });

  it('refuses the platform bucket, also with a trailing slash in the endpoint', () => {
    expect(() => resolveS3Source({ bucket: 'yacrag-platform', platformCredentials: true }, {}, platform)).toThrow(
      'Plattform-Bucket',
    );
    expect(() =>
      resolveS3Source(
        { bucket: 'yacrag-platform', platformCredentials: true, endpoint: 'https://FSN1.your-objectstorage.com/' },
        {},
        platform,
      ),
    ).toThrow('Plattform-Bucket');
  });

  it('refuses the platform bucket whatever the endpoint is spelled like', () => {
    for (const endpoint of [
      'https://fsn1.your-objectstorage.com:443',
      'https://fsn1.your-objectstorage.com/.',
      'https://nbg1.your-objectstorage.com',
      'https://s3.eu-central-1.amazonaws.com',
    ]) {
      expect(() =>
        resolveS3Source({ bucket: 'yacrag-platform', platformCredentials: true, endpoint }, {}, platform),
      ).toThrow('Plattform-Bucket');
    }
    expect(() => resolveS3Source({ bucket: 'YACRAG-Platform', platformCredentials: true }, {}, platform)).toThrow(
      'Plattform-Bucket',
    );
  });
});

import { readFileSync } from 'node:fs';

export interface BuildInfo {
  version: string;
  /** Git commit of the image; null when the build had neither SOURCE_COMMIT nor .git. */
  commit: string | null;
  /** When the image was built; null outside an image (development). */
  builtAt: string | null;
  /** When this API process started, i.e. when the deployment went live. */
  startedAt: string;
}

const startedAt = new Date().toISOString();

/** Reads build-info.json next to the bundle (written by scripts/build-info.mjs in the Docker build). */
export function readBuildInfo(file = new URL('./build-info.json', import.meta.url)): BuildInfo {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<BuildInfo>;
    return {
      version: typeof raw.version === 'string' ? raw.version : 'dev',
      commit: typeof raw.commit === 'string' ? raw.commit : null,
      builtAt: typeof raw.builtAt === 'string' ? raw.builtAt : null,
      startedAt,
    };
  } catch {
    return { version: 'dev', commit: null, builtAt: null, startedAt };
  }
}

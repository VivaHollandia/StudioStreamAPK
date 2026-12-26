import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const requireFn = typeof require === 'function' ? require : createRequire(path.join(process.cwd(), 'package.json'));

function isRegularExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      try {
        fs.accessSync(filePath, fs.constants.X_OK);
      } catch {
        // Might be executable once chmodded or inside read-only bundle
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Fast, zero-subprocess existence check for absolute/relative binary paths or commands on PATH.
 * Avoids spawning heavy binaries (ffmpeg, ffprobe, PyInstaller yt-dlp) synchronously at startup.
 */
export function binaryExistsOnDisk(binPath: string): boolean {
  const trimmed = binPath?.trim();
  if (!trimmed) return false;

  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return isRegularExecutableFile(trimmed);
  }

  const isWin = process.platform === 'win32';
  const candidateNames = isWin && !/\.(exe|cmd|bat)$/i.test(trimmed)
    ? [`${trimmed}.exe`, `${trimmed}.cmd`, trimmed]
    : [trimmed];

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'darwin') {
    for (const extra of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']) {
      if (!pathDirs.includes(extra)) pathDirs.push(extra);
    }
  } else if (process.platform === 'linux') {
    for (const extra of ['/usr/local/bin', '/usr/bin', '/bin']) {
      if (!pathDirs.includes(extra)) pathDirs.push(extra);
    }
  }

  for (const dir of pathDirs) {
    for (const name of candidateNames) {
      if (isRegularExecutableFile(path.join(dir, name))) {
        return true;
      }
    }
  }
  return false;
}

function ensureExecutableBit(filePath: string): void {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(filePath, 0o755);
  } catch {
    // Non-fatal on read-only filesystems
  }
}

function resolveStaticPackageBinary(pkg: 'ffmpeg-static' | 'ffprobe-static'): string | null {
  try {
    const loaded = requireFn(pkg) as unknown;
    const candidate =
      pkg === 'ffmpeg-static'
        ? typeof loaded === 'string'
          ? loaded
          : null
        : (loaded as { path?: string } | null)?.path || null;

    if (candidate && isRegularExecutableFile(candidate)) {
      ensureExecutableBit(candidate);
      return candidate;
    }
  } catch {
    // Package may not be installed in minimal environments
  }

  // Fallback direct node_modules lookup for bundled production images
  const directCandidate =
    pkg === 'ffmpeg-static'
      ? path.join(
          process.cwd(),
          'node_modules',
          'ffmpeg-static',
          process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
        )
      : path.join(
          process.cwd(),
          'node_modules',
          'ffprobe-static',
          'bin',
          process.platform === 'win32'
            ? 'win32'
            : process.platform === 'darwin'
              ? 'darwin'
              : 'linux',
          process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'ia32' : 'x64',
          process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
        );

  if (isRegularExecutableFile(directCandidate)) {
    ensureExecutableBit(directCandidate);
    return directCandidate;
  }

  return null;
}

export function resolveMediaBinaryPath(options: {
  name: 'ffmpeg' | 'ffprobe';
  envOverride?: string;
  staticLoader?: () => string | null;
  probe?: (bin: string) => boolean;
}): string {
  const probe = options.probe || binaryExistsOnDisk;
  const envPath = options.envOverride?.trim();
  if (envPath && probe(envPath)) {
    return envPath;
  }
  if (probe(options.name)) {
    return options.name;
  }
  const staticPath = options.staticLoader
    ? options.staticLoader()
    : resolveStaticPackageBinary(options.name === 'ffmpeg' ? 'ffmpeg-static' : 'ffprobe-static');
  if (staticPath) {
    return staticPath;
  }
  return envPath || options.name;
}

let cachedFfmpegBin: { env: string | undefined; resolved: string } | null = null;
let cachedFfprobeBin: { env: string | undefined; resolved: string } | null = null;

export function resolveFfmpegBin(): string {
  const env = process.env.FFMPEG_PATH;
  if (cachedFfmpegBin && cachedFfmpegBin.env === env) {
    return cachedFfmpegBin.resolved;
  }
  const resolved = resolveMediaBinaryPath({
    name: 'ffmpeg',
    envOverride: env,
  });
  cachedFfmpegBin = { env, resolved };
  return resolved;
}

export function resolveFfprobeBin(): string {
  const env = process.env.FFPROBE_PATH;
  if (cachedFfprobeBin && cachedFfprobeBin.env === env) {
    return cachedFfprobeBin.resolved;
  }
  const resolved = resolveMediaBinaryPath({
    name: 'ffprobe',
    envOverride: env,
  });
  cachedFfprobeBin = { env, resolved };
  return resolved;
}

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ENV_CONFIG, TEMP_ROOT_DIR } from '../config.js';
import { MediaAccessError } from './captions.js';

const execFileAsync = promisify(execFile);

export interface AudioChunk {
  index: number;
  filePath: string;
  startMs: number;
  durationMs: number;
}

export interface PreparedAudio {
  workDir: string;
  chunks: AudioChunk[];
  totalDurationSec: number;
}

export function pruneOrphanedTempDirs(maxAgeMs = 2 * 60 * 60 * 1000): void {
  if (!fs.existsSync(TEMP_ROOT_DIR)) return;
  const now = Date.now();
  for (const entry of fs.readdirSync(TEMP_ROOT_DIR)) {
    const full = path.join(TEMP_ROOT_DIR, entry);
    try {
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > maxAgeMs) {
        fs.rmSync(full, { recursive: true, force: true });
      }
    } catch {
      // ignore races
    }
  }
}

export function cleanupTempDir(workDir: string | undefined): void {
  if (!workDir) return;
  try {
    fs.rmSync(workDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
}

async function probeDurationSec(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 15_000 },
    );
    const parsed = Number.parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export async function downloadAndChunkAudio(
  canonicalUrl: string,
  onProgress?: (message: string, progress: number) => void,
): Promise<PreparedAudio> {
  const workDir = path.join(TEMP_ROOT_DIR, `aud-${crypto.randomUUID()}`);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    onProgress?.('Downloading authorized audio stream...', 32);

    const rawTemplate = path.join(workDir, 'source.%(ext)s');
    const cookieArgs =
      process.env.YTDLP_COOKIES_PATH && fs.existsSync(process.env.YTDLP_COOKIES_PATH)
        ? ['--cookies', process.env.YTDLP_COOKIES_PATH]
        : [];
    try {
      await execFileAsync(
        'yt-dlp',
        [
          '--no-playlist',
          '--no-warnings',
          ...cookieArgs,
          '-f',
          'bestaudio/best',
          '-x',
          '--audio-format',
          'mp3',
          '--audio-quality',
          '5',
          '-o',
          rawTemplate,
          canonicalUrl,
        ],
        { timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024 },
      );
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      throw new MediaAccessError(
        'PROCESSING_FAILED',
        'Failed to download audio stream for transcription.',
        e.stderr?.split('\n').find((l) => l.includes('ERROR:')) || e.message,
      );
    }

    const audioFile = fs
      .readdirSync(workDir)
      .map((f) => path.join(workDir, f))
      .find((p) => /\.(mp3|m4a|wav|ogg|webm|opus)$/i.test(p));

    if (!audioFile) {
      throw new MediaAccessError(
        'PROCESSING_FAILED',
        'Audio extraction completed, but no audio file was produced.',
      );
    }

    const totalDurationSec = await probeDurationSec(audioFile);
    if (totalDurationSec > ENV_CONFIG.maxVideoDurationSec) {
      throw new MediaAccessError(
        'DURATION_EXCEEDED',
        `Audio duration (${Math.round(totalDurationSec / 60)} min) exceeds configured limit (${Math.round(ENV_CONFIG.maxVideoDurationSec / 60)} min).`,
      );
    }

    onProgress?.('Preparing speech-optimized audio chunks...', 46);

    const chunkSec = Math.max(60, ENV_CONFIG.audioChunkSeconds);
    const chunkPattern = path.join(workDir, 'chunk_%03d.mp3');

    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        audioFile,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '64k',
        '-f',
        'segment',
        '-segment_time',
        String(chunkSec),
        '-reset_timestamps',
        '1',
        chunkPattern,
      ],
      { timeout: 10 * 60_000 },
    );

    // Delete original source audio right away to save disk space
    try {
      fs.rmSync(audioFile, { force: true });
    } catch {
      // ignore
    }

    const chunkFiles = fs
      .readdirSync(workDir)
      .filter((f) => /^chunk_\d+\.mp3$/.test(f))
      .sort();

    if (chunkFiles.length === 0) {
      throw new MediaAccessError('PROCESSING_FAILED', 'FFmpeg did not generate any audio chunks.');
    }

    const chunks: AudioChunk[] = [];
    let offsetMs = 0;

    for (let i = 0; i < chunkFiles.length; i++) {
      const filePath = path.join(workDir, chunkFiles[i]);
      const durSec = await probeDurationSec(filePath);
      const durationMs = Math.round(durSec * 1000);
      chunks.push({
        index: i,
        filePath,
        startMs: offsetMs,
        durationMs,
      });
      offsetMs += durationMs;
    }

    return {
      workDir,
      chunks,
      totalDurationSec: totalDurationSec || offsetMs / 1000,
    };
  } catch (err) {
    cleanupTempDir(workDir);
    throw err;
  }
}

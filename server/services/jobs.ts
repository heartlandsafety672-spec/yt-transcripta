import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  JobErrorCode,
  JobPhase,
  JobState,
  TranscriptRecord,
  TranslationRecord,
  TranslationStyle,
} from '../../shared/types.js';
import { ENV_CONFIG } from '../config.js';
import { getTranscriptByCacheKey, saveTranscript } from '../db.js';
import { detectAndValidateVideoUrl } from '../platforms/detector.js';
import { cleanupTempDir, downloadAndChunkAudio } from './audio.js';
import { fetchAuthorizedCaptions, inspectMedia, MediaAccessError } from './captions.js';
import { checkSttAvailability, transcribeAudioChunks } from './transcription.js';
import { translateTranscript } from './translation.js';

export interface StartJobInput {
  url: string;
  targetLanguageCode?: string;
  translationStyle?: TranslationStyle;
  audioAuthorized?: boolean;
  preferredCaptionLang?: string;
  bypassCache?: boolean;
}

const jobs = new Map<string, JobState>();
export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(100);

function emitUpdate(job: JobState): void {
  job.updatedAt = new Date().toISOString();
  jobs.set(job.id, { ...job });
  jobEvents.emit(job.id, { ...job });
}

function setPhase(
  job: JobState,
  phase: JobPhase,
  progress: number,
  message: string,
  detail?: string,
): void {
  job.phase = phase;
  job.progress = progress;
  job.message = message;
  job.detail = detail;
  emitUpdate(job);
}

function failJob(
  job: JobState,
  code: JobErrorCode,
  message: string,
  hint?: string,
  canRetryWithAudioPermission = false,
  phase: JobPhase = 'failed',
): void {
  job.phase = phase;
  job.message = message;
  job.error = { code, message, hint, canRetryWithAudioPermission };
  emitUpdate(job);
}

export function getJobState(id: string): JobState | undefined {
  return jobs.get(id);
}

export function createAndRunTranscriptJob(input: StartJobInput): JobState {
  const now = new Date().toISOString();
  const job: JobState = {
    id: crypto.randomUUID(),
    url: input.url.trim(),
    phase: 'queued',
    progress: 2,
    message: 'Queued for processing...',
    createdAt: now,
    updatedAt: now,
  };
  jobs.set(job.id, job);

  // Prune completed/failed jobs older than 2 hours
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, existing] of jobs.entries()) {
    if (Date.parse(existing.updatedAt) < cutoff) {
      jobs.delete(id);
    }
  }

  void runJobPipeline(job, input);
  return job;
}

function shouldTranslate(
  transcript: TranscriptRecord,
  targetLanguageCode?: string,
): boolean {
  if (!targetLanguageCode || targetLanguageCode === 'original') return false;
  const normTarget = targetLanguageCode.trim().toLowerCase();
  const normOrig = transcript.originalLanguageCode.trim().toLowerCase();
  if (normTarget === 'hinglish' || normTarget === 'hi-conv') return true;
  return normTarget !== normOrig;
}

async function runJobPipeline(job: JobState, input: StartJobInput): Promise<void> {
  let audioWorkDir: string | undefined;

  try {
    setPhase(job, 'validating', 8, 'Validating video URL and detecting platform...');
    const detected = detectAndValidateVideoUrl(input.url);
    if (!detected.valid) {
      failJob(job, 'INVALID_URL', detected.reason);
      return;
    }

    // Fast path: check cached transcript
    let transcript: TranscriptRecord | null = !input.bypassCache
      ? getTranscriptByCacheKey(detected.cacheKey)
      : null;

    if (transcript) {
      job.transcript = transcript;
      setPhase(
        job,
        'extracting_captions',
        75,
        `Loaded cached ${transcript.platformLabel} transcript (${transcript.originalLanguageName}).`,
      );
    } else {
      setPhase(
        job,
        'inspecting_media',
        18,
        `Inspecting ${detected.platformLabel} metadata and caption availability...`,
      );
      const inspection = await inspectMedia(detected);
      job.inspection = inspection;
      emitUpdate(job);

      if (
        inspection.durationSec &&
        inspection.durationSec > ENV_CONFIG.maxVideoDurationSec
      ) {
        failJob(
          job,
          'DURATION_EXCEEDED',
          `Video duration (${Math.round(inspection.durationSec / 60)} min) exceeds the configured limit (${Math.round(ENV_CONFIG.maxVideoDurationSec / 60)} min).`,
        );
        return;
      }

      if (inspection.hasManualCaptions || inspection.hasAutoCaptions) {
        setPhase(
          job,
          'extracting_captions',
          42,
          inspection.hasManualCaptions
            ? 'Retrieving authorized creator captions...'
            : 'Retrieving auto-generated platform captions...',
        );
        transcript = await fetchAuthorizedCaptions(
          detected,
          inspection,
          input.preferredCaptionLang,
        );
      }

      // Fallback to authorized audio transcription if captions unavailable
      if (!transcript) {
        const sttCheck = checkSttAvailability();
        if (!input.audioAuthorized) {
          if (sttCheck.available) {
            failJob(
              job,
              'AUDIO_PERMISSION_REQUIRED',
              'No captions are available for this video.',
              'If you are authorized to process this audio, confirm permission below to run Speech-to-Text transcription.',
              true,
              'awaiting_audio_permission',
            );
          } else {
            failJob(
              job,
              'CAPTIONS_UNAVAILABLE',
              'No captions are available for this video, and audio transcription is currently unavailable.',
              sttCheck.reason,
              false,
            );
          }
          return;
        }

        if (!sttCheck.available) {
          failJob(
            job,
            'STT_UNAVAILABLE',
            'Audio transcription cannot proceed.',
            sttCheck.reason,
            false,
          );
          return;
        }

        setPhase(job, 'downloading_audio', 28, 'Downloading authorized audio stream...');
        const prepared = await downloadAndChunkAudio(detected.canonicalUrl, (msg, pct) => {
          const phase: JobPhase = pct >= 45 ? 'chunking_audio' : 'downloading_audio';
          setPhase(job, phase, pct, msg);
        });
        audioWorkDir = prepared.workDir;

        setPhase(
          job,
          'transcribing_audio',
          52,
          `Transcribing ${prepared.chunks.length} audio chunk(s)...`,
        );
        transcript = await transcribeAudioChunks(
          detected,
          inspection,
          prepared.chunks,
          (msg, pct) => setPhase(job, 'transcribing_audio', pct, msg),
        );
      }

      saveTranscript(transcript, detected.cacheKey);
      job.transcript = transcript;
      emitUpdate(job);
    }

    // Optional translation step
    let translation: TranslationRecord | undefined;
    if (shouldTranslate(transcript, input.targetLanguageCode)) {
      setPhase(
        job,
        'translating',
        84,
        `Translating transcript into ${input.targetLanguageCode}...`,
      );
      try {
        translation = await translateTranscript(transcript, {
          targetLanguageCode: input.targetLanguageCode!,
          style: input.translationStyle,
          onProgress: (msg, pct) => setPhase(job, 'translating', pct, msg),
        });
        job.translation = translation;
      } catch (err) {
        const msg =
          err instanceof MediaAccessError
            ? `${err.message}${err.hint ? ` (${err.hint})` : ''}`
            : (err as Error).message;
        // Preserve extracted transcript even if translation provider failed!
        job.error = {
          code: 'LLM_UNAVAILABLE',
          message: `Transcript extracted, but translation failed: ${msg}`,
          hint: 'Configure a working LLM provider in Settings and click "Translate again".',
        };
        setPhase(job, 'completed', 100, 'Transcript ready (translation needs LLM configuration).');
        return;
      }
    }

    setPhase(job, 'completed', 100, 'Transcript ready.');
  } catch (err) {
    if (err instanceof MediaAccessError) {
      failJob(job, err.code, err.message, err.hint);
    } else {
      failJob(
        job,
        'PROCESSING_FAILED',
        (err as Error).message || 'Unexpected error while processing video.',
      );
    }
  } finally {
    cleanupTempDir(audioWorkDir);
  }
}

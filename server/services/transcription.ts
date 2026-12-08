import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  LanguageOption,
  TranscriptRecord,
  TranscriptSegment,
  VideoInspection,
} from '../../shared/types.js';
import { getInternalProviderSettings } from '../db.js';
import type { DetectedUrl } from '../platforms/detector.js';
import type { AudioChunk } from './audio.js';
import { MediaAccessError } from './captions.js';
import { resolveLanguageName } from './languages.js';
import { buildParagraphsFromSegments, countWords } from './textUtils.js';

export function checkSttAvailability(): { available: boolean; reason?: string } {
  const { stt } = getInternalProviderSettings();
  if (!stt.baseUrl) {
    return {
      available: false,
      reason: 'No Speech-to-Text provider endpoint is configured in Settings.',
    };
  }
  const isLocal =
    stt.baseUrl.includes('127.0.0.1') ||
    stt.baseUrl.includes('localhost') ||
    stt.baseUrl.includes('0.0.0.0');

  if (!stt.apiKey && !isLocal) {
    return {
      available: false,
      reason: `Audio transcription requires an API key for ${stt.provider} (${stt.baseUrl}), or a local Whisper-compatible server.`,
    };
  }
  return { available: true };
}

export async function discoverSttCapabilities(): Promise<{
  reachable: boolean;
  models: string[];
  languages: LanguageOption[];
  error?: string;
}> {
  const { stt } = getInternalProviderSettings();
  const availability = checkSttAvailability();
  if (!availability.available) {
    return { reachable: false, models: [], languages: [], error: availability.reason };
  }

  try {
    if (stt.provider === 'openai-compatible' || stt.provider === 'groq') {
      const headers: Record<string, string> = {};
      if (stt.apiKey) headers.Authorization = `Bearer ${stt.apiKey}`;
      const res = await fetch(`${stt.baseUrl}/models`, {
        headers,
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        return {
          reachable: false,
          models: [stt.model].filter(Boolean),
          languages: [],
          error: `HTTP ${res.status} from ${stt.baseUrl}/models`,
        };
      }
      const data = (await res.json()) as { data?: Array<{ id: string }> };
      const allModels = (data.data || []).map((m) => m.id);
      const sttModels = allModels.filter((id) => /whisper|stt|transcrib|audio/i.test(id));
      return {
        reachable: true,
        models: sttModels.length > 0 ? sttModels : allModels.slice(0, 20),
        languages: [],
      };
    }

    return {
      reachable: true,
      models: [stt.model].filter(Boolean),
      languages: [],
    };
  } catch (err) {
    return {
      reachable: false,
      models: [stt.model].filter(Boolean),
      languages: [],
      error: (err as Error).message,
    };
  }
}

interface ChunkTranscript {
  languageCode?: string;
  segments: TranscriptSegment[];
}

async function transcribeChunkOpenAiCompatible(
  chunk: AudioChunk,
  baseUrl: string,
  apiKey: string,
  model: string,
): Promise<ChunkTranscript> {
  const buffer = fs.readFileSync(chunk.filePath);
  const blob = new Blob([buffer], { type: 'audio/mpeg' });

  const buildForm = (responseFormat: string) => {
    const form = new FormData();
    form.append('file', blob, path.basename(chunk.filePath));
    form.append('model', model || 'whisper-1');
    form.append('response_format', responseFormat);
    if (responseFormat === 'verbose_json') {
      form.append('timestamp_granularities[]', 'segment');
    }
    return form;
  };

  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers,
    body: buildForm('verbose_json'),
    signal: AbortSignal.timeout(180_000),
  });

  if (res.status === 400 || res.status === 422) {
    // Fallback for custom Whisper servers that only support json
    res = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers,
      body: buildForm('json'),
      signal: AbortSignal.timeout(180_000),
    });
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new MediaAccessError(
      'STT_UNAVAILABLE',
      `Transcription API returned HTTP ${res.status}.`,
      body.slice(0, 300),
    );
  }

  const data = (await res.json()) as {
    text?: string;
    language?: string;
    segments?: Array<{ start?: number; end?: number; text?: string }>;
  };

  const segments: TranscriptSegment[] = [];
  if (Array.isArray(data.segments) && data.segments.length > 0) {
    for (const seg of data.segments) {
      const text = (seg.text || '').trim();
      if (!text) continue;
      segments.push({
        index: 0,
        startMs: chunk.startMs + Math.round((seg.start || 0) * 1000),
        endMs: chunk.startMs + Math.round((seg.end || seg.start || 0) * 1000),
        text,
      });
    }
  } else if (data.text && data.text.trim()) {
    segments.push({
      index: 0,
      startMs: chunk.startMs,
      endMs: chunk.startMs + chunk.durationMs,
      text: data.text.trim(),
    });
  }

  return {
    languageCode: data.language,
    segments,
  };
}

async function transcribeChunkDeepgram(
  chunk: AudioChunk,
  baseUrl: string,
  apiKey: string,
  model: string,
): Promise<ChunkTranscript> {
  const buffer = fs.readFileSync(chunk.filePath);
  const url = new URL(`${baseUrl}/listen`);
  url.searchParams.set('model', model || 'nova-2');
  url.searchParams.set('smart_format', 'true');
  url.searchParams.set('utterances', 'true');
  url.searchParams.set('diarize', 'true');
  url.searchParams.set('detect_language', 'true');

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Token ${apiKey}`,
      'Content-Type': 'audio/mpeg',
    },
    body: buffer,
    signal: AbortSignal.timeout(180_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new MediaAccessError(
      'STT_UNAVAILABLE',
      `Deepgram returned HTTP ${res.status}.`,
      body.slice(0, 300),
    );
  }

  const data = (await res.json()) as {
    results?: {
      channels?: Array<{
        detected_language?: string;
        alternatives?: Array<{ transcript?: string }>;
      }>;
      utterances?: Array<{
        start: number;
        end: number;
        transcript: string;
        speaker?: number;
      }>;
    };
  };

  const lang = data.results?.channels?.[0]?.detected_language;
  const utterances = data.results?.utterances || [];
  const segments: TranscriptSegment[] = [];

  if (utterances.length > 0) {
    for (const utt of utterances) {
      const text = (utt.transcript || '').trim();
      if (!text) continue;
      segments.push({
        index: 0,
        startMs: chunk.startMs + Math.round(utt.start * 1000),
        endMs: chunk.startMs + Math.round(utt.end * 1000),
        text,
        speaker: utt.speaker !== undefined ? `Speaker ${utt.speaker + 1}` : undefined,
      });
    }
  } else {
    const transcript = data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim();
    if (transcript) {
      segments.push({
        index: 0,
        startMs: chunk.startMs,
        endMs: chunk.startMs + chunk.durationMs,
        text: transcript,
      });
    }
  }

  return { languageCode: lang, segments };
}

async function transcribeChunkAssemblyAi(
  chunk: AudioChunk,
  baseUrl: string,
  apiKey: string,
): Promise<ChunkTranscript> {
  const buffer = fs.readFileSync(chunk.filePath);
  const uploadRes = await fetch(`${baseUrl}/upload`, {
    method: 'POST',
    headers: {
      Authorization: apiKey,
      'Content-Type': 'application/octet-stream',
    },
    body: buffer,
    signal: AbortSignal.timeout(120_000),
  });

  if (!uploadRes.ok) {
    throw new MediaAccessError('STT_UNAVAILABLE', `AssemblyAI upload failed (HTTP ${uploadRes.status}).`);
  }
  const { upload_url } = (await uploadRes.json()) as { upload_url: string };

  const createRes = await fetch(`${baseUrl}/transcript`, {
    method: 'POST',
    headers: {
      Authorization: apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      audio_url: upload_url,
      language_detection: true,
      speaker_labels: true,
    }),
  });
  if (!createRes.ok) {
    throw new MediaAccessError('STT_UNAVAILABLE', `AssemblyAI job creation failed (HTTP ${createRes.status}).`);
  }
  const created = (await createRes.json()) as { id: string };

  for (let attempt = 0; attempt < 120; attempt++) {
    await new Promise((r) => setTimeout(r, 2500));
    const pollRes = await fetch(`${baseUrl}/transcript/${created.id}`, {
      headers: { Authorization: apiKey },
    });
    if (!pollRes.ok) continue;
    const status = (await pollRes.json()) as {
      status: string;
      error?: string;
      text?: string;
      language_code?: string;
      utterances?: Array<{ start: number; end: number; text: string; speaker?: string }>;
    };

    if (status.status === 'error') {
      throw new MediaAccessError('STT_UNAVAILABLE', status.error || 'AssemblyAI transcription failed.');
    }
    if (status.status === 'completed') {
      const segments: TranscriptSegment[] = [];
      if (status.utterances && status.utterances.length > 0) {
        for (const utt of status.utterances) {
          if (!utt.text?.trim()) continue;
          segments.push({
            index: 0,
            startMs: chunk.startMs + utt.start,
            endMs: chunk.startMs + utt.end,
            text: utt.text.trim(),
            speaker: utt.speaker ? `Speaker ${utt.speaker}` : undefined,
          });
        }
      } else if (status.text?.trim()) {
        segments.push({
          index: 0,
          startMs: chunk.startMs,
          endMs: chunk.startMs + chunk.durationMs,
          text: status.text.trim(),
        });
      }
      return { languageCode: status.language_code, segments };
    }
  }

  throw new MediaAccessError('STT_UNAVAILABLE', 'AssemblyAI transcription timed out.');
}

export async function transcribeAudioChunks(
  detected: DetectedUrl,
  inspection: VideoInspection,
  chunks: AudioChunk[],
  onProgress?: (message: string, progress: number) => void,
): Promise<TranscriptRecord> {
  const availability = checkSttAvailability();
  if (!availability.available) {
    throw new MediaAccessError('STT_UNAVAILABLE', availability.reason!);
  }

  const { stt } = getInternalProviderSettings();
  const allSegments: TranscriptSegment[] = [];
  let detectedLang = inspection.originalLanguageHint || 'und';

  for (let i = 0; i < chunks.length; i++) {
    const pct = 52 + Math.round(((i + 1) / chunks.length) * 32);
    onProgress?.(`Transcribing audio chunk ${i + 1} of ${chunks.length} via ${stt.provider}...`, pct);

    let result: ChunkTranscript;
    if (stt.provider === 'deepgram') {
      result = await transcribeChunkDeepgram(chunks[i], stt.baseUrl, stt.apiKey, stt.model);
    } else if (stt.provider === 'assemblyai') {
      result = await transcribeChunkAssemblyAi(chunks[i], stt.baseUrl, stt.apiKey);
    } else {
      result = await transcribeChunkOpenAiCompatible(
        chunks[i],
        stt.baseUrl,
        stt.apiKey,
        stt.model,
      );
    }

    if (result.languageCode && detectedLang === 'und') {
      detectedLang = result.languageCode;
    }
    allSegments.push(...result.segments);
  }

  const indexedSegments: TranscriptSegment[] = allSegments.map((s, idx) => ({
    ...s,
    index: idx,
  }));

  if (indexedSegments.length === 0) {
    throw new MediaAccessError(
      'PROCESSING_FAILED',
      'No recognizable speech was detected in the audio stream.',
    );
  }

  const paragraphs = buildParagraphsFromSegments(indexedSegments);
  const fullText = paragraphs.join('\n\n');

  return {
    id: crypto.randomUUID(),
    canonicalUrl: detected.canonicalUrl,
    platform: detected.platform,
    platformLabel: detected.platformLabel,
    videoId: inspection.videoId,
    title: inspection.title,
    uploader: inspection.uploader,
    durationSec: inspection.durationSec,
    sourceKind: 'audio_stt',
    sourceProvider: `${stt.provider} (${stt.model})`,
    originalLanguageCode: detectedLang,
    originalLanguageName: detectedLang === 'und' ? 'Auto-Detected' : resolveLanguageName(detectedLang),
    segments: indexedSegments,
    paragraphs,
    fullText,
    wordCount: countWords(fullText),
    createdAt: new Date().toISOString(),
  };
}

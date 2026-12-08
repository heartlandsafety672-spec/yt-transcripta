import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DATA_DIR,
  decryptSecret,
  encryptSecret,
  ENV_CONFIG,
  getDefaultProviderSettings,
  maskApiKey,
  type InternalProviderSettings,
} from './config.js';
import type {
  PublicProviderSettings,
  StudyArtifact,
  TranscriptRecord,
  TranslationRecord,
  TranslationStyle,
  UpdateProviderSettingsPayload,
} from '../shared/types.js';

const DB_PATH = path.join(DATA_DIR, 'transcripta.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transcripts (
    id TEXT PRIMARY KEY,
    cache_key TEXT NOT NULL UNIQUE,
    canonical_url TEXT NOT NULL,
    platform TEXT NOT NULL,
    platform_label TEXT NOT NULL,
    video_id TEXT NOT NULL,
    title TEXT NOT NULL,
    uploader TEXT,
    duration_sec REAL,
    source_kind TEXT NOT NULL,
    source_provider TEXT NOT NULL,
    original_language_code TEXT NOT NULL,
    original_language_name TEXT NOT NULL,
    segments_json TEXT NOT NULL,
    paragraphs_json TEXT NOT NULL,
    full_text TEXT NOT NULL,
    word_count INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS translations (
    id TEXT PRIMARY KEY,
    transcript_id TEXT NOT NULL,
    target_language_code TEXT NOT NULL,
    target_language_name TEXT NOT NULL,
    style TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    segments_json TEXT NOT NULL,
    paragraphs_json TEXT NOT NULL,
    full_text TEXT NOT NULL,
    word_count INTEGER NOT NULL,
    chunks_processed INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(transcript_id, target_language_code, style, model)
  );

  CREATE TABLE IF NOT EXISTS study_artifacts (
    cache_key TEXT PRIMARY KEY,
    transcript_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    language_name TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS rate_limits (
    bucket TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (bucket, window_start)
  );
`);

export function getInternalProviderSettings(): InternalProviderSettings {
  const defaults = getDefaultProviderSettings();
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get('providers') as { value: string } | undefined;

  if (!row) return defaults;

  try {
    const parsed = JSON.parse(row.value) as {
      stt?: { provider?: string; baseUrl?: string; model?: string; apiKeyEnc?: string };
      llm?: { provider?: string; baseUrl?: string; model?: string; apiKeyEnc?: string };
    };
    return {
      stt: {
        provider: (parsed.stt?.provider as InternalProviderSettings['stt']['provider']) || defaults.stt.provider,
        baseUrl: parsed.stt?.baseUrl || defaults.stt.baseUrl,
        model: parsed.stt?.model || defaults.stt.model,
        apiKey: parsed.stt?.apiKeyEnc ? decryptSecret(parsed.stt.apiKeyEnc) : defaults.stt.apiKey,
      },
      llm: {
        provider: (parsed.llm?.provider as InternalProviderSettings['llm']['provider']) || defaults.llm.provider,
        baseUrl: parsed.llm?.baseUrl || defaults.llm.baseUrl,
        model: parsed.llm?.model || defaults.llm.model,
        apiKey: parsed.llm?.apiKeyEnc ? decryptSecret(parsed.llm.apiKeyEnc) : defaults.llm.apiKey,
      },
    };
  } catch {
    return defaults;
  }
}

export function getPublicProviderSettings(): PublicProviderSettings {
  const current = getInternalProviderSettings();
  return {
    adminProtected: Boolean(ENV_CONFIG.adminToken),
    stt: {
      provider: current.stt.provider,
      baseUrl: current.stt.baseUrl,
      model: current.stt.model,
      hasApiKey: Boolean(current.stt.apiKey),
      apiKeyMasked: maskApiKey(current.stt.apiKey),
    },
    llm: {
      provider: current.llm.provider,
      baseUrl: current.llm.baseUrl,
      model: current.llm.model,
      hasApiKey: Boolean(current.llm.apiKey),
      apiKeyMasked: maskApiKey(current.llm.apiKey),
    },
    limits: {
      maxVideoDurationSec: ENV_CONFIG.maxVideoDurationSec,
      audioChunkSeconds: ENV_CONFIG.audioChunkSeconds,
      rateLimitJobsPerHour: ENV_CONFIG.rateLimitJobsPerHour,
      rateLimitAiPerHour: ENV_CONFIG.rateLimitAiPerHour,
    },
  };
}

export function updateProviderSettings(payload: UpdateProviderSettingsPayload): PublicProviderSettings {
  const current = getInternalProviderSettings();
  const nextSttKey = payload.stt?.clearApiKey
    ? ''
    : payload.stt?.apiKey !== undefined && payload.stt.apiKey.trim() !== ''
      ? payload.stt.apiKey.trim()
      : current.stt.apiKey;

  const nextLlmKey = payload.llm?.clearApiKey
    ? ''
    : payload.llm?.apiKey !== undefined && payload.llm.apiKey.trim() !== ''
      ? payload.llm.apiKey.trim()
      : current.llm.apiKey;

  const stored = {
    stt: {
      provider: payload.stt?.provider ?? current.stt.provider,
      baseUrl: (payload.stt?.baseUrl ?? current.stt.baseUrl).trim().replace(/\/+$/, ''),
      model: (payload.stt?.model ?? current.stt.model).trim(),
      apiKeyEnc: nextSttKey ? encryptSecret(nextSttKey) : '',
    },
    llm: {
      provider: payload.llm?.provider ?? current.llm.provider,
      baseUrl: (payload.llm?.baseUrl ?? current.llm.baseUrl).trim().replace(/\/+$/, ''),
      model: (payload.llm?.model ?? current.llm.model).trim(),
      apiKeyEnc: nextLlmKey ? encryptSecret(nextLlmKey) : '',
    },
  };

  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run('providers', JSON.stringify(stored), new Date().toISOString());

  return getPublicProviderSettings();
}

export function saveTranscript(record: TranscriptRecord, cacheKey: string): void {
  db.prepare(
    `INSERT INTO transcripts (
      id, cache_key, canonical_url, platform, platform_label, video_id, title, uploader,
      duration_sec, source_kind, source_provider, original_language_code, original_language_name,
      segments_json, paragraphs_json, full_text, word_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      title = excluded.title,
      uploader = excluded.uploader,
      duration_sec = excluded.duration_sec,
      source_kind = excluded.source_kind,
      source_provider = excluded.source_provider,
      original_language_code = excluded.original_language_code,
      original_language_name = excluded.original_language_name,
      segments_json = excluded.segments_json,
      paragraphs_json = excluded.paragraphs_json,
      full_text = excluded.full_text,
      word_count = excluded.word_count`,
  ).run(
    record.id,
    cacheKey,
    record.canonicalUrl,
    record.platform,
    record.platformLabel,
    record.videoId,
    record.title,
    record.uploader ?? null,
    record.durationSec ?? null,
    record.sourceKind,
    record.sourceProvider,
    record.originalLanguageCode,
    record.originalLanguageName,
    JSON.stringify(record.segments),
    JSON.stringify(record.paragraphs),
    record.fullText,
    record.wordCount,
    record.createdAt,
  );
}

function rowToTranscript(row: Record<string, unknown>, cached = true): TranscriptRecord {
  return {
    id: String(row.id),
    canonicalUrl: String(row.canonical_url),
    platform: row.platform as TranscriptRecord['platform'],
    platformLabel: String(row.platform_label),
    videoId: String(row.video_id),
    title: String(row.title),
    uploader: row.uploader ? String(row.uploader) : undefined,
    durationSec: typeof row.duration_sec === 'number' ? row.duration_sec : undefined,
    sourceKind: row.source_kind as TranscriptRecord['sourceKind'],
    sourceProvider: String(row.source_provider),
    originalLanguageCode: String(row.original_language_code),
    originalLanguageName: String(row.original_language_name),
    segments: JSON.parse(String(row.segments_json)),
    paragraphs: JSON.parse(String(row.paragraphs_json)),
    fullText: String(row.full_text),
    wordCount: Number(row.word_count),
    createdAt: String(row.created_at),
    cached,
  };
}

export function getTranscriptByCacheKey(cacheKey: string): TranscriptRecord | null {
  const row = db
    .prepare('SELECT * FROM transcripts WHERE cache_key = ?')
    .get(cacheKey) as Record<string, unknown> | undefined;
  return row ? rowToTranscript(row, true) : null;
}

export function getTranscriptById(id: string): TranscriptRecord | null {
  const row = db
    .prepare('SELECT * FROM transcripts WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? rowToTranscript(row, true) : null;
}

export function listRecentTranscripts(limit = 15): Array<Pick<TranscriptRecord, 'id' | 'title' | 'platform' | 'platformLabel' | 'originalLanguageName' | 'wordCount' | 'durationSec' | 'createdAt' | 'canonicalUrl'>> {
  const rows = db
    .prepare(
      `SELECT id, title, platform, platform_label, original_language_name, word_count, duration_sec, created_at, canonical_url
       FROM transcripts ORDER BY created_at DESC LIMIT ?`,
    )
    .all(limit) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.title),
    platform: r.platform as TranscriptRecord['platform'],
    platformLabel: String(r.platform_label),
    originalLanguageName: String(r.original_language_name),
    wordCount: Number(r.word_count),
    durationSec: typeof r.duration_sec === 'number' ? r.duration_sec : undefined,
    createdAt: String(r.created_at),
    canonicalUrl: String(r.canonical_url),
  }));
}

export function saveTranslation(record: TranslationRecord): void {
  db.prepare(
    `INSERT INTO translations (
      id, transcript_id, target_language_code, target_language_name, style, provider, model,
      segments_json, paragraphs_json, full_text, word_count, chunks_processed, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(transcript_id, target_language_code, style, model) DO UPDATE SET
      id = excluded.id,
      provider = excluded.provider,
      segments_json = excluded.segments_json,
      paragraphs_json = excluded.paragraphs_json,
      full_text = excluded.full_text,
      word_count = excluded.word_count,
      chunks_processed = excluded.chunks_processed,
      created_at = excluded.created_at`,
  ).run(
    record.id,
    record.transcriptId,
    record.targetLanguageCode,
    record.targetLanguageName,
    record.style,
    record.provider,
    record.model,
    JSON.stringify(record.segments),
    JSON.stringify(record.paragraphs),
    record.fullText,
    record.wordCount,
    record.chunksProcessed,
    record.createdAt,
  );
}

export function getCachedTranslation(
  transcriptId: string,
  targetLanguageCode: string,
  style: TranslationStyle,
  model: string,
): TranslationRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM translations
       WHERE transcript_id = ? AND target_language_code = ? AND style = ? AND model = ?`,
    )
    .get(transcriptId, targetLanguageCode, style, model) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    transcriptId: String(row.transcript_id),
    targetLanguageCode: String(row.target_language_code),
    targetLanguageName: String(row.target_language_name),
    style: row.style as TranslationStyle,
    provider: String(row.provider),
    model: String(row.model),
    segments: JSON.parse(String(row.segments_json)),
    paragraphs: JSON.parse(String(row.paragraphs_json)),
    fullText: String(row.full_text),
    wordCount: Number(row.word_count),
    chunksProcessed: Number(row.chunks_processed),
    createdAt: String(row.created_at),
    cached: true,
  };
}

export function saveStudyArtifact(artifact: StudyArtifact): void {
  const cacheKey = `${artifact.transcriptId}:${artifact.kind}:${artifact.languageName.toLowerCase()}`;
  db.prepare(
    `INSERT INTO study_artifacts (cache_key, transcript_id, kind, language_name, provider, model, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       provider = excluded.provider,
       model = excluded.model,
       payload_json = excluded.payload_json,
       created_at = excluded.created_at`,
  ).run(
    cacheKey,
    artifact.transcriptId,
    artifact.kind,
    artifact.languageName,
    artifact.provider,
    artifact.model,
    JSON.stringify(artifact),
    artifact.createdAt,
  );
}

export function getCachedStudyArtifact(
  transcriptId: string,
  kind: StudyArtifact['kind'],
  languageName: string,
): StudyArtifact | null {
  const cacheKey = `${transcriptId}:${kind}:${languageName.toLowerCase()}`;
  const row = db
    .prepare('SELECT payload_json FROM study_artifacts WHERE cache_key = ?')
    .get(cacheKey) as { payload_json: string } | undefined;
  if (!row) return null;
  return JSON.parse(row.payload_json) as StudyArtifact;
}

export function checkAndIncrementRateLimit(
  bucket: string,
  limitPerHour: number,
): { allowed: boolean; remaining: number; resetAtSec: number } {
  const nowSec = Math.floor(Date.now() / 1000);
  const windowStart = nowSec - (nowSec % 3600);
  const resetAtSec = windowStart + 3600;

  db.prepare('DELETE FROM rate_limits WHERE window_start < ?').run(windowStart - 3600);

  const row = db
    .prepare('SELECT count FROM rate_limits WHERE bucket = ? AND window_start = ?')
    .get(bucket, windowStart) as { count: number } | undefined;

  const currentCount = row?.count ?? 0;
  if (currentCount >= limitPerHour) {
    return { allowed: false, remaining: 0, resetAtSec };
  }

  db.prepare(
    `INSERT INTO rate_limits (bucket, window_start, count)
     VALUES (?, ?, 1)
     ON CONFLICT(bucket, window_start) DO UPDATE SET count = count + 1`,
  ).run(bucket, windowStart);

  return {
    allowed: true,
    remaining: Math.max(0, limitPerHour - (currentCount + 1)),
    resetAtSec,
  };
}

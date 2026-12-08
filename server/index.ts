import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type {
  ExportPayload,
} from './services/exporters.js';
import type {
  StudyArtifact,
  TranslationStyle,
  UpdateProviderSettingsPayload,
} from '../shared/types.js';
import { ENV_CONFIG, LLM_PRESETS, ROOT_DIR, STT_PRESETS } from './config.js';
import {
  checkAndIncrementRateLimit,
  getPublicProviderSettings,
  getTranscriptById,
  listRecentTranscripts,
  updateProviderSettings,
} from './db.js';
import { detectAndValidateVideoUrl } from './platforms/detector.js';
import { pruneOrphanedTempDirs } from './services/audio.js';
import { inspectMedia, MediaAccessError } from './services/captions.js';
import {
  generatePdfBuffer,
  generateSrtExport,
  generateTxtExport,
  generateVttExport,
} from './services/exporters.js';
import { createAndRunTranscriptJob, getJobState, jobEvents } from './services/jobs.js';
import { buildDynamicLanguageList } from './services/languages.js';
import { discoverLlmCapabilities } from './services/llm.js';
import { generateStudyArtifact } from './services/study.js';
import { discoverSttCapabilities } from './services/transcription.js';
import { translateTranscript } from './services/translation.js';

pruneOrphanedTempDirs();

const app = express();
app.set('trust proxy', 1);
app.use(
  helmet({
    contentSecurityPolicy: false,
  }),
);
app.use(cors());
app.use(express.json({ limit: '5mb' }));

function resolveRequestBaseUrl(req: express.Request): string {
  if (ENV_CONFIG.publicBaseUrl) return ENV_CONFIG.publicBaseUrl;
  const proto = req.headers['x-forwarded-proto']?.toString().split(',')[0] || req.protocol || 'https';
  const host = req.get('host') || `127.0.0.1:${ENV_CONFIG.port}`;
  return `${proto}://${host}`;
}

function isAuthorizedAdmin(req: express.Request): boolean {
  if (!ENV_CONFIG.adminToken) return true;
  const headerToken =
    req.headers['x-admin-token']?.toString() ||
    req.headers.authorization?.replace(/^Bearer\s+/i, '') ||
    '';
  const expected = Buffer.from(ENV_CONFIG.adminToken, 'utf8');
  const actual = Buffer.from(headerToken, 'utf8');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

app.get('/robots.txt', (req, res) => {
  const baseUrl = resolveRequestBaseUrl(req);
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${baseUrl}/sitemap.xml\n`,
  );
});

app.get('/sitemap.xml', (req, res) => {
  const baseUrl = resolveRequestBaseUrl(req);
  const today = new Date().toISOString().slice(0, 10);
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${baseUrl}/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`);
});

function clientKey(req: express.Request): string {
  return req.ip || 'local';
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'yt-transcripta', timestamp: new Date().toISOString() });
});

app.get('/api/languages', async (_req, res) => {
  try {
    const sttCaps = await discoverSttCapabilities().catch(() => ({ languages: [] }));
    const languages = buildDynamicLanguageList({
      providerLanguages: sttCaps.languages,
    });
    res.json({ languages });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/providers', (_req, res) => {
  res.json({
    settings: getPublicProviderSettings(),
    presets: {
      stt: STT_PRESETS,
      llm: LLM_PRESETS,
    },
  });
});

app.put('/api/providers', (req, res) => {
  if (!isAuthorizedAdmin(req)) {
    res.status(401).json({
      error: 'Admin token required to update provider settings on a public deployment.',
    });
    return;
  }
  const payload = req.body as UpdateProviderSettingsPayload;
  const updated = updateProviderSettings(payload || {});
  res.json({ settings: updated });
});

app.get('/api/providers/models', async (req, res) => {
  const kind = String(req.query.kind || 'llm');
  if (kind === 'stt') {
    const stt = await discoverSttCapabilities();
    res.json({
      provider: getPublicProviderSettings().stt.provider,
      models: stt.models,
      languages: stt.languages,
      reachable: stt.reachable,
      error: stt.error,
    });
    return;
  }

  const llm = await discoverLlmCapabilities();
  res.json({
    provider: getPublicProviderSettings().llm.provider,
    models: llm.models,
    languages: [],
    reachable: llm.reachable,
    error: llm.error,
  });
});

app.post('/api/inspect', async (req, res) => {
  const url = String(req.body?.url || '');
  const detected = detectAndValidateVideoUrl(url);
  if (!detected.valid) {
    res.status(400).json({ code: 'INVALID_URL', error: detected.reason });
    return;
  }

  try {
    const inspection = await inspectMedia(detected);
    res.json({
      inspection,
      languages: buildDynamicLanguageList({ captionTracks: inspection.availableCaptions }),
    });
  } catch (err) {
    if (err instanceof MediaAccessError) {
      res.status(422).json({ code: err.code, error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ code: 'PROCESSING_FAILED', error: (err as Error).message });
  }
});

app.post('/api/jobs/transcript', (req, res) => {
  const limit = checkAndIncrementRateLimit(
    `jobs:${clientKey(req)}`,
    ENV_CONFIG.rateLimitJobsPerHour,
  );
  if (!limit.allowed) {
    res.status(429).json({
      code: 'RATE_LIMITED',
      error: 'Hourly transcription job limit reached. Please wait before starting more jobs.',
      resetAtSec: limit.resetAtSec,
    });
    return;
  }

  const body = req.body as {
    url?: string;
    targetLanguageCode?: string;
    translationStyle?: TranslationStyle;
    audioAuthorized?: boolean;
    preferredCaptionLang?: string;
    bypassCache?: boolean;
  };

  if (!body?.url || typeof body.url !== 'string') {
    res.status(400).json({ code: 'INVALID_URL', error: 'A video URL is required.' });
    return;
  }

  const job = createAndRunTranscriptJob({
    url: body.url,
    targetLanguageCode: body.targetLanguageCode,
    translationStyle: body.translationStyle,
    audioAuthorized: Boolean(body.audioAuthorized),
    preferredCaptionLang: body.preferredCaptionLang,
    bypassCache: Boolean(body.bypassCache),
  });

  res.status(202).json({ job });
});

app.get('/api/jobs/:id', (req, res) => {
  const job = getJobState(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json({ job });
});

app.get('/api/jobs/:id/events', (req, res) => {
  const job = getJobState(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (state: unknown) => {
    res.write(`data: ${JSON.stringify(state)}\n\n`);
  };

  send(job);

  if (job.phase === 'completed' || job.phase === 'failed' || job.phase === 'awaiting_audio_permission') {
    res.end();
    return;
  }

  const onUpdate = (updated: typeof job) => {
    send(updated);
    if (
      updated.phase === 'completed' ||
      updated.phase === 'failed' ||
      updated.phase === 'awaiting_audio_permission'
    ) {
      cleanup();
      res.end();
    }
  };

  const heartbeat = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 15_000);

  const cleanup = () => {
    clearInterval(heartbeat);
    jobEvents.off(job.id, onUpdate);
  };

  jobEvents.on(job.id, onUpdate);
  req.on('close', cleanup);
});

app.get('/api/transcripts', (_req, res) => {
  res.json({ transcripts: listRecentTranscripts(20) });
});

app.get('/api/transcripts/:id', (req, res) => {
  const transcript = getTranscriptById(req.params.id);
  if (!transcript) {
    res.status(404).json({ error: 'Transcript not found.' });
    return;
  }
  res.json({ transcript });
});

app.post('/api/transcripts/:id/translate', async (req, res) => {
  const limit = checkAndIncrementRateLimit(
    `ai:${clientKey(req)}`,
    ENV_CONFIG.rateLimitAiPerHour,
  );
  if (!limit.allowed) {
    res.status(429).json({
      code: 'RATE_LIMITED',
      error: 'Hourly AI translation limit reached. Try again later.',
    });
    return;
  }

  const transcript = getTranscriptById(req.params.id);
  if (!transcript) {
    res.status(404).json({ error: 'Transcript not found.' });
    return;
  }

  const targetLanguageCode = String(req.body?.targetLanguageCode || '').trim();
  if (!targetLanguageCode) {
    res.status(400).json({ error: 'targetLanguageCode is required.' });
    return;
  }

  try {
    const translation = await translateTranscript(transcript, {
      targetLanguageCode,
      style: req.body?.style as TranslationStyle | undefined,
      forceRefresh: Boolean(req.body?.forceRefresh),
    });
    res.json({ translation });
  } catch (err) {
    if (err instanceof MediaAccessError) {
      res.status(422).json({ code: err.code, error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/transcripts/:id/study', async (req, res) => {
  const limit = checkAndIncrementRateLimit(
    `ai:${clientKey(req)}`,
    ENV_CONFIG.rateLimitAiPerHour,
  );
  if (!limit.allowed) {
    res.status(429).json({
      code: 'RATE_LIMITED',
      error: 'Hourly AI study generation limit reached. Try again later.',
    });
    return;
  }

  const transcript = getTranscriptById(req.params.id);
  if (!transcript) {
    res.status(404).json({ error: 'Transcript not found.' });
    return;
  }

  const kind = req.body?.kind as StudyArtifact['kind'];
  if (!['summary', 'notes', 'qa'].includes(kind)) {
    res.status(400).json({ error: 'kind must be summary, notes, or qa.' });
    return;
  }

  try {
    const artifact = await generateStudyArtifact(transcript, {
      kind,
      languageCode: req.body?.languageCode ? String(req.body.languageCode) : undefined,
      sourceTextOverride: req.body?.sourceText ? String(req.body.sourceText) : undefined,
      forceRefresh: Boolean(req.body?.forceRefresh),
    });
    res.json({ artifact });
  } catch (err) {
    if (err instanceof MediaAccessError) {
      res.status(422).json({ code: err.code, error: err.message, hint: err.hint });
      return;
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

app.post('/api/export/:format', async (req, res) => {
  const format = String(req.params.format || '').toLowerCase();
  const body = req.body as ExportPayload;
  if (!body || !Array.isArray(body.paragraphs)) {
    res.status(400).json({ error: 'Invalid export payload.' });
    return;
  }

  const safeSlug = (body.title || 'transcript')
    .replace(/[^a-z0-9\-_]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'transcript';

  try {
    if (format === 'txt') {
      const txt = generateTxtExport(body);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.txt"`);
      res.send(txt);
      return;
    }
    if (format === 'srt') {
      const srt = generateSrtExport(body.segments || []);
      res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.srt"`);
      res.send(srt);
      return;
    }
    if (format === 'vtt') {
      const vtt = generateVttExport(body.segments || []);
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.vtt"`);
      res.send(vtt);
      return;
    }
    if (format === 'pdf') {
      const pdfBuf = await generatePdfBuffer(body);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.pdf"`);
      res.send(pdfBuf);
      return;
    }
    res.status(400).json({ error: 'Unsupported export format. Use txt, pdf, srt, or vtt.' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Serve built client in production
const distClientDir = path.join(ROOT_DIR, 'dist-client');
if (fs.existsSync(distClientDir)) {
  app.use(express.static(distClientDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distClientDir, 'index.html'));
  });
}

app.listen(ENV_CONFIG.port, ENV_CONFIG.host, () => {
  console.log(`YT Transcripta API listening on http://${ENV_CONFIG.host}:${ENV_CONFIG.port}`);
});

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import type { LlmProviderType, SttProviderType } from '../shared/types.js';

function resolveProjectRoot(): string {
  let dir = import.meta.dirname;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}

export const ROOT_DIR = resolveProjectRoot();
dotenv.config({ path: path.join(ROOT_DIR, '.env') });
dotenv.config({ path: path.join(ROOT_DIR, '.env.local'), override: true });

export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const TEMP_ROOT_DIR = path.join(process.env.TMPDIR || DATA_DIR, 'yt-transcripta-tmp');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(TEMP_ROOT_DIR, { recursive: true });

function loadOrCreateSecret(): Buffer {
  const envSecret = process.env.TRANSCRIPTA_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  const secretPath = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(secretPath)) {
    const raw = fs.readFileSync(secretPath, 'utf8').trim();
    if (raw.length >= 32) {
      return crypto.createHash('sha256').update(raw).digest();
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  return crypto.createHash('sha256').update(generated).digest();
}

const CRYPTO_KEY = loadOrCreateSecret();

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CRYPTO_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string): string {
  if (!payload) return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      CRYPTO_KEY,
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••' + key.slice(-2);
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export interface InternalProviderSettings {
  stt: {
    provider: SttProviderType;
    baseUrl: string;
    model: string;
    apiKey: string;
  };
  llm: {
    provider: LlmProviderType;
    baseUrl: string;
    model: string;
    apiKey: string;
  };
}

export const ENV_CONFIG = {
  port: Number(process.env.PORT || 4178),
  host: process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
  adminToken: process.env.ADMIN_TOKEN?.trim() || '',
  publicBaseUrl: process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || '',
  maxVideoDurationSec: Number(process.env.MAX_VIDEO_DURATION_SEC || 7200),
  audioChunkSeconds: Number(process.env.AUDIO_CHUNK_SECONDS || 600),
  rateLimitJobsPerHour: Number(process.env.RATE_LIMIT_JOBS_PER_HOUR || 20),
  rateLimitAiPerHour: Number(process.env.RATE_LIMIT_AI_PER_HOUR || 60),
};

export function getDefaultProviderSettings(): InternalProviderSettings {
  return {
    stt: {
      provider: (process.env.STT_PROVIDER as SttProviderType) || 'openai-compatible',
      baseUrl: process.env.STT_BASE_URL || 'https://api.openai.com/v1',
      model: process.env.STT_MODEL || 'whisper-1',
      apiKey: process.env.STT_API_KEY || '',
    },
    llm: {
      provider: (process.env.LLM_PROVIDER as LlmProviderType) || 'freellmapi',
      baseUrl: process.env.LLM_BASE_URL || 'http://127.0.0.1:3001/v1',
      model: process.env.LLM_MODEL || 'auto',
      apiKey: process.env.LLM_API_KEY || '',
    },
  };
}

export const STT_PRESETS: Record<SttProviderType, { baseUrl: string; model: string; label: string }> = {
  'openai-compatible': {
    label: 'OpenAI / Whisper-Compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'whisper-1',
  },
  groq: {
    label: 'Groq Whisper (Free Tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
  },
  deepgram: {
    label: 'Deepgram Nova',
    baseUrl: 'https://api.deepgram.com/v1',
    model: 'nova-2',
  },
  assemblyai: {
    label: 'AssemblyAI',
    baseUrl: 'https://api.assemblyai.com/v2',
    model: 'best',
  },
};

export const LLM_PRESETS: Record<LlmProviderType, { baseUrl: string; model: string; label: string }> = {
  freellmapi: {
    label: 'Local FreeLLMAPI Proxy (:3001)',
    baseUrl: 'http://127.0.0.1:3001/v1',
    model: 'auto',
  },
  groq: {
    label: 'Groq (Free Tier LLM)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
  },
  gemini: {
    label: 'Google Gemini (Free Tier)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  openrouter: {
    label: 'OpenRouter (Free / BYOK)',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'meta-llama/llama-3.3-70b-instruct:free',
  },
  'openai-compatible': {
    label: 'Custom OpenAI-Compatible Endpoint',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
  },
};

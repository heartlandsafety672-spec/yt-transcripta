import crypto from 'node:crypto';
import type {
  TranscriptRecord,
  TranscriptSegment,
  TranslationRecord,
  TranslationStyle,
} from '../../shared/types.js';
import {
  getCachedTranslation,
  getInternalProviderSettings,
  saveTranslation,
} from '../db.js';
import { resolveLanguageName } from './languages.js';
import { callLlmChat } from './llm.js';
import { buildParagraphsFromSegments, countWords } from './textUtils.js';

function resolveEffectiveStyle(
  targetLanguageCode: string,
  requestedStyle?: TranslationStyle,
): { effectiveStyle: TranslationStyle; effectiveLanguageName: string } {
  const lower = targetLanguageCode.trim().toLowerCase();
  if (lower === 'hinglish' || lower === 'hi-latn' || requestedStyle === 'hinglish') {
    return {
      effectiveStyle: 'hinglish',
      effectiveLanguageName: 'Hinglish (Romanized Hindi-English)',
    };
  }
  if (lower === 'hi-conv' || requestedStyle === 'conversational_hindi') {
    return {
      effectiveStyle: 'conversational_hindi',
      effectiveLanguageName: 'Hindi (Natural Conversational)',
    };
  }
  return {
    effectiveStyle: requestedStyle || 'natural',
    effectiveLanguageName: resolveLanguageName(targetLanguageCode),
  };
}

function buildStyleGuidance(style: TranslationStyle, targetLanguageName: string): string {
  switch (style) {
    case 'hinglish':
      return [
        'Target output: Natural Indian Hinglish written in the Roman (Latin) script.',
        'Blend everyday conversational Hindi grammar with natural English nouns, verbs, and technical terms as spoken by modern Indian creators (e.g., "Aaj hum dekhenge ki ye algorithm kaise kaam karta hai").',
        'Do NOT use Devanagari script. Keep meaning 100% faithful without adding or omitting facts.',
      ].join(' ');
    case 'conversational_hindi':
      return [
        'Target output: Natural, warm, conversational Hindi in Devanagari script.',
        'Use clear everyday spoken Hindi rather than stiff or overly Sanskritized textbook phrasing, while keeping well-known technical terms understandable.',
      ].join(' ');
    case 'formal':
      return `Target output: Clear, well-structured, professional ${targetLanguageName}.`;
    default:
      return `Target output: Natural, idiomatic ${targetLanguageName} that preserves the speaker's original tone, intent, and meaning.`;
  }
}

function chunkSegments(segments: TranscriptSegment[], maxChars = 2200, maxItems = 24): TranscriptSegment[][] {
  const chunks: TranscriptSegment[][] = [];
  let current: TranscriptSegment[] = [];
  let chars = 0;

  for (const seg of segments) {
    const len = seg.text.length;
    if (current.length > 0 && (chars + len > maxChars || current.length >= maxItems)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(seg);
    chars += len;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function parseJsonSegmentsResponse(
  raw: string,
  expectedChunk: TranscriptSegment[],
): Map<number, string> {
  const result = new Map<number, string>();

  // Strip optional markdown code fences
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const startBracket = cleaned.indexOf('[');
  const endBracket = cleaned.lastIndexOf(']');
  if (startBracket !== -1 && endBracket > startBracket) {
    try {
      const arr = JSON.parse(cleaned.slice(startBracket, endBracket + 1)) as Array<{
        index?: number;
        text?: string;
      }>;
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item.index === 'number' && typeof item.text === 'string') {
            result.set(item.index, item.text.trim());
          }
        }
      }
    } catch {
      // fall through to line-based parser
    }
  }

  if (result.size === 0) {
    // Fallback: parse [S0] or index: text lines if a smaller model didn't emit strict JSON
    const lines = cleaned.split('\n');
    for (const line of lines) {
      const m = line.match(/^\[?S?(\d+)\]?\s*[:\-–]\s*(.+)$/i);
      if (m) {
        result.set(Number(m[1]), m[2].trim());
      }
    }
  }

  // Ensure every segment in expectedChunk has a non-empty value if partial parse occurred
  if (result.size > 0 && result.size < expectedChunk.length) {
    for (const seg of expectedChunk) {
      if (!result.has(seg.index)) {
        result.set(seg.index, seg.text);
      }
    }
  }

  return result;
}

export async function translateTranscript(
  transcript: TranscriptRecord,
  options: {
    targetLanguageCode: string;
    style?: TranslationStyle;
    forceRefresh?: boolean;
    onProgress?: (message: string, progress: number) => void;
  },
): Promise<TranslationRecord> {
  const { llm } = getInternalProviderSettings();
  const modelKey = llm.model || 'auto';
  const { effectiveStyle, effectiveLanguageName } = resolveEffectiveStyle(
    options.targetLanguageCode,
    options.style,
  );

  if (!options.forceRefresh) {
    const cached = getCachedTranslation(
      transcript.id,
      options.targetLanguageCode,
      effectiveStyle,
      modelKey,
    );
    if (cached) return cached;
  }

  const chunks = chunkSegments(transcript.segments);
  const translatedSegments: TranscriptSegment[] = [];
  let rollingContext: Array<{ original: string; translated: string }> = [];
  let usedProvider: string = llm.provider;
  let usedModel = modelKey;

  const styleGuidance = buildStyleGuidance(effectiveStyle, effectiveLanguageName);

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const chunk = chunks[cIdx];
    const pct = 85 + Math.round(((cIdx + 1) / chunks.length) * 13);
    options.onProgress?.(
      `Translating chunk ${cIdx + 1} of ${chunks.length} into ${effectiveLanguageName}...`,
      pct,
    );

    const contextBlock =
      rollingContext.length > 0
        ? `Previous context for terminology & tone consistency (DO NOT re-output these):\n${rollingContext
            .map((c) => `- Source: "${c.original}" -> Translation: "${c.translated}"`)
            .join('\n')}\n\n`
        : '';

    const payload = chunk.map((s) => ({
      index: s.index,
      speaker: s.speaker,
      text: s.text,
    }));

    const { content, provider, model } = await callLlmChat(
      [
        {
          role: 'system',
          content: [
            'You are an accurate multilingual video transcript translator.',
            styleGuidance,
            'Translate every segment accurately without summarizing, skipping, or inventing any content.',
            'Preserve names, numbers, punctuation, and speaker intent.',
            'Return ONLY a valid JSON array of objects with exact keys "index" (number) and "text" (string), matching every input segment index.',
          ].join(' '),
        },
        {
          role: 'user',
          content: `${contextBlock}Source language: ${transcript.originalLanguageName}\nTarget language: ${effectiveLanguageName}\n\nTranslate these segments and return ONLY the JSON array:\n${JSON.stringify(payload)}`,
        },
      ],
      { temperature: 0.2, maxTokens: 4096 },
    );

    usedProvider = provider;
    usedModel = model;

    const mapped = parseJsonSegmentsResponse(content, chunk);
    if (mapped.size === 0) {
      throw new Error(
        `Model "${usedModel}" returned an unparseable translation response for chunk ${cIdx + 1}.`,
      );
    }

    const chunkOut: TranscriptSegment[] = chunk.map((seg) => ({
      ...seg,
      text: mapped.get(seg.index) || seg.text,
    }));

    translatedSegments.push(...chunkOut);

    // Keep last 2 segments as rolling consistency context for next chunk
    rollingContext = chunkOut.slice(-2).map((seg, i) => ({
      original: chunk[chunk.length - chunkOut.slice(-2).length + i]?.text || '',
      translated: seg.text,
    }));
  }

  const paragraphs = buildParagraphsFromSegments(translatedSegments);
  const fullText = paragraphs.join('\n\n');

  const record: TranslationRecord = {
    id: crypto.randomUUID(),
    transcriptId: transcript.id,
    targetLanguageCode: options.targetLanguageCode,
    targetLanguageName: effectiveLanguageName,
    style: effectiveStyle,
    provider: usedProvider,
    model: usedModel,
    segments: translatedSegments,
    paragraphs,
    fullText,
    wordCount: countWords(fullText),
    chunksProcessed: chunks.length,
    createdAt: new Date().toISOString(),
  };

  saveTranslation(record);
  return record;
}

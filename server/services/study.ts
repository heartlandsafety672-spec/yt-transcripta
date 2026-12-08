import type {
  StudyArtifact,
  StudyNotesSection,
  StudyQuestionAnswer,
  TranscriptRecord,
} from '../../shared/types.js';
import { getCachedStudyArtifact, saveStudyArtifact } from '../db.js';
import { resolveLanguageName } from './languages.js';
import { callLlmChat } from './llm.js';

function extractJsonObject<T>(raw: string): T {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('Model did not return valid JSON.');
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as T;
}

function splitTextForContext(text: string, maxChars = 14_000): string[] {
  if (text.length <= maxChars) return [text];
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let buf = '';
  for (const p of paragraphs) {
    if (buf && buf.length + p.length + 2 > maxChars) {
      chunks.push(buf);
      buf = p;
    } else {
      buf = buf ? `${buf}\n\n${p}` : p;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

async function condenseIfNeeded(
  text: string,
  languageName: string,
): Promise<{ condensedText: string; provider: string; model: string }> {
  const chunks = splitTextForContext(text, 14_000);
  if (chunks.length === 1) {
    return { condensedText: chunks[0], provider: '', model: '' };
  }

  const partials: string[] = [];
  let lastProvider = '';
  let lastModel = '';
  for (let i = 0; i < chunks.length; i++) {
    const res = await callLlmChat(
      [
        {
          role: 'system',
          content: `Summarize this transcript segment faithfully in ${languageName}, retaining all key facts, steps, names, arguments, and numbers without inventing details.`,
        },
        {
          role: 'user',
          content: `Segment ${i + 1}/${chunks.length}:\n\n${chunks[i]}`,
        },
      ],
      { temperature: 0.2, maxTokens: 1500 },
    );
    partials.push(res.content);
    lastProvider = res.provider;
    lastModel = res.model;
  }

  return {
    condensedText: partials.join('\n\n'),
    provider: lastProvider,
    model: lastModel,
  };
}

export async function generateStudyArtifact(
  transcript: TranscriptRecord,
  options: {
    kind: StudyArtifact['kind'];
    languageCode?: string;
    sourceTextOverride?: string;
    forceRefresh?: boolean;
  },
): Promise<StudyArtifact> {
  const languageName = options.languageCode
    ? resolveLanguageName(options.languageCode)
    : transcript.originalLanguageName;

  if (!options.forceRefresh) {
    const cached = getCachedStudyArtifact(transcript.id, options.kind, languageName);
    if (cached) return cached;
  }

  const inputSource = options.sourceTextOverride?.trim() || transcript.fullText;
  const { condensedText } = await condenseIfNeeded(inputSource, languageName);

  let promptInstruction = '';
  if (options.kind === 'summary') {
    promptInstruction = `Generate a concise, accurate summary in ${languageName}. Return ONLY JSON: {"overview": "2-4 sentence summary", "keyTakeaways": ["point 1", "point 2", ...]}.`;
  } else if (options.kind === 'notes') {
    promptInstruction = `Generate structured study notes in ${languageName} organized by topic. Return ONLY JSON: {"notes": [{"heading": "Topic", "bullets": ["detail 1", "detail 2"]}]}.`;
  } else {
    promptInstruction = `Generate 6 to 10 high-value Questions and Answers based strictly on the transcript in ${languageName}. Return ONLY JSON: {"qa": [{"question": "...", "answer": "..."}]}.`;
  }

  const res = await callLlmChat(
    [
      {
        role: 'system',
        content: `You are a factual video study assistant. Never invent facts not present in the transcript. ${promptInstruction}`,
      },
      {
        role: 'user',
        content: `Video Title: ${transcript.title}\n\nTranscript:\n${condensedText}`,
      },
    ],
    { temperature: 0.2, maxTokens: 3000 },
  );

  const artifact: StudyArtifact = {
    transcriptId: transcript.id,
    kind: options.kind,
    languageName,
    provider: res.provider,
    model: res.model,
    createdAt: new Date().toISOString(),
  };

  if (options.kind === 'summary') {
    const parsed = extractJsonObject<{ overview: string; keyTakeaways: string[] }>(res.content);
    artifact.summary = {
      overview: parsed.overview || '',
      keyTakeaways: Array.isArray(parsed.keyTakeaways) ? parsed.keyTakeaways : [],
    };
  } else if (options.kind === 'notes') {
    const parsed = extractJsonObject<{ notes: StudyNotesSection[] }>(res.content);
    artifact.notes = Array.isArray(parsed.notes) ? parsed.notes : [];
  } else {
    const parsed = extractJsonObject<{ qa: StudyQuestionAnswer[] }>(res.content);
    artifact.qa = Array.isArray(parsed.qa) ? parsed.qa : [];
  }

  saveStudyArtifact(artifact);
  return artifact;
}

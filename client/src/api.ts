import type {
  JobState,
  LanguageOption,
  ProviderModelsResponse,
  PublicProviderSettings,
  StudyArtifact,
  TranscriptRecord,
  TranscriptSegment,
  TranslationRecord,
  TranslationStyle,
  UpdateProviderSettingsPayload,
} from '@shared/types';

async function parseJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data as { error?: string; hint?: string };
    throw new Error(err.hint ? `${err.error} (${err.hint})` : err.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export async function fetchLanguages(): Promise<LanguageOption[]> {
  const res = await fetch('/api/languages');
  const data = await parseJson<{ languages: LanguageOption[] }>(res);
  return data.languages;
}

export async function fetchProviders(): Promise<{
  settings: PublicProviderSettings;
  presets: {
    stt: Record<string, { baseUrl: string; model: string; label: string }>;
    llm: Record<string, { baseUrl: string; model: string; label: string }>;
  };
}> {
  const res = await fetch('/api/providers');
  return parseJson(res);
}

export async function saveProviders(
  payload: UpdateProviderSettingsPayload,
  adminToken?: string,
): Promise<PublicProviderSettings> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (adminToken) headers['x-admin-token'] = adminToken;
  const res = await fetch('/api/providers', {
    method: 'PUT',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJson<{ settings: PublicProviderSettings }>(res);
  return data.settings;
}

export async function fetchProviderModels(kind: 'stt' | 'llm'): Promise<ProviderModelsResponse> {
  const res = await fetch(`/api/providers/models?kind=${kind}`);
  return parseJson(res);
}

export async function startTranscriptJob(payload: {
  url: string;
  targetLanguageCode?: string;
  translationStyle?: TranslationStyle;
  audioAuthorized?: boolean;
  bypassCache?: boolean;
}): Promise<JobState> {
  const res = await fetch('/api/jobs/transcript', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJson<{ job: JobState }>(res);
  return data.job;
}

export function subscribeToJob(
  jobId: string,
  onUpdate: (job: JobState) => void,
  onStreamError?: () => void,
): () => void {
  const source = new EventSource(`/api/jobs/${jobId}/events`);
  source.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(evt.data) as JobState;
      onUpdate(parsed);
      if (
        parsed.phase === 'completed' ||
        parsed.phase === 'failed' ||
        parsed.phase === 'awaiting_audio_permission'
      ) {
        source.close();
      }
    } catch {
      // ignore malformed heartbeat
    }
  };
  source.onerror = () => {
    source.close();
    onStreamError?.();
  };
  return () => source.close();
}

export async function getJob(jobId: string): Promise<JobState> {
  const res = await fetch(`/api/jobs/${jobId}`);
  const data = await parseJson<{ job: JobState }>(res);
  return data.job;
}

export async function listTranscriptHistory(): Promise<
  Array<
    Pick<
      TranscriptRecord,
      | 'id'
      | 'title'
      | 'platform'
      | 'platformLabel'
      | 'originalLanguageName'
      | 'wordCount'
      | 'durationSec'
      | 'createdAt'
      | 'canonicalUrl'
    >
  >
> {
  const res = await fetch('/api/transcripts');
  const data = await parseJson<{
    transcripts: Array<
      Pick<
        TranscriptRecord,
        | 'id'
        | 'title'
        | 'platform'
        | 'platformLabel'
        | 'originalLanguageName'
        | 'wordCount'
        | 'durationSec'
        | 'createdAt'
        | 'canonicalUrl'
      >
    >;
  }>(res);
  return data.transcripts;
}

export async function fetchTranscriptById(id: string): Promise<TranscriptRecord> {
  const res = await fetch(`/api/transcripts/${id}`);
  const data = await parseJson<{ transcript: TranscriptRecord }>(res);
  return data.transcript;
}

export async function translateTranscriptApi(
  transcriptId: string,
  payload: {
    targetLanguageCode: string;
    style?: TranslationStyle;
    forceRefresh?: boolean;
  },
): Promise<TranslationRecord> {
  const res = await fetch(`/api/transcripts/${transcriptId}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJson<{ translation: TranslationRecord }>(res);
  return data.translation;
}

export async function generateStudyApi(
  transcriptId: string,
  payload: {
    kind: StudyArtifact['kind'];
    languageCode?: string;
    sourceText?: string;
    forceRefresh?: boolean;
  },
): Promise<StudyArtifact> {
  const res = await fetch(`/api/transcripts/${transcriptId}/study`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJson<{ artifact: StudyArtifact }>(res);
  return data.artifact;
}

export async function downloadExportFile(
  format: 'txt' | 'pdf' | 'srt' | 'vtt',
  payload: {
    title: string;
    platformLabel: string;
    sourceUrl: string;
    originalLanguageName: string;
    outputLanguageName: string;
    durationSec?: number;
    includeTimestamps?: boolean;
    paragraphs: string[];
    segments: TranscriptSegment[];
  },
): Promise<void> {
  const res = await fetch(`/api/export/${format}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `Export failed (HTTP ${res.status})` }));
    throw new Error(err.error || 'Export failed');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const slug = (payload.title || 'transcript')
    .replace(/[^a-z0-9\-_]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'transcript';
  anchor.href = url;
  anchor.download = `${slug}.${format}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

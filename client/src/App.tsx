import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileText,
  History,
  Languages,
  Loader2,
  RefreshCw,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  JobState,
  LanguageOption,
  TranscriptRecord,
  TranslationRecord,
  TranslationStyle,
} from '@shared/types';
import {
  downloadExportFile,
  fetchLanguages,
  fetchTranscriptById,
  getJob,
  listTranscriptHistory,
  startTranscriptJob,
  subscribeToJob,
  translateTranscriptApi,
} from './api';
import { IntroSplash } from './components/IntroSplash';
import { LanguageSelector } from './components/LanguageSelector';
import { ProviderSettingsModal } from './components/ProviderSettingsModal';
import { StudyPanel } from './components/StudyPanel';
import { TranscriptEditor } from './components/TranscriptEditor';

function previewPlatform(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    const h = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    if (h === 'youtu.be' || h === 'youtube.com' || h === 'music.youtube.com') {
      return u.pathname.startsWith('/shorts/') ? 'YouTube Shorts' : 'YouTube';
    }
    if (h.includes('vimeo.com')) return 'Vimeo';
    if (h.includes('tiktok.com')) return 'TikTok';
    if (h.includes('instagram.com')) return 'Instagram';
    if (h === 'x.com' || h === 'twitter.com') return 'X / Twitter';
    if (h.includes('facebook.com') || h === 'fb.watch') return 'Facebook';
    if (h.includes('twitch.tv')) return 'Twitch';
    if (h.includes('dailymotion.com') || h === 'dai.ly') return 'Dailymotion';
    if (h.includes('bilibili.com')) return 'Bilibili';
    if (h.includes('soundcloud.com')) return 'SoundCloud';
    if (/\.(mp4|webm|mov|mkv|mp3|wav|m4a|ogg)$/i.test(u.pathname)) return 'Direct Media';
    return h;
  } catch {
    return null;
  }
}

function formatDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return '';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function App() {
  const [showIntro, setShowIntro] = useState(true);
  const [urlInput, setUrlInput] = useState('');
  const [targetLang, setTargetLang] = useState('original');
  const [audioAuthorized, setAudioAuthorized] = useState(false);
  const [languages, setLanguages] = useState<LanguageOption[]>([]);
  const [job, setJob] = useState<JobState | null>(null);
  const [transcript, setTranscript] = useState<TranscriptRecord | null>(null);
  const [translation, setTranslation] = useState<TranslationRecord | null>(null);

  const [editedOriginal, setEditedOriginal] = useState('');
  const [editedTranslated, setEditedTranslated] = useState('');
  const [showTimestamps, setShowTimestamps] = useState(false);

  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<
    Awaited<ReturnType<typeof listTranscriptHistory>>
  >([]);

  const unsubscribeRef = useRef<(() => void) | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 3200);
  };

  useEffect(() => {
    fetchLanguages()
      .then(setLanguages)
      .catch(() => {
        // fallback handled by server
      });
    return () => {
      unsubscribeRef.current?.();
    };
  }, []);

  const detectedChip = useMemo(() => previewPlatform(urlInput), [urlInput]);

  const applyJobResult = (state: JobState) => {
    setJob(state);
    if (state.transcript) {
      setTranscript(state.transcript);
      setEditedOriginal(state.transcript.fullText);
    }
    if (state.translation) {
      setTranslation(state.translation);
      setEditedTranslated(state.translation.fullText);
    } else if (state.phase === 'completed' && !state.translation && targetLang === 'original') {
      setTranslation(null);
      setEditedTranslated('');
    }
  };

  const launchJob = async (overrideAudioAuth?: boolean) => {
    const cleanUrl = urlInput.trim();
    if (!cleanUrl) return;

    unsubscribeRef.current?.();
    setTranslateError(null);
    setTranscript(null);
    setTranslation(null);

    try {
      const initial = await startTranscriptJob({
        url: cleanUrl,
        targetLanguageCode: targetLang,
        audioAuthorized: overrideAudioAuth ?? audioAuthorized,
      });
      applyJobResult(initial);

      unsubscribeRef.current = subscribeToJob(
        initial.id,
        (updated) => applyJobResult(updated),
        () => {
          // Fallback poll if SSE disconnects prematurely
          void getJob(initial.id).then(applyJobResult).catch(() => {});
        },
      );
    } catch (err) {
      setJob({
        id: 'local-err',
        url: cleanUrl,
        phase: 'failed',
        progress: 0,
        message: (err as Error).message,
        error: {
          code: 'PROCESSING_FAILED',
          message: (err as Error).message,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void launchJob();
  };

  const runTranslation = async (
    langCode: string,
    forceRefresh = false,
    baseTranscript = transcript,
  ) => {
    if (!baseTranscript) return;
    setTargetLang(langCode);
    setTranslateError(null);

    if (langCode === 'original') {
      setTranslation(null);
      setEditedTranslated('');
      return;
    }

    const style: TranslationStyle | undefined =
      langCode === 'hinglish'
        ? 'hinglish'
        : langCode === 'hi-conv'
          ? 'conversational_hindi'
          : undefined;

    setTranslating(true);
    try {
      const result = await translateTranscriptApi(baseTranscript.id, {
        targetLanguageCode: langCode,
        style,
        forceRefresh,
      });
      setTranslation(result);
      setEditedTranslated(result.fullText);
      showToast(`Translated to ${result.targetLanguageName}`);
    } catch (err) {
      setTranslateError((err as Error).message);
    } finally {
      setTranslating(false);
    }
  };

  const activeScriptText = translation ? editedTranslated : editedOriginal;
  const activeSegments = translation ? translation.segments : transcript?.segments || [];
  const activeOutputLangName = translation
    ? translation.targetLanguageName
    : transcript?.originalLanguageName || 'Original';

  const handleCopyAll = async () => {
    if (!activeScriptText) return;
    await navigator.clipboard.writeText(activeScriptText);
    setCopied(true);
    showToast('Copied complete script to clipboard');
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = async (format: 'txt' | 'pdf' | 'srt' | 'vtt') => {
    if (!transcript) return;
    setExportingFormat(format);
    try {
      const paragraphs = activeScriptText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);

      await downloadExportFile(format, {
        title: transcript.title,
        platformLabel: transcript.platformLabel,
        sourceUrl: transcript.canonicalUrl,
        originalLanguageName: transcript.originalLanguageName,
        outputLanguageName: activeOutputLangName,
        durationSec: transcript.durationSec,
        includeTimestamps: showTimestamps,
        paragraphs,
        segments: activeSegments,
      });
      showToast(`Downloaded ${format.toUpperCase()}`);
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setExportingFormat(null);
    }
  };

  const openHistory = async () => {
    setHistoryOpen(true);
    try {
      const items = await listTranscriptHistory();
      setHistoryItems(items);
    } catch {
      setHistoryItems([]);
    }
  };

  const loadFromHistory = async (id: string) => {
    try {
      const loaded = await fetchTranscriptById(id);
      setHistoryOpen(false);
      setUrlInput(loaded.canonicalUrl);
      setTranscript(loaded);
      setEditedOriginal(loaded.fullText);
      setTranslation(null);
      setEditedTranslated('');
      setTargetLang('original');
      setJob(null);
      setTranslateError(null);
      showToast('Loaded cached transcript');
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  const isRunning =
    job !== null &&
    job.phase !== 'completed' &&
    job.phase !== 'failed' &&
    job.phase !== 'awaiting_audio_permission';

  return (
    <>
      {showIntro && <IntroSplash onComplete={() => setShowIntro(false)} />}
      <div className="app-shell app-reveal">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">YT</div>
          <div>
            <h1>YT Transcripta</h1>
            <p>Universal Multilingual Video-to-Text &amp; Translation Engine</p>
          </div>
        </div>

        <div className="topbar-actions">
          <button type="button" className="btn btn-sm" onClick={() => void openHistory()}>
            <History size={15} /> Cached History
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>
            <Settings size={15} /> Providers &amp; Keys
          </button>
        </div>
      </header>

      <section className="hero-card">
        <div className="flow-steps">
          <span className="flow-pill">1. Paste Video Link</span>
          <span className="flow-pill">2. Get Transcript</span>
          <span className="flow-pill">3. Select Any Language</span>
          <span className="flow-pill">4. Edit, Study &amp; Export</span>
        </div>

        <form className="url-form" onSubmit={handleSubmit}>
          <div className="input-wrap">
            <input
              type="url"
              className="input-field"
              style={{ paddingRight: detectedChip ? 115 : 14 }}
              placeholder="Paste YouTube, Vimeo, TikTok, Instagram, X, Twitch, or direct media URL..."
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              required
            />
            {detectedChip && <span className="platform-chip">{detectedChip}</span>}
          </div>

          <LanguageSelector
            languages={languages}
            value={targetLang}
            onChange={(code) => {
              if (transcript && !isRunning) {
                void runTranslation(code);
              } else {
                setTargetLang(code);
              }
            }}
            disabled={isRunning || translating}
          />

          <button type="submit" className="btn btn-primary" disabled={isRunning || !urlInput.trim()}>
            {isRunning ? (
              <>
                <Loader2 size={16} className="spin" /> Processing...
              </>
            ) : (
              <>
                <FileText size={16} /> Get Transcript
              </>
            )}
          </button>
        </form>

        <div className="url-subbar">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={audioAuthorized}
              onChange={(e) => setAudioAuthorized(e.target.checked)}
            />
            <span>
              I confirm permission to transcribe audio if captions are unavailable
            </span>
          </label>
          <span>Supports 100+ languages dynamically, including natural Hindi &amp; Hinglish</span>
        </div>
      </section>

      {job && job.phase !== 'completed' && (
        <section
          className={`status-card ${
            job.phase === 'failed'
              ? 'error'
              : job.phase === 'awaiting_audio_permission'
                ? 'warning'
                : ''
          }`}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              {job.phase === 'failed' || job.phase === 'awaiting_audio_permission' ? (
                <AlertTriangle size={17} color={job.phase === 'failed' ? '#fb7185' : '#fbbf24'} />
              ) : (
                <Loader2 size={17} color="#38bdf8" />
              )}
              {job.error?.message || job.message}
            </strong>
            {isRunning && <span style={{ fontSize: '0.82rem', color: '#94a3b8' }}>{job.progress}%</span>}
          </div>

          {isRunning && (
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${job.progress}%` }} />
            </div>
          )}

          {job.error?.hint && (
            <p style={{ margin: '8px 0 0', fontSize: '0.86rem', color: '#cbd5e1' }}>
              {job.error.hint}
            </p>
          )}

          {job.phase === 'awaiting_audio_permission' && job.error?.canRetryWithAudioPermission && (
            <div style={{ marginTop: 12, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setAudioAuthorized(true);
                  void launchJob(true);
                }}
              >
                <ShieldCheck size={15} /> Confirm Permission &amp; Transcribe Audio
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSettingsOpen(true)}
              >
                <Settings size={14} /> Check STT Provider
              </button>
            </div>
          )}

          {job.error?.code === 'CAPTIONS_UNAVAILABLE' || job.error?.code === 'STT_UNAVAILABLE' ? (
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSettingsOpen(true)}
              >
                <Settings size={14} /> Configure Speech-to-Text Provider
              </button>
            </div>
          ) : null}
        </section>
      )}

      {transcript && (
        <main className="results-shell">
          <div className="meta-banner">
            <div>
              <h2 className="meta-title">{transcript.title}</h2>
              <div className="badge-row">
                <span className="badge accent">{transcript.platformLabel}</span>
                <span className="badge">
                  Original: <strong>{transcript.originalLanguageName}</strong>
                </span>
                <span className="badge emerald">
                  Output: <strong>{activeOutputLangName}</strong>
                </span>
                <span className="badge">
                  Source:{' '}
                  {transcript.sourceKind === 'manual_captions'
                    ? 'Creator Captions'
                    : transcript.sourceKind === 'auto_captions'
                      ? 'Auto Captions'
                      : 'Audio Transcription'}
                </span>
                <span className="badge">{transcript.wordCount.toLocaleString()} words</span>
                {transcript.durationSec ? (
                  <span className="badge">{formatDuration(transcript.durationSec)}</span>
                ) : null}
                {transcript.cached ? <span className="badge">Cached</span> : null}
              </div>
            </div>

            <div style={{ minWidth: 250, display: 'grid', gap: 6 }}>
              <label className="field-label" style={{ marginBottom: 0 }}>
                Translate without reprocessing video:
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <div style={{ flex: 1 }}>
                  <LanguageSelector
                    languages={languages}
                    value={targetLang}
                    onChange={(code) => void runTranslation(code)}
                    disabled={translating}
                  />
                </div>
                {targetLang !== 'original' && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={translating}
                    onClick={() => void runTranslation(targetLang, true)}
                    title="Translate again (bypass translation cache)"
                  >
                    <RefreshCw size={14} />
                    {translating ? 'Translating...' : 'Translate again'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {(translateError || job?.error?.code === 'LLM_UNAVAILABLE') && (
            <div className="status-card error" style={{ marginTop: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.88rem' }}>
                  <strong>Translation Error:</strong>{' '}
                  {translateError || job?.error?.message}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSettingsOpen(true)}
                >
                  <Settings size={14} /> Configure LLM Provider
                </button>
              </div>
            </div>
          )}

          {translating && (
            <div className="status-card" style={{ marginTop: 0 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.9rem' }}>
                <Languages size={16} color="#38bdf8" />
                Translating transcript in context-preserving chunks...
              </span>
            </div>
          )}

          <div className="toolbar-card">
            <div className="toolbar-group">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleCopyAll()}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? 'Copied!' : 'Copy All'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={exportingFormat !== null}
                onClick={() => void handleDownload('txt')}
              >
                <Download size={14} /> Download TXT
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={exportingFormat !== null}
                onClick={() => void handleDownload('pdf')}
              >
                <Download size={14} /> Download PDF
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={exportingFormat !== null}
                onClick={() => void handleDownload('srt')}
              >
                <Download size={14} /> Download SRT
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={exportingFormat !== null}
                onClick={() => void handleDownload('vtt')}
              >
                <Download size={14} /> Download VTT
              </button>
            </div>

            <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              Active export language: <strong>{activeOutputLangName}</strong>
            </span>
          </div>

          <TranscriptEditor
            transcript={transcript}
            translation={translation || undefined}
            editedOriginalText={editedOriginal}
            onChangeOriginalText={setEditedOriginal}
            editedTranslatedText={editedTranslated}
            onChangeTranslatedText={setEditedTranslated}
            showTimestamps={showTimestamps}
            onToggleTimestamps={() => setShowTimestamps((v) => !v)}
          />

          <StudyPanel
            transcriptId={transcript.id}
            activeLanguageCode={targetLang}
            activeScriptText={activeScriptText}
          />
        </main>
      )}

      <ProviderSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaved={() => {
          showToast('Provider settings saved');
          fetchLanguages().then(setLanguages).catch(() => {});
        }}
      />

      {historyOpen && (
        <div className="modal-backdrop" onClick={() => setHistoryOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Cached Transcripts</h2>
              <button type="button" className="btn btn-sm" onClick={() => setHistoryOpen(false)}>
                <X size={16} />
              </button>
            </div>

            {historyItems.length === 0 ? (
              <p style={{ color: '#94a3b8', marginTop: 14 }}>No cached transcripts yet.</p>
            ) : (
              <div style={{ display: 'grid', gap: 8, marginTop: 14 }}>
                {historyItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="btn"
                    style={{
                      justifyContent: 'space-between',
                      textAlign: 'left',
                      padding: '10px 12px',
                    }}
                    onClick={() => void loadFromHistory(item.id)}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>{item.title}</div>
                      <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginTop: 3 }}>
                        {item.platformLabel} • {item.originalLanguageName} •{' '}
                        {item.wordCount.toLocaleString()} words
                      </div>
                    </div>
                    <span style={{ fontSize: '0.74rem', color: '#38bdf8' }}>Open</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
      </div>
    </>
  );
}
export default App;

import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, RefreshCw, X } from 'lucide-react';
import type {
  LlmProviderType,
  PublicProviderSettings,
  SttProviderType,
} from '@shared/types';
import { fetchProviderModels, fetchProviders, saveProviders } from '../api';

interface ProviderSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: (settings: PublicProviderSettings) => void;
}

export function ProviderSettingsModal({ open, onClose, onSaved }: ProviderSettingsModalProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [presets, setPresets] = useState<{
    stt: Record<string, { baseUrl: string; model: string; label: string }>;
    llm: Record<string, { baseUrl: string; model: string; label: string }>;
  } | null>(null);
  const [current, setCurrent] = useState<PublicProviderSettings | null>(null);

  const [sttProvider, setSttProvider] = useState<SttProviderType>('openai-compatible');
  const [sttBaseUrl, setSttBaseUrl] = useState('');
  const [sttModel, setSttModel] = useState('');
  const [sttApiKey, setSttApiKey] = useState('');
  const [clearSttKey, setClearSttKey] = useState(false);

  const [llmProvider, setLlmProvider] = useState<LlmProviderType>('freellmapi');
  const [llmBaseUrl, setLlmBaseUrl] = useState('');
  const [llmModel, setLlmModel] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [clearLlmKey, setClearLlmKey] = useState(false);
  const [adminToken, setAdminToken] = useState(
    () => sessionStorage.getItem('yt_transcripta_admin_token') || '',
  );
  const [saveError, setSaveError] = useState<string | null>(null);

  const [llmTestStatus, setLlmTestStatus] = useState<{
    ok: boolean;
    message: string;
    models: string[];
  } | null>(null);
  const [sttTestStatus, setSttTestStatus] = useState<{
    ok: boolean;
    message: string;
    models: string[];
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    fetchProviders()
      .then(({ settings, presets: p }) => {
        setCurrent(settings);
        setPresets(p);
        setSttProvider(settings.stt.provider);
        setSttBaseUrl(settings.stt.baseUrl);
        setSttModel(settings.stt.model);
        setSttApiKey('');
        setClearSttKey(false);

        setLlmProvider(settings.llm.provider);
        setLlmBaseUrl(settings.llm.baseUrl);
        setLlmModel(settings.llm.model);
        setLlmApiKey('');
        setClearLlmKey(false);
      })
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const persistCurrent = async () => {
    setSaveError(null);
    if (adminToken) {
      sessionStorage.setItem('yt_transcripta_admin_token', adminToken);
    }
    const updated = await saveProviders(
      {
        stt: {
          provider: sttProvider,
          baseUrl: sttBaseUrl,
          model: sttModel,
          apiKey: sttApiKey || undefined,
          clearApiKey: clearSttKey,
        },
        llm: {
          provider: llmProvider,
          baseUrl: llmBaseUrl,
          model: llmModel,
          apiKey: llmApiKey || undefined,
          clearApiKey: clearLlmKey,
        },
      },
      adminToken || undefined,
    );
    setCurrent(updated);
    setSttApiKey('');
    setLlmApiKey('');
    setClearSttKey(false);
    setClearLlmKey(false);
    return updated;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await persistCurrent();
      onSaved(updated);
      onClose();
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (kind: 'stt' | 'llm') => {
    try {
      await persistCurrent();
    } catch (err) {
      setSaveError((err as Error).message);
      return;
    }
    const res = await fetchProviderModels(kind);
    const status = {
      ok: res.reachable,
      message: res.reachable
        ? `Connected (${res.models.length} model${res.models.length === 1 ? '' : 's'} discovered)`
        : res.error || 'Provider unreachable',
      models: res.models,
    };
    if (kind === 'llm') {
      setLlmTestStatus(status);
      if (res.reachable && res.models.length > 0 && !res.models.includes(llmModel)) {
        setLlmModel(res.models[0]);
      }
    } else {
      setSttTestStatus(status);
      if (res.reachable && res.models.length > 0 && !res.models.includes(sttModel)) {
        setSttModel(res.models[0]);
      }
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>Provider &amp; Engine Settings</h2>
            <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: '#94a3b8' }}>
              API keys are encrypted at rest on the server and never sent back to the browser.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {loading ? (
          <p style={{ color: '#94a3b8' }}>Loading provider settings...</p>
        ) : (
          <>
            {current?.adminProtected && (
              <div className="modal-section">
                <label className="field-label">
                  Admin Token (Required on this public deployment to update keys)
                </label>
                <input
                  type="password"
                  className="input-field"
                  value={adminToken}
                  onChange={(e) => setAdminToken(e.target.value)}
                  placeholder="Enter ADMIN_TOKEN..."
                />
              </div>
            )}

            {saveError && (
              <div className="status-card error" style={{ marginTop: 12 }}>
                <strong style={{ color: '#fda4af' }}>Error:</strong> {saveError}
              </div>
            )}

            <div className="modal-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: '0.94rem' }}>Translation &amp; Study LLM Provider</strong>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleTest('llm')}
                >
                  <RefreshCw size={13} /> Test &amp; Load Models
                </button>
              </div>

              <div className="form-grid">
                <div>
                  <label className="field-label">Provider Preset</label>
                  <select
                    className="select-field"
                    value={llmProvider}
                    onChange={(e) => {
                      const next = e.target.value as LlmProviderType;
                      setLlmProvider(next);
                      const p = presets?.llm[next];
                      if (p) {
                        setLlmBaseUrl(p.baseUrl);
                        setLlmModel(p.model);
                      }
                    }}
                  >
                    {presets &&
                      Object.entries(presets.llm).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v.label}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="field-label">Model</label>
                  {llmTestStatus?.models.length ? (
                    <select
                      className="select-field"
                      value={llmModel}
                      onChange={(e) => setLlmModel(e.target.value)}
                    >
                      {llmTestStatus.models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className="input-field"
                      value={llmModel}
                      onChange={(e) => setLlmModel(e.target.value)}
                      placeholder="auto or model id"
                    />
                  )}
                </div>

                <div>
                  <label className="field-label">Base URL (OpenAI-compatible)</label>
                  <input
                    className="input-field"
                    value={llmBaseUrl}
                    onChange={(e) => setLlmBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:3001/v1"
                  />
                </div>

                <div>
                  <label className="field-label">
                    API Key{' '}
                    {current?.llm.hasApiKey && !clearLlmKey && (
                      <span style={{ color: '#6ee7b7' }}>
                        (Saved: {current.llm.apiKeyMasked})
                      </span>
                    )}
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="password"
                      className="input-field"
                      value={llmApiKey}
                      onChange={(e) => {
                        setLlmApiKey(e.target.value);
                        setClearLlmKey(false);
                      }}
                      placeholder={
                        llmProvider === 'freellmapi'
                          ? 'Optional for local FreeLLMAPI'
                          : 'Paste new key to set/replace'
                      }
                    />
                    {current?.llm.hasApiKey && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setClearLlmKey(true);
                          setLlmApiKey('');
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {llmTestStatus && (
                <p
                  style={{
                    margin: '10px 0 0',
                    fontSize: '0.8rem',
                    color: llmTestStatus.ok ? '#6ee7b7' : '#fda4af',
                  }}
                >
                  {llmTestStatus.ok ? <CheckCircle2 size={13} style={{ verticalAlign: 'middle' }} /> : null}{' '}
                  {llmTestStatus.message}
                </p>
              )}
            </div>

            <div className="modal-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: '0.94rem' }}>
                  Audio Transcription (STT) Provider (Fallback when captions unavailable)
                </strong>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleTest('stt')}
                >
                  <RefreshCw size={13} /> Test &amp; Load Models
                </button>
              </div>

              <div className="form-grid">
                <div>
                  <label className="field-label">STT Provider</label>
                  <select
                    className="select-field"
                    value={sttProvider}
                    onChange={(e) => {
                      const next = e.target.value as SttProviderType;
                      setSttProvider(next);
                      const p = presets?.stt[next];
                      if (p) {
                        setSttBaseUrl(p.baseUrl);
                        setSttModel(p.model);
                      }
                    }}
                  >
                    {presets &&
                      Object.entries(presets.stt).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v.label}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="field-label">STT Model</label>
                  {sttTestStatus?.models.length ? (
                    <select
                      className="select-field"
                      value={sttModel}
                      onChange={(e) => setSttModel(e.target.value)}
                    >
                      {sttTestStatus.models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className="input-field"
                      value={sttModel}
                      onChange={(e) => setSttModel(e.target.value)}
                      placeholder="whisper-1"
                    />
                  )}
                </div>

                <div>
                  <label className="field-label">STT Base URL</label>
                  <input
                    className="input-field"
                    value={sttBaseUrl}
                    onChange={(e) => setSttBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                  />
                </div>

                <div>
                  <label className="field-label">
                    API Key{' '}
                    {current?.stt.hasApiKey && !clearSttKey && (
                      <span style={{ color: '#6ee7b7' }}>
                        (Saved: {current.stt.apiKeyMasked})
                      </span>
                    )}
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="password"
                      className="input-field"
                      value={sttApiKey}
                      onChange={(e) => {
                        setSttApiKey(e.target.value);
                        setClearSttKey(false);
                      }}
                      placeholder="Paste STT API key"
                    />
                    {current?.stt.hasApiKey && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setClearSttKey(true);
                          setSttApiKey('');
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {sttTestStatus && (
                <p
                  style={{
                    margin: '10px 0 0',
                    fontSize: '0.8rem',
                    color: sttTestStatus.ok ? '#6ee7b7' : '#fda4af',
                  }}
                >
                  {sttTestStatus.message}
                </p>
              )}
            </div>

            {current && (
              <div
                style={{
                  marginTop: 12,
                  fontSize: '0.78rem',
                  color: '#94a3b8',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 12,
                }}
              >
                <span>
                  <KeyRound size={12} style={{ verticalAlign: 'middle' }} /> Max duration:{' '}
                  {Math.round(current.limits.maxVideoDurationSec / 60)} min
                </span>
                <span>Chunk size: {Math.round(current.limits.audioChunkSeconds / 60)} min</span>
                <span>Rate limit: {current.limits.rateLimitJobsPerHour} jobs/hr</span>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? 'Saving...' : 'Save Provider Settings'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

import { useState } from 'react';
import { BookOpen, HelpCircle, ListChecks, Sparkles } from 'lucide-react';
import type { StudyArtifact } from '@shared/types';
import { generateStudyApi } from '../api';

interface StudyPanelProps {
  transcriptId: string;
  activeLanguageCode: string;
  activeScriptText: string;
}

export function StudyPanel({
  transcriptId,
  activeLanguageCode,
  activeScriptText,
}: StudyPanelProps) {
  const [activeTab, setActiveTab] = useState<StudyArtifact['kind'] | null>(null);
  const [artifacts, setArtifacts] = useState<Partial<Record<StudyArtifact['kind'], StudyArtifact>>>(
    {},
  );
  const [loadingKind, setLoadingKind] = useState<StudyArtifact['kind'] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async (kind: StudyArtifact['kind'], forceRefresh = false) => {
    setActiveTab(kind);
    if (artifacts[kind] && !forceRefresh) return;

    setLoadingKind(kind);
    setError(null);
    try {
      const artifact = await generateStudyApi(transcriptId, {
        kind,
        languageCode: activeLanguageCode !== 'original' ? activeLanguageCode : undefined,
        sourceText: activeScriptText,
        forceRefresh,
      });
      setArtifacts((prev) => ({ ...prev, [kind]: artifact }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingKind(null);
    }
  };

  const current = activeTab ? artifacts[activeTab] : undefined;

  return (
    <div className="study-card">
      <div className="study-header">
        <div>
          <strong style={{ fontSize: '0.96rem' }}>AI Study &amp; Insights Studio</strong>
          <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
            Generate structured summaries, notes, or Q&amp;A strictly from this transcript.
          </div>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className={`btn btn-sm ${activeTab === 'summary' ? 'btn-primary' : ''}`}
            disabled={loadingKind !== null}
            onClick={() => void handleGenerate('summary')}
          >
            <Sparkles size={14} /> Generate AI Summary
          </button>
          <button
            type="button"
            className={`btn btn-sm ${activeTab === 'notes' ? 'btn-primary' : ''}`}
            disabled={loadingKind !== null}
            onClick={() => void handleGenerate('notes')}
          >
            <BookOpen size={14} /> Generate Notes
          </button>
          <button
            type="button"
            className={`btn btn-sm ${activeTab === 'qa' ? 'btn-primary' : ''}`}
            disabled={loadingKind !== null}
            onClick={() => void handleGenerate('qa')}
          >
            <HelpCircle size={14} /> Generate Q&amp;A
          </button>
        </div>
      </div>

      {loadingKind && (
        <p style={{ color: '#7dd3fc', fontSize: '0.88rem', margin: '6px 0' }}>
          Generating {loadingKind === 'qa' ? 'Questions & Answers' : loadingKind}...
        </p>
      )}

      {error && (
        <div className="status-card error" style={{ marginTop: 8 }}>
          <strong style={{ color: '#fda4af' }}>AI Generation Error:</strong>{' '}
          <span style={{ fontSize: '0.86rem' }}>{error}</span>
        </div>
      )}

      {current && !loadingKind && (
        <div className="study-content">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 8,
              fontSize: '0.76rem',
              color: '#94a3b8',
            }}
          >
            <span>
              Output in {current.languageName} • {current.provider} ({current.model})
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => activeTab && void handleGenerate(activeTab, true)}
            >
              <ListChecks size={13} /> Regenerate
            </button>
          </div>

          {current.kind === 'summary' && current.summary && (
            <>
              <p style={{ lineHeight: 1.65, marginTop: 4 }}>{current.summary.overview}</p>
              {current.summary.keyTakeaways.length > 0 && (
                <>
                  <h4>Key Takeaways</h4>
                  <ul>
                    {current.summary.keyTakeaways.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}

          {current.kind === 'notes' && current.notes && (
            <div>
              {current.notes.map((sec, idx) => (
                <div key={idx}>
                  <h4>{sec.heading}</h4>
                  <ul>
                    {sec.bullets.map((b, bIdx) => (
                      <li key={bIdx}>{b}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          {current.kind === 'qa' && current.qa && (
            <div>
              {current.qa.map((item, idx) => (
                <div className="qa-item" key={idx}>
                  <div className="qa-q">
                    Q{idx + 1}. {item.question}
                  </div>
                  <div className="qa-a">{item.answer}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

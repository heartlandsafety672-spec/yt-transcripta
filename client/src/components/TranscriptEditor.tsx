import { useMemo, useState } from 'react';
import { Columns, Clock, FileEdit, Search } from 'lucide-react';
import type { TranscriptRecord, TranscriptSegment, TranslationRecord } from '@shared/types';

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface TranscriptEditorProps {
  transcript: TranscriptRecord;
  translation?: TranslationRecord;
  editedOriginalText: string;
  onChangeOriginalText: (val: string) => void;
  editedTranslatedText: string;
  onChangeTranslatedText: (val: string) => void;
  showTimestamps: boolean;
  onToggleTimestamps: () => void;
}

export function TranscriptEditor({
  transcript,
  translation,
  editedOriginalText,
  onChangeOriginalText,
  editedTranslatedText,
  onChangeTranslatedText,
  showTimestamps,
  onToggleTimestamps,
}: TranscriptEditorProps) {
  const [sideBySide, setSideBySide] = useState(Boolean(translation));
  const [searchQuery, setSearchQuery] = useState('');

  const showSplit = Boolean(translation && sideBySide);

  const filterSegments = (segments: TranscriptSegment[]) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter(
      (s) =>
        s.text.toLowerCase().includes(q) ||
        (s.speaker && s.speaker.toLowerCase().includes(q)),
    );
  };

  const filteredOriginalSegs = useMemo(
    () => filterSegments(transcript.segments),
    [transcript.segments, searchQuery],
  );

  const filteredTranslatedSegs = useMemo(
    () => (translation ? filterSegments(translation.segments) : []),
    [translation, searchQuery],
  );

  const activeSingleIsTranslation = Boolean(translation && !sideBySide);

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="toolbar-card">
        <div className="toolbar-group">
          <button
            type="button"
            className={`btn btn-sm ${!showTimestamps ? 'btn-emerald' : ''}`}
            onClick={() => {
              if (showTimestamps) onToggleTimestamps();
            }}
          >
            <FileEdit size={14} /> Script Editor
          </button>
          <button
            type="button"
            className={`btn btn-sm ${showTimestamps ? 'btn-emerald' : ''}`}
            onClick={() => {
              if (!showTimestamps) onToggleTimestamps();
            }}
          >
            <Clock size={14} /> Timestamps ({transcript.segments.length})
          </button>

          {translation && (
            <button
              type="button"
              className={`btn btn-sm ${sideBySide ? 'btn-primary' : ''}`}
              onClick={() => setSideBySide((v) => !v)}
            >
              <Columns size={14} /> {sideBySide ? 'Side-by-Side On' : 'Side-by-Side'}
            </button>
          )}
        </div>

        {showTimestamps && (
          <div style={{ position: 'relative', minWidth: 220 }}>
            <Search
              size={14}
              color="#64748b"
              style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }}
            />
            <input
              type="text"
              className="input-field"
              style={{ padding: '6px 10px 6px 30px', fontSize: '0.82rem' }}
              placeholder="Filter segments..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        )}
      </div>

      <div className={`editor-grid ${showSplit ? 'split' : ''}`}>
        {(!activeSingleIsTranslation || showSplit) && (
          <div className="pane">
            <div className="pane-header">
              <span>Original — {transcript.originalLanguageName}</span>
              <span style={{ color: '#94a3b8', fontWeight: 400 }}>
                {transcript.wordCount.toLocaleString()} words
              </span>
            </div>

            {showTimestamps ? (
              <div className="segment-list">
                {filteredOriginalSegs.map((seg) => (
                  <div className="segment-row" key={seg.index}>
                    <span className="segment-time">{formatTime(seg.startMs)}</span>
                    <span className="segment-text">
                      {seg.speaker && <span className="speaker-tag">{seg.speaker}:</span>}
                      {seg.text}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <textarea
                className="editor-textarea"
                value={editedOriginalText}
                onChange={(e) => onChangeOriginalText(e.target.value)}
                spellCheck={false}
              />
            )}
          </div>
        )}

        {translation && (showSplit || activeSingleIsTranslation) && (
          <div className="pane">
            <div className="pane-header">
              <span>
                Translated — {translation.targetLanguageName}
                <span style={{ color: '#6ee7b7', marginLeft: 8, fontSize: '0.75rem' }}>
                  ({translation.model})
                </span>
              </span>
              <span style={{ color: '#94a3b8', fontWeight: 400 }}>
                {translation.wordCount.toLocaleString()} words
              </span>
            </div>

            {showTimestamps ? (
              <div className="segment-list">
                {filteredTranslatedSegs.map((seg) => (
                  <div className="segment-row" key={seg.index}>
                    <span className="segment-time">{formatTime(seg.startMs)}</span>
                    <span className="segment-text">
                      {seg.speaker && <span className="speaker-tag">{seg.speaker}:</span>}
                      {seg.text}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <textarea
                className="editor-textarea"
                value={editedTranslatedText}
                onChange={(e) => onChangeTranslatedText(e.target.value)}
                spellCheck={false}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

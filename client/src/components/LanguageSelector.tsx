import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Globe } from 'lucide-react';
import type { LanguageOption } from '@shared/types';

interface LanguageSelectorProps {
  languages: LanguageOption[];
  value: string;
  onChange: (code: string) => void;
  includeOriginalOption?: boolean;
  disabled?: boolean;
}

export function LanguageSelector({
  languages,
  value,
  onChange,
  includeOriginalOption = true,
  disabled = false,
}: LanguageSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const selectedLabel = useMemo(() => {
    if (value === 'original') return 'Original Language (Auto)';
    const match = languages.find((l) => l.code.toLowerCase() === value.toLowerCase());
    return match ? match.name : value;
  }, [languages, value]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return languages;
    return languages.filter(
      (l) =>
        l.name.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q) ||
        (l.nativeName && l.nativeName.toLowerCase().includes(q)),
    );
  }, [languages, query]);

  return (
    <div className="lang-picker" ref={wrapRef}>
      <button
        type="button"
        className="select-field"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          cursor: disabled ? 'not-allowed' : 'pointer',
          textAlign: 'left',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, overflow: 'hidden' }}>
          <Globe size={15} color="#38bdf8" style={{ flexShrink: 0 }} />
          <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {selectedLabel}
          </span>
        </span>
        <ChevronDown size={15} color="#94a3b8" style={{ flexShrink: 0 }} />
      </button>

      {open && (
        <div className="lang-dropdown">
          <div style={{ padding: '4px 4px 8px' }}>
            <input
              type="text"
              className="input-field"
              style={{ padding: '8px 10px', fontSize: '0.84rem' }}
              placeholder="Search language or type custom..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>

          {includeOriginalOption && !query.trim() && (
            <button
              type="button"
              className={`lang-option ${value === 'original' ? 'active' : ''}`}
              onClick={() => {
                onChange('original');
                setOpen(false);
                setQuery('');
              }}
            >
              <span>Original Language (Auto-detect)</span>
              <span style={{ fontSize: '0.72rem', color: '#38bdf8' }}>Default</span>
            </button>
          )}

          {filtered.map((lang) => (
            <button
              key={lang.code}
              type="button"
              className={`lang-option ${value.toLowerCase() === lang.code.toLowerCase() ? 'active' : ''}`}
              onClick={() => {
                onChange(lang.code);
                setOpen(false);
                setQuery('');
              }}
            >
              <span>
                {lang.name}
                {lang.nativeName && lang.nativeName !== lang.name ? (
                  <span style={{ color: '#94a3b8', marginLeft: 6, fontSize: '0.8rem' }}>
                    {lang.nativeName}
                  </span>
                ) : null}
              </span>
              <span style={{ fontSize: '0.72rem', color: '#64748b' }}>{lang.code}</span>
            </button>
          ))}

          {query.trim() && filtered.length === 0 && (
            <button
              type="button"
              className="lang-option"
              onClick={() => {
                onChange(query.trim());
                setOpen(false);
                setQuery('');
              }}
            >
              <span>Use custom language: &ldquo;{query.trim()}&rdquo;</span>
              <span style={{ fontSize: '0.72rem', color: '#38bdf8' }}>Custom</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

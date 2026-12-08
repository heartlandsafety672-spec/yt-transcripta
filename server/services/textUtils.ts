import type { TranscriptSegment } from '../../shared/types.js';

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let count = 0;
  for (const seg of wordSegmenter.segment(trimmed)) {
    if (seg.isWordLike) count++;
  }
  return count;
}

export function formatTimestamp(ms: number, separator: ',' | '.' = '.'): string {
  const clamped = Math.max(0, Math.floor(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1_000);
  const millis = clamped % 1_000;
  return (
    String(hours).padStart(2, '0') +
    ':' +
    String(minutes).padStart(2, '0') +
    ':' +
    String(seconds).padStart(2, '0') +
    separator +
    String(millis).padStart(3, '0')
  );
}

export function formatReadableTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Groups timestamped segments into coherent paragraphs while preserving speaker changes,
 * natural speech pauses (> 1800ms), and terminal punctuation cadence.
 */
export function buildParagraphsFromSegments(segments: TranscriptSegment[]): string[] {
  if (segments.length === 0) return [];

  const paragraphs: string[] = [];
  let buffer: string[] = [];
  let lastSpeaker: string | undefined;
  let lastEndMs = segments[0].startMs;
  let charCount = 0;

  const flush = () => {
    if (buffer.length === 0) return;
    const joined = buffer.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) paragraphs.push(joined);
    buffer = [];
    charCount = 0;
  };

  for (const seg of segments) {
    const cleanText = seg.text.replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;

    const pauseMs = seg.startMs - lastEndMs;
    const speakerChanged = Boolean(seg.speaker && seg.speaker !== lastSpeaker);
    const prevEndsSentence =
      buffer.length > 0 && /[.!?।॥؟。！？]["'”’)]*$/.test(buffer[buffer.length - 1]);

    if (
      buffer.length > 0 &&
      (speakerChanged || pauseMs > 1800 || (charCount >= 420 && prevEndsSentence))
    ) {
      flush();
    }

    const piece =
      seg.speaker && (buffer.length === 0 || speakerChanged)
        ? `${seg.speaker}: ${cleanText}`
        : cleanText;

    buffer.push(piece);
    charCount += piece.length;
    lastEndMs = Math.max(seg.endMs, seg.startMs);
    if (seg.speaker) lastSpeaker = seg.speaker;
  }

  flush();
  return paragraphs;
}

import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import type { TranscriptSegment } from '../../shared/types.js';
import { formatReadableTime, formatTimestamp } from './textUtils.js';

export interface ExportPayload {
  title: string;
  platformLabel: string;
  sourceUrl: string;
  originalLanguageName: string;
  outputLanguageName: string;
  durationSec?: number;
  includeTimestamps?: boolean;
  paragraphs: string[];
  segments: TranscriptSegment[];
}

export function generateTxtExport(payload: ExportPayload): string {
  const header = [
    payload.title,
    `Platform: ${payload.platformLabel}`,
    `Source: ${payload.sourceUrl}`,
    `Original Language: ${payload.originalLanguageName}`,
    `Output Language: ${payload.outputLanguageName}`,
    payload.durationSec ? `Duration: ${formatReadableTime(payload.durationSec * 1000)}` : null,
    '------------------------------------------------------------',
    '',
  ]
    .filter((line) => line !== null)
    .join('\n');

  if (payload.includeTimestamps && payload.segments.length > 0) {
    const body = payload.segments
      .map((s) => {
        const speaker = s.speaker ? `${s.speaker}: ` : '';
        return `[${formatReadableTime(s.startMs)}] ${speaker}${s.text}`;
      })
      .join('\n');
    return `${header}${body}\n`;
  }

  return `${header}${payload.paragraphs.join('\n\n')}\n`;
}

export function generateSrtExport(segments: TranscriptSegment[]): string {
  return (
    segments
      .map((s, idx) => {
        const speaker = s.speaker ? `${s.speaker}: ` : '';
        return `${idx + 1}\n${formatTimestamp(s.startMs, ',')} --> ${formatTimestamp(
          Math.max(s.endMs, s.startMs + 400),
          ',',
        )}\n${speaker}${s.text}`;
      })
      .join('\n\n') + '\n'
  );
}

export function generateVttExport(segments: TranscriptSegment[]): string {
  const cues = segments
    .map((s) => {
      const speaker = s.speaker ? `<v ${s.speaker}>` : '';
      return `${formatTimestamp(s.startMs, '.')} --> ${formatTimestamp(
        Math.max(s.endMs, s.startMs + 400),
        '.',
      )}\n${speaker}${s.text}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${cues}\n`;
}

function selectUnicodeFont(text: string): string | null {
  const candidates: Array<{ test: RegExp; paths: string[] }> = [
    {
      test: /[\u0900-\u097F]/, // Devanagari (Hindi, Marathi, etc.)
      paths: [
        '/system/fonts/NotoSansDevanagari-VF.ttf',
        '/system/fonts/NotoSansDevanagariUI-VF.ttf',
        '/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf',
      ],
    },
    {
      test: /[\u0980-\u09FF]/, // Bengali / Assamese
      paths: [
        '/system/fonts/NotoSansBengali-VF.ttf',
        '/system/fonts/NotoSansBengaliUI-VF.ttf',
      ],
    },
    {
      test: /[\u0B80-\u0BFF]/, // Tamil
      paths: ['/system/fonts/NotoSansTamil-VF.ttf'],
    },
    {
      test: /[\u0C00-\u0C7F]/, // Telugu
      paths: ['/system/fonts/NotoSansTelugu-VF.ttf'],
    },
    {
      test: /[\u0D00-\u0D7F]/, // Malayalam
      paths: ['/system/fonts/NotoSansMalayalam-VF.ttf'],
    },
    {
      test: /[\u0600-\u06FF]/, // Arabic / Urdu
      paths: ['/system/fonts/NotoNaskhArabic-Regular.ttf'],
    },
    {
      test: /.*/,
      paths: [
        '/system/fonts/Roboto-Regular.ttf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      ],
    },
  ];

  for (const group of candidates) {
    if (group.test.test(text)) {
      for (const p of group.paths) {
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

export async function generatePdfBuffer(payload: ExportPayload): Promise<Buffer> {
  const combinedSample = `${payload.title}\n${payload.paragraphs.slice(0, 5).join('\n')}`;
  const customFontPath = selectUnicodeFont(combinedSample);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      info: {
        Title: payload.title,
        Creator: 'YT Transcripta',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    let activeFont = 'Helvetica';
    if (customFontPath) {
      try {
        doc.registerFont('UnicodeBody', customFontPath);
        activeFont = 'UnicodeBody';
      } catch {
        activeFont = 'Helvetica';
      }
    }

    doc.font(activeFont).fontSize(18).fillColor('#111827').text(payload.title, {
      align: 'left',
    });

    doc.moveDown(0.5);
    doc
      .font(activeFont)
      .fontSize(9.5)
      .fillColor('#4b5563')
      .text(
        [
          `Platform: ${payload.platformLabel}`,
          `Original: ${payload.originalLanguageName}`,
          `Output: ${payload.outputLanguageName}`,
          payload.durationSec ? `Duration: ${formatReadableTime(payload.durationSec * 1000)}` : '',
        ]
          .filter(Boolean)
          .join('  •  '),
      );

    doc
      .font(activeFont)
      .fontSize(8.5)
      .fillColor('#6b7280')
      .text(payload.sourceUrl);

    doc.moveDown(0.75);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#e5e7eb').stroke();
    doc.moveDown(0.9);

    doc.font(activeFont).fontSize(11).fillColor('#1f2937');

    if (payload.includeTimestamps && payload.segments.length > 0) {
      for (const seg of payload.segments) {
        const prefix = `[${formatReadableTime(seg.startMs)}] ${seg.speaker ? `${seg.speaker}: ` : ''}`;
        doc.text(`${prefix}${seg.text}`, { lineGap: 3 });
        doc.moveDown(0.35);
      }
    } else {
      for (const para of payload.paragraphs) {
        doc.text(para, { lineGap: 4 });
        doc.moveDown(0.65);
      }
    }

    doc.end();
  });
}

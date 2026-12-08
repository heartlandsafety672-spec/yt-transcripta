import type { CaptionTrackInfo, LanguageOption } from '../../shared/types.js';

// Full ISO-639-1 two-letter language codes resolved dynamically via Intl.DisplayNames
const ISO_639_1_CODES = [
  'en', 'hi', 'bn', 'ta', 'te', 'mr', 'gu', 'pa', 'ur', 'ml', 'kn', 'or', 'as',
  'es', 'fr', 'de', 'pt', 'ar', 'zh', 'ja', 'ko', 'ru', 'id', 'tr',
  'af', 'sq', 'am', 'hy', 'az', 'eu', 'be', 'bs', 'bg', 'my', 'ca', 'hr', 'cs',
  'da', 'nl', 'et', 'fi', 'gl', 'ka', 'el', 'ht', 'ha', 'he', 'hu', 'is', 'ig',
  'ga', 'it', 'jv', 'kk', 'km', 'rw', 'ky', 'lo', 'lv', 'lt', 'lb', 'mk', 'mg',
  'ms', 'mt', 'mi', 'mn', 'ne', 'no', 'ny', 'ps', 'fa', 'pl', 'ro', 'sm', 'gd',
  'sr', 'sn', 'sd', 'si', 'sk', 'sl', 'so', 'st', 'su', 'sw', 'sv', 'tg', 'tt',
  'th', 'ti', 'to', 'tk', 'uk', 'uz', 'vi', 'cy', 'xh', 'yi', 'yo', 'zu',
];

const englishNames = new Intl.DisplayNames(['en'], { type: 'language' });

export function resolveLanguageName(code: string): string {
  const normalized = code.trim().toLowerCase();
  if (normalized === 'hinglish' || normalized === 'hi-latn') {
    return 'Hinglish (Hindi-English Roman)';
  }
  if (normalized === 'hi-conv') {
    return 'Hindi (Conversational)';
  }
  try {
    const name = englishNames.of(normalized);
    if (name && name.toLowerCase() !== normalized) return name;
  } catch {
    // ignore invalid tag
  }
  return code;
}

function getNativeName(code: string): string | undefined {
  try {
    const nativeFormatter = new Intl.DisplayNames([code], { type: 'language' });
    const val = nativeFormatter.of(code);
    if (val && val.toLowerCase() !== code.toLowerCase()) return val;
  } catch {
    return undefined;
  }
  return undefined;
}

export function buildDynamicLanguageList(options?: {
  providerLanguages?: LanguageOption[];
  captionTracks?: CaptionTrackInfo[];
}): LanguageOption[] {
  const seen = new Map<string, LanguageOption>();

  // 1. Style/register variants supported by our translation engine
  const styleVariants: LanguageOption[] = [
    {
      code: 'hinglish',
      name: 'Hinglish (Romanized Hindi-English)',
      nativeName: 'Hinglish',
      source: 'style',
      isStyleVariant: true,
    },
    {
      code: 'hi-conv',
      name: 'Hindi (Natural Conversational)',
      nativeName: 'बोलचाल की हिंदी',
      source: 'style',
      isStyleVariant: true,
    },
  ];
  for (const item of styleVariants) {
    seen.set(item.code.toLowerCase(), item);
  }

  // 2. Provider-reported languages take precedence when available
  for (const pLang of options?.providerLanguages ?? []) {
    const key = pLang.code.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, pLang);
    }
  }

  // 3. Languages discovered on the video's caption tracks
  for (const track of options?.captionTracks ?? []) {
    const key = track.lang.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, {
        code: track.lang,
        name: track.name || resolveLanguageName(track.lang),
        nativeName: getNativeName(track.lang),
        source: 'caption',
      });
    }
  }

  // 4. Full dynamic ISO-639-1 catalog via Intl.DisplayNames
  for (const code of ISO_639_1_CODES) {
    const key = code.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, {
        code,
        name: resolveLanguageName(code),
        nativeName: getNativeName(code),
        source: 'iso',
      });
    }
  }

  return Array.from(seen.values());
}

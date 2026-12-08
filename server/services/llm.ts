import { getInternalProviderSettings } from '../db.js';
import { MediaAccessError } from './captions.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function checkLlmAvailability(): { available: boolean; reason?: string } {
  const { llm } = getInternalProviderSettings();
  if (!llm.baseUrl) {
    return { available: false, reason: 'No LLM provider endpoint is configured in Settings.' };
  }
  const isLocal =
    llm.baseUrl.includes('127.0.0.1') ||
    llm.baseUrl.includes('localhost') ||
    llm.baseUrl.includes('0.0.0.0');

  if (!llm.apiKey && !isLocal && llm.provider !== 'freellmapi') {
    return {
      available: false,
      reason: `An API key is required for ${llm.provider} (${llm.baseUrl}). Configure it in Settings or switch to your local FreeLLMAPI proxy.`,
    };
  }
  return { available: true };
}

export async function discoverLlmCapabilities(): Promise<{
  reachable: boolean;
  models: string[];
  error?: string;
}> {
  const { llm } = getInternalProviderSettings();
  const headers: Record<string, string> = {};
  if (llm.apiKey) headers.Authorization = `Bearer ${llm.apiKey}`;

  try {
    const res = await fetch(`${llm.baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(6_000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return {
        reachable: false,
        models: [llm.model].filter(Boolean),
        error: `HTTP ${res.status}${body ? `: ${body.slice(0, 140)}` : ''}`,
      };
    }

    const data = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };

    const rawIds = [
      ...(data.data || []).map((m) => m.id || ''),
      ...(data.models || []).map((m) => m.id || m.name || ''),
    ].filter(Boolean);

    const unique = Array.from(new Set(rawIds));
    if (llm.provider === 'freellmapi' && !unique.includes('auto')) {
      unique.unshift('auto');
    }

    return {
      reachable: true,
      models: unique.length > 0 ? unique : [llm.model || 'auto'],
    };
  } catch (err) {
    return {
      reachable: false,
      models: [llm.model].filter(Boolean),
      error:
        llm.provider === 'freellmapi'
          ? `Cannot reach FreeLLMAPI at ${llm.baseUrl}. Start it with "sh ~/projects/freellmapi/start-android.sh" or configure another provider in Settings.`
          : (err as Error).message,
    };
  }
}

export async function callLlmChat(
  messages: ChatMessage[],
  options?: { temperature?: number; maxTokens?: number; modelOverride?: string },
): Promise<{ content: string; provider: string; model: string }> {
  const availability = checkLlmAvailability();
  if (!availability.available) {
    throw new MediaAccessError('LLM_UNAVAILABLE', availability.reason!);
  }

  const { llm } = getInternalProviderSettings();
  const model = options?.modelOverride || llm.model || 'auto';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (llm.apiKey) {
    headers.Authorization = `Bearer ${llm.apiKey}`;
  }
  if (llm.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'http://localhost:5178';
    headers['X-Title'] = 'YT Transcripta';
  }

  let res: Response;
  try {
    res = await fetch(`${llm.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        temperature: options?.temperature ?? 0.2,
        max_tokens: options?.maxTokens ?? 4096,
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    throw new MediaAccessError(
      'LLM_UNAVAILABLE',
      `Failed to connect to LLM provider (${llm.baseUrl}).`,
      (err as Error).message,
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new MediaAccessError(
      'LLM_UNAVAILABLE',
      `LLM provider returned HTTP ${res.status}.`,
      errText.slice(0, 300),
    );
  }

  const data = (await res.json()) as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
  };

  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new MediaAccessError(
      'LLM_UNAVAILABLE',
      'LLM provider returned an empty response.',
    );
  }

  return {
    content,
    provider: llm.provider,
    model: data.model || model,
  };
}

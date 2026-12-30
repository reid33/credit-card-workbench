import type { AiEngineConfig } from './copilot';

export type GeminiErrorKind = 'missing_key' | 'invalid_key' | 'forbidden' | 'model_not_found' | 'rate_limited'
  | 'timeout' | 'network' | 'empty_response' | 'safety_blocked' | 'unknown';

const messages: Record<GeminiErrorKind, string> = {
  missing_key: '尚未填写 Gemini API Key，请在 AI 引擎设置中填写。',
  invalid_key: 'Gemini API Key 无效，请检查密钥是否正确或已过期。',
  forbidden: 'Gemini 访问权限受限或当前地区不可用，请检查项目权限和服务可用地区。',
  model_not_found: 'Gemini 模型不存在或不可用，请检查模型名称。',
  rate_limited: 'Gemini 请求频率或额度超限，请稍后重试或检查可用额度。',
  timeout: 'Gemini 请求超时，请检查网络后重试。',
  network: '网络连接失败，无法访问 Gemini，请检查网络后重试。',
  empty_response: 'Gemini 未返回有效回答，请重试。',
  safety_blocked: 'Gemini 安全策略拦截了本次内容，请调整提问后重试。',
  unknown: 'Gemini 服务异常，请稍后重试。',
};

// Never surface provider payloads, URLs or thrown transport messages: any of them may echo a key.
export class GeminiRequestError extends Error {
  constructor(readonly kind: GeminiErrorKind, readonly status?: number) {
    super(messages[kind] + (status ? `（HTTP ${status}）` : ''));
    this.name = 'GeminiRequestError';
  }
}

const httpErrors: Partial<Record<number, GeminiErrorKind>> = {
  400: 'invalid_key', 401: 'invalid_key', 403: 'forbidden', 404: 'model_not_found', 429: 'rate_limited',
};

type Message = { role: 'user' | 'assistant'; content: string };
type Candidate = { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } };

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export async function callGemini(config: AiEngineConfig, history: readonly Message[], system?: string, timeoutMs = 45000): Promise<string> {
  const key = config.geminiApiKey?.trim();
  if (!key) throw new GeminiRequestError('missing_key');

  try {
    const model = encodeURIComponent(config.geminiModel?.trim() || DEFAULT_GEMINI_MODEL);
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
        contents: history.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
        // The command parser has no system instruction and requires a JSON response.
        generationConfig: system ? { temperature: 0.1 } : { responseMimeType: 'application/json', temperature: 0 },
      }),
    });
    if (!response.ok) throw new GeminiRequestError(httpErrors[response.status] ?? 'unknown', response.status);

    const json = await response.json();
    const candidate: Candidate | undefined = json?.candidates?.[0];
    if (json?.promptFeedback?.blockReason || candidate?.finishReason === 'SAFETY') {
      throw new GeminiRequestError('safety_blocked');
    }
    const text = candidate?.content?.parts?.filter(part => !part.thought && typeof part.text === 'string')
      .map(part => part.text).join('').trim();
    if (!text) throw new GeminiRequestError('empty_response');
    return text;
  } catch (error) {
    if (error instanceof GeminiRequestError) throw error;
    const name = (error as { name?: string } | null)?.name;
    if (name === 'AbortError' || name === 'TimeoutError') throw new GeminiRequestError('timeout');
    if (name === 'SyntaxError') throw new GeminiRequestError('empty_response');
    throw new GeminiRequestError('network');
  }
}

export interface GeminiConnectionResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  errorKind?: GeminiErrorKind;
}

export async function testGeminiConnection(config: AiEngineConfig): Promise<GeminiConnectionResult> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  try {
    await callGemini(config, [{ role: 'user', content: 'ping' }], '只回复 OK。', 15000);
    return { ok: true, latencyMs: elapsed(), message: 'Gemini 已连接' };
  } catch (error) {
    const failure = error instanceof GeminiRequestError ? error : new GeminiRequestError('unknown');
    return { ok: false, latencyMs: elapsed(), message: failure.message, errorKind: failure.kind };
  }
}

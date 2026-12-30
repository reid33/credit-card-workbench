import { afterEach, describe, expect, it, vi } from 'vitest';
import { callGemini, GeminiRequestError, testGeminiConnection } from './geminiClient';

const placeholder = 'test-only-placeholder';
const config = { provider: 'gemini', geminiApiKey: ` ${placeholder} `, geminiModel: 'test model' } as const;
const messages = [{ role: 'user', content: '测试' }] as const;
const fetchMock = () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Gemini request diagnostics', () => {
  it('rejects a missing key before attempting either kind of request', async () => {
    const fetch = fetchMock();
    const empty = { ...config, geminiApiKey: '  ' };
    await expect(callGemini(empty, messages)).rejects.toMatchObject({ kind: 'missing_key' });
    expect(await testGeminiConnection(empty)).toMatchObject({ ok: false, errorKind: 'missing_key', message: expect.stringContaining('填写') });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'invalid_key', '无效'], [401, 'invalid_key', '无效'], [403, 'forbidden', '权限'],
    [404, 'model_not_found', '模型'], [429, 'rate_limited', '额度'], [503, 'unknown', '服务异常'],
  ] as const)('maps HTTP %i and discards provider echoes', async (status, kind, hint) => {
    fetchMock().mockResolvedValue(Response.json({ error: { message: placeholder } }, { status, statusText: placeholder }));
    const error = await callGemini(config, messages).catch(reason => reason);
    expect(error).toBeInstanceOf(GeminiRequestError);
    expect(error).toMatchObject({ status, kind, message: expect.stringContaining(hint) });
    expect(`${error.stack}${JSON.stringify(error)}`).not.toContain(placeholder);
    const result = await testGeminiConnection(config);
    expect(result).toMatchObject({ ok: false, errorKind: kind, message: error.message });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it.each([
    ['AbortError', 'timeout'], ['TimeoutError', 'timeout'], ['TypeError', 'network'], ['Error', 'network'],
  ])('classifies %s without forwarding the raw transport message', async (name, kind) => {
    fetchMock().mockRejectedValue(Object.assign(new Error(placeholder), { name }));
    const result = await testGeminiConnection(config);
    expect(result).toMatchObject({ ok: false, errorKind: kind });
    expect(result.message).toMatch(kind === 'timeout' ? /超时/ : /网络/);
    expect(JSON.stringify(result)).not.toContain(placeholder);
  });

  it.each([
    [{ candidates: [] }, 'empty_response'],
    [{ candidates: [{ content: { parts: [{ text: '  ' }] } }] }, 'empty_response'],
    [{ candidates: [], promptFeedback: { blockReason: 'SAFETY' } }, 'safety_blocked'],
    [{ candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'partial' }] } }] }, 'safety_blocked'],
  ] as const)('distinguishes empty completions from safety blocks (%#)', async (payload, kind) => {
    fetchMock().mockResolvedValue(Response.json(payload));
    await expect(callGemini(config, messages)).rejects.toMatchObject({ kind });
  });

  it('allows 45s for analysis, limits probes to 15s and honors explicit timeouts', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    fetchMock().mockImplementation(async () => Response.json({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
    await callGemini(config, messages, '私人财务总监');
    await testGeminiConnection(config);
    await callGemini(config, messages, undefined, 5000);
    expect(timeout.mock.calls).toEqual([[45000], [15000], [5000]]);
  });

  it('probes only the chosen model with a constant payload and measures elapsed time', async () => {
    const fetch = fetchMock().mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }));
    vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(137);
    expect(await testGeminiConnection(config)).toEqual({ ok: true, latencyMs: 37, message: 'Gemini 已连接' });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toMatch(/models\/test%20model:generateContent$/);
    expect(options?.headers).toMatchObject({ 'x-goog-api-key': placeholder });
    expect(`${url}${options?.body}`).not.toContain(placeholder);
    expect(JSON.parse(String(options?.body))).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      systemInstruction: { parts: [{ text: '只回复 OK。' }] }, generationConfig: { temperature: 0.1 },
    });
  });

  it('joins answer parts without exposing model thoughts', async () => {
    fetchMock().mockResolvedValue(Response.json({ candidates: [{ content: { parts: [
      { thought: true, text: 'internal' }, { text: ' 结论' }, { text: '与建议 ' },
    ] } }] }));
    expect(await callGemini(config, messages, '系统提示')).toBe('结论与建议');
  });
});

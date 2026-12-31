// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAiConfig, saveAiConfig } from '../domain';
import { IndexedDbRepository, type StorageMode } from '../storage';
import { DEMO_DATA } from '../storage/demoData';
import { LedgerContext } from './context';
import { PrivacyContext } from './privacy';
import { QuickBooking } from './QuickBooking';

let root: Root;
let host: HTMLDivElement;
const updateData = vi.fn(async () => {});
const fetchMock = vi.fn<typeof globalThis.fetch>();
const gemini = { provider: 'gemini', geminiApiKey: 'test-only-placeholder' } as const;
const completion = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock.mockReset());
  updateData.mockClear();
  localStorage.clear(); sessionStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear(); sessionStorage.clear();
  vi.unstubAllGlobals();
});

async function render(mode: StorageMode = 'demo', hidden = false, dataRevision?: number) {
  const value = { data: DEMO_DATA, dataRevision, repository: new IndexedDbRepository(mode), mode, updateData, notify: vi.fn() };
  await act(async () => root.render(<MemoryRouter><LedgerContext.Provider value={value}>
    <PrivacyContext.Provider value={hidden}><QuickBooking toolbar /></PrivacyContext.Provider>
  </LedgerContext.Provider></MemoryRouter>));
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const log = () => dialog().querySelector<HTMLElement>('[role="log"]');
const status = () => dialog().querySelector('[role="status"]')?.textContent;
const button = (label: string) => {
  const node = Array.from(document.querySelectorAll('button')).find(item =>
    item.getAttribute('aria-label') === label || item.textContent?.includes(label));
  expect(node, label).toBeDefined();
  return node!;
};
const click = async (label: string) => act(async () => button(label).click());
const open = async () => { await render(); await click('快速记账'); };
async function fill(value: string, selector = 'textarea') {
  const field = dialog().querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('QuickBooking financial director', () => {
  it('keeps provider choices independent when switching from a configured Gemini advisor', async () => {
    saveAiConfig(gemini);
    await open();
    await click('AI 引擎设置');
    await click('记一笔 / 教规则');
    expect(button('纯本地引擎').getAttribute('aria-pressed')).toBe('true');
    await fill('所有亲密付算在老婆头上');
    await click('解析预览');
    expect(fetchMock).not.toHaveBeenCalled();
    await click('本机 Ollama 大模型');
    expect(readAiConfig()).toMatchObject({ provider: 'gemini', bookingProvider: 'ollama' });
    await click('问问财务总监');
    expect(button('Google 免费 Gemini').getAttribute('aria-pressed')).toBe('true');
  });

  it('sends every input including numbers and commands directly to read-only chat via the button or Enter', async () => {
    saveAiConfig(gemini);
    fetchMock.mockImplementation(async () => completion('请先核对 C01。'));
    await open();
    expect(button('问问财务总监').getAttribute('aria-pressed')).toBe('true');
    const questions = ['把 11 张卡精简到 5 张，优先销哪些？', '香港消费 3000 港币刷哪张卡划算？', '今天打车花了 35 元', '所有亲密付算在老婆头上'];
    for (const [i, question] of questions.entries()) {
      await fill(question);
      if (i % 2) {
        await act(async () => {
          dialog().querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
      } else await click('发送提问');
      expect(fetchMock).toHaveBeenCalledTimes(i + 1);
      const request = JSON.parse(String(fetchMock.mock.calls[i][1]?.body));
      expect(request.systemInstruction.parts[0].text).toContain('私人财务总监');
      expect(request.contents).toHaveLength(i * 2 + 1);
      expect(log()?.textContent).toContain(question);
      expect(log()?.textContent).toContain('请先核对 星海银行 星海臻享白金卡');
      expect(dialog().textContent).not.toMatch(/解析预览|确认整批入账|确认执行|整批撤销/);
    }
    expect(updateData).not.toHaveBeenCalled();
  });

  it('previews drafts and rules only in booking mode and retains explicit confirmation and undo', async () => {
    await open();
    await click('记一笔 / 教规则');
    await fill('今天打车花了 35 元');
    await click('解析预览');
    expect(dialog().textContent).toContain('确认整批入账 · 1 笔');
    expect(log()).toBeNull();
    await fill('所有亲密付算在老婆头上');
    await click('解析预览');
    expect(dialog().textContent).toContain('智能规则学习与批量归类预览');
    expect(dialog().textContent).toContain('匹配 3 笔 · 跳过人工确认 3 笔 · 跳过单位垫付 0 笔 · 实际修改 0 笔');
    const override = dialog().querySelector<HTMLInputElement>('section input[type="checkbox"]')!;
    expect(override.checked).toBe(false);
    await act(async () => override.click());
    expect(dialog().textContent).toContain('跳过人工确认 0 笔 · 跳过单位垫付 0 笔 · 实际修改 3 笔');
    expect(updateData).not.toHaveBeenCalled();
    await click('确认执行');
    expect(updateData).toHaveBeenCalledTimes(1);
    await click('问问财务总监');
    expect(dialog().textContent).not.toMatch(/撤销上次对话操作|确认执行/);
    await click('记一笔 / 教规则');
    await click('撤销上次对话操作');
    expect(updateData).toHaveBeenLastCalledWith(DEMO_DATA, undefined);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([1, 2])('only undoes an intelligent edit at its own committed revision (current: %i)', async revision => {
    await render('demo', false, 0);
    await click('快速记账');
    await click('记一笔 / 教规则');
    await fill('所有亲密付算在老婆头上');
    await click('解析预览');
    await click('确认执行');
    expect(updateData).toHaveBeenCalledWith(expect.objectContaining({ categoryRules: expect.any(Array) }), 0);
    await render('demo', false, revision);
    await click('撤销上次对话操作');
    if (revision === 1) {
      expect(updateData).toHaveBeenLastCalledWith(DEMO_DATA, 1);
      expect(dialog().textContent).toContain('已撤销');
    } else {
      expect(updateData).toHaveBeenCalledTimes(1);
      expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('撤销冲突');
    }
  });

  it('enables Gemini on key entry, tests without financial data and resets diagnostics after edits', async () => {
    await open();
    await click('AI 引擎设置');
    expect(status()).toBe('未测试');
    const key = 'input[type="password"]';
    await fill('  ', key);
    expect(readAiConfig().provider).toBe('local');
    await fill(gemini.geminiApiKey, key);
    expect(readAiConfig().provider).toBe('gemini');
    expect(button('Google 免费 Gemini').getAttribute('aria-pressed')).toBe('true');
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(completion('OK')).mockResolvedValueOnce(new Response(null, { status: 404 }));
    await click('测试连接');
    expect(status()).toMatch(/^● 已连接（\d+ms）$/);
    expect(fetchMock.mock.calls[0][1]?.body).not.toMatch(/星海|C01|profile|¥|placeholder/);
    await fill('test-model', 'fieldset input:not([type])');
    expect(status()).toBe('未测试');
    await click('测试连接');
    expect(status()).toMatch(/连接失败：.*模型.*404/);
    await fill('another-test-placeholder', key);
    expect(status()).toBe('未测试');
    await click('纯本地引擎');
    expect(readAiConfig().provider).toBe('local');
    await click('本机 Ollama 大模型');
    expect(readAiConfig().provider).toBe('ollama');
  });

  it('ignores a late connection result for the previous key', async () => {
    saveAiConfig(gemini);
    let finish!: (result: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await open();
    await click('AI 引擎设置');
    await click('测试连接');
    expect(status()).toBe('测试中…');
    await fill('replacement-key-placeholder', 'input[type="password"]');
    await act(async () => finish(completion('OK')));
    expect(status()).toBe('未测试');
  });

  it('shows the diagnostic alone until the user opts into local calculation, including after reopening', async () => {
    saveAiConfig(gemini);
    fetchMock.mockResolvedValueOnce(new Response(gemini.geminiApiKey, { status: 429 }));
    await open();
    await click('我还有哪几张卡没还');
    expect(log()?.querySelector('[role="alert"]')?.textContent).toMatch(/Gemini 回答失败.*额度.*429/);
    expect(log()?.textContent).not.toMatch(/6,686|自动切换|test-only-placeholder/);
    expect(button('重试').disabled).toBe(false);
    await click('关闭');
    await click('快速记账');
    await click('改用本地精确核算');
    expect(log()?.textContent).toMatch(/本地精确核算.*总待还 ¥6,686.00/);
    expect(log()?.querySelector('[role="alert"]')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readAiConfig().provider).toBe('gemini');
    expect(JSON.stringify(sessionStorage)).not.toContain(gemini.geminiApiKey);
  });

  it('retries the original question once and replaces the failure without sending it as history', async () => {
    saveAiConfig(gemini);
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(completion('请核对 C02。'));
    await open();
    await click('哪张卡快扣年费');
    expect(log()?.textContent).toContain('网络连接失败');
    await click('重试');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]?.body).toBe(fetchMock.mock.calls[0][1]?.body);
    expect(log()?.children).toHaveLength(1);
    expect(log()?.textContent).toContain('请核对 云帆银行 云帆旅行卡');
    expect(log()?.textContent).not.toContain('重试');
  });

  it('persists a session by ledger mode, masks it in privacy mode and clears it across reopenings', async () => {
    await open();
    await fill('本月家庭净资产是多少？');
    await click('发送提问');
    const history = log()?.textContent;
    expect(history).toContain('本月家庭净资产是多少？');
    await click('关闭');
    await click('快速记账');
    expect(log()?.textContent).toBe(history);
    await render('personal');
    expect(log()).toBeNull();
    await render('demo', true);
    expect(log()?.textContent).toContain('提问内容已遮蔽');
    expect(log()?.textContent).not.toMatch(/本月家庭净资产是多少|¥\d/);
    await render();
    expect(log()?.textContent).toBe(history);
    await click('清空对话');
    await click('关闭');
    await click('快速记账');
    expect(log()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('isolates both stored conversations when switching ledgers with a demo reply in flight', async () => {
    saveAiConfig(gemini);
    let finish!: (result: Response) => void;
    fetchMock.mockResolvedValueOnce(completion('演示库消费分析'))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(completion('个人库精简建议'));
    const stored = (mode: StorageMode) => sessionStorage.getItem(`spendlens.advisor.history.${mode}`);
    await open();
    await click('帮我诊断近一年消费习惯');
    const demo = stored('demo');
    expect(demo).toContain('演示库消费分析');
    await click('今年大额花在哪');
    await render('personal');
    expect(stored('personal')).toBeNull();
    await click('这些卡怎么精简更划算？');
    const personal = stored('personal');
    expect(personal).toContain('个人库精简建议');
    expect(personal).not.toContain('演示库消费分析');
    await act(async () => finish(completion('迟到的演示库回答')));
    await render('demo');
    expect(log()?.textContent).toContain('演示库消费分析');
    expect(stored('demo')).toBe(demo);
    await render('personal');
    expect(log()?.textContent).toContain('个人库精简建议');
    expect(stored('personal')).toBe(personal);
  });

  it('does not restore a pending reply after the conversation is cleared', async () => {
    saveAiConfig(gemini);
    let finish!: (result: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await open();
    await click('今年大额花在哪');
    await click('清空对话');
    await act(async () => finish(completion('过期回答')));
    expect(log()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });
});

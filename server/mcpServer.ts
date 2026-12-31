import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import type { LedgerService } from './ledgerService';

const mode = { type: 'string', enum: ['personal', 'demo'], default: 'personal' };
const date = { type: 'string', format: 'date', description: 'YYYY-MM-DD' };
const querySchema = { type: 'object', properties: { mode, today: date }, additionalProperties: false };
const tools = [
  { name: 'get_today', description: '查询今日优先处理的账单、费用与数据提醒，附本机深链。', inputSchema: querySchema },
  { name: 'get_repayment_overview', description: '查询全卡正式待还和预估待还，按账单列出到期日与倒计时。', inputSchema: querySchema },
  { name: 'get_fee_findings', description: '查询可追回年费、循环利息风险、疑似杂费及数据质量问题。', inputSchema: querySchema },
  { name: 'get_financial_profile', description: '查询脱敏画像：资产现金流、卡片、消费、主体、异常费用和单位往来。', inputSchema: querySchema },
  {
    name: 'preview_repayment', description: '仅预览还款，不入账。正式账单用 statementId，预估账单用 period，二选一。',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['cardId', 'amountCents', 'paidDate'],
      properties: {
        mode, cardId: { type: 'string', minLength: 1 }, amountCents: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        paidDate: date, statementId: { type: 'string', minLength: 1 }, period: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' },
        dueDate: { ...date, description: '仅用于预估账单的到期日，YYYY-MM-DD' },
      },
      oneOf: [
        { required: ['statementId'], not: { anyOf: [{ required: ['period'] }, { required: ['dueDate'] }] } },
        { required: ['period'], not: { required: ['statementId'] } },
      ],
    },
  },
] as const;

type RpcId = string | number | null;
type Fields = Record<string, unknown>;
type Projections = {
  today: ReturnType<LedgerService['queryToday']>;
  repayments: ReturnType<LedgerService['queryRepaymentOverview']>;
  facts: ReturnType<LedgerService['queryFinancialFacts']>;
  profile: ReturnType<LedgerService['queryRedactedProfile']>;
  'repayments/preview': ReturnType<LedgerService['previewRepaymentCommand']>;
};

const isObject = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const isId = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function validPayment({ cardId, amountCents, paidDate, statementId, period, dueDate }: Fields) {
  if (!isId(cardId) || !isDate(paidDate) || typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents <= 0) return false;
  if (statementId !== undefined) return isId(statementId) && period === undefined && dueDate === undefined;
  return typeof period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(period)
    && (dueDate === undefined || (isDate(dueDate) && dueDate.slice(0, 7) >= period));
}

function error(id: RpcId, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function result<T>(id: RpcId, result: T) {
  return { jsonrpc: '2.0', id, result };
}

function output(id: RpcId, summary: string, structuredContent: Fields) {
  // Older MCP hosts only read text blocks, including the serialized plan.
  return result(id, { content: [{ type: 'text', text: summary }, { type: 'text', text: JSON.stringify(structuredContent) }], structuredContent });
}

class ToolError extends Error {}

function localOrigin(baseUrl: string) {
  // Check the literal authority too: URL normalizes alternative numeric IPv4 spellings.
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/?$/i.test(baseUrl) || !URL.canParse(baseUrl)) {
    throw new ToolError('LEDGER_SERVER_URL 仅允许 127.0.0.1 或 localhost 的本机 HTTP 回环地址。');
  }
  return new URL(baseUrl).origin;
}

const money = (cents: number) => `¥${(cents / 100).toFixed(2)}`;
const cardRef = (index: number) => `C${String(index + 1).padStart(2, '0')}`;
const decisionLabels = {
  reconcile: '银行对账差额', confirm: '声明还清待确认', missing: '缺失账单', points: '积分即将到期', benefit: '权益即将到期',
  category: '消费待归类', review: '大额消费待核实', duplicate: '疑似重复交易', valuation: '更新资产估值',
  formal: '正式账单待还', projected: '预估账单待核对', waiver: '请核对刷免进度', interest: '连续扣息风险',
  annual_fee: '年费待核对', quality: '账本数据待核对', empty: '导入第一份账单', coverage: '账单覆盖待完善', stable: '近期暂无待处理账单',
};

async function callTool(id: RpcId, params: Fields, baseUrl: string) {
  const tool = tools.find(item => item.name === params.name);
  if (!tool) return error(id, -32602, '未知工具，仅支持查询和还款预览。');
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isObject(args) || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key))) {
    return error(id, -32602, '工具参数无效或包含不支持的字段。');
  }
  const { mode = 'personal', today, ...payment } = args;
  if (mode !== 'personal' && mode !== 'demo') return error(id, -32602, 'mode 须为 personal 或 demo。');
  if (today !== undefined && !isDate(today)) return error(id, -32602, 'today 须为有效日期 YYYY-MM-DD。');
  if (tool.name === 'preview_repayment' && !validPayment(payment)) {
    return error(id, -32602, '请核对卡片、正整数分金额、还款日期，并指定唯一的正式账单或预估账期。');
  }

  try {
    const origin = localOrigin(baseUrl);
    const link = (route: string, revision: number) => `${origin}/#${route}${route.includes('?') ? '&' : '?'}mode=${mode}&revision=${revision}`;
    async function request<K extends keyof Projections>(resource: K): Promise<Projections[K]> {
      const url = new URL(`/api/v2/${mode}/${resource}`, origin);
      if (typeof today === 'string') url.searchParams.set('today', today);
      const preview = resource === 'repayments/preview';
      const response = await fetch(url, {
        redirect: 'error', signal: AbortSignal.timeout(10000),
        ...(preview ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payment) } : {}),
      });
      if (!response.ok) {
        throw new ToolError(preview && response.status === 400 ? '无法预览还款，请核对账单、日期和当前待还金额。'
          : `本机账本服务请求失败（HTTP ${response.status}）。`);
      }
      return response.json();
    }

    switch (tool.name) {
      case 'get_today': {
        const { revision, asOf, primary, secondary, overdue, projectedOverdue, coverage, facts } = await request('today');
        const refs = new Map(facts.repayment.cards.map(({ card }, index) => [card.id, cardRef(index)]));
        const brief = (item: typeof primary) => {
          // Local titles and reasons are display strings and may contain private card labels.
          const ref = item.cardId ? refs.get(item.cardId) ?? '信用卡' : undefined;
          const title = `${ref ? `${ref} · ` : ''}${decisionLabels[item.kind]}`;
          const reason = [item.dueDate && `${item.dueDate} 到期`, item.amountCents !== undefined && money(item.amountCents)]
            .filter(Boolean).join(' · ') || '请在本机界面查看详情。';
          return { kind: item.kind, title, reason, cardId: item.cardId, ref,
            statementId: item.kind === 'formal' ? item.statementId : undefined,
            period: item.kind === 'projected' ? item.bill.period : undefined,
            amountCents: item.amountCents, dueDate: item.dueDate, deepLink: link(item.targetRoute, revision) };
        };
        const focus = brief(primary);
        return output(id, `${asOf} 今日重点：${focus.title}。${focus.reason}\n${focus.deepLink}`,
          { mode, revision, asOf, primary: focus, secondary: secondary.map(brief), overdue, projectedOverdue, coverage });
      }
      case 'get_repayment_overview': {
        const { cards, revision, asOf, knownRemainingCents, projectedRemainingCents, totalDueCents, unbilledSpendCents,
          declaredPaidCents, confirmedPaidCents, projectedCount, urgentCount } = await request('repayments');
        const rows = cards.map((row, index) => ({
          cardId: row.card.id, ref: cardRef(index), knownRemainingCents: row.knownRemainingCents,
          formalDaysLeft: row.formalDaysLeft, projectedDaysLeft: row.projectedDaysLeft,
          projectedStatement: row.projectedStatement && { period: row.projectedStatement.period, dueDate: row.projectedStatement.dueDate,
            originalDueCents: row.projectedStatement.originalDueCents, remainingCents: row.projectedStatement.remainingCents,
            balanceCents: row.projectedStatement.balanceCents, transactionCount: row.projectedStatement.transactionCount,
            deductedRepaymentCents: row.projectedStatement.deductedRepaymentCents },
          openStatements: row.openStatements.map(({ statement, remainingCents, daysLeft }) => ({
            statementId: statement.id, period: statement.statementPeriod, dueDate: statement.dueDate, remainingCents, daysLeft,
          })),
        }));
        return output(id, `${asOf} 正式待还 ${money(knownRemainingCents)}，预估待核对 ${money(projectedRemainingCents)}。`
          + `7 天内到期或已逾期（含预估）${urgentCount} 张卡。`, { mode, revision, asOf, knownRemainingCents, projectedRemainingCents,
            totalDueCents, unbilledSpendCents, declaredPaidCents, confirmedPaidCents, projectedCount, urgentCount, cards: rows });
      }
      case 'get_fee_findings': {
        // /facts includes both diagnostics from one revision; never forward the raw fee rows.
        const { revision, asOf, fees, dataQuality } = await request('facts');
        return output(id, `${asOf} 可尝试追回年费 ${fees.recoverableAnnualFees.length} 笔，循环利息风险 ${fees.recurringInterestRisks.length} 张卡，`
          + `疑似杂费 ${fees.suspectedMiscFees.length} 笔，数据质量问题 ${dataQuality.length} 项。`,
          { mode, revision, asOf, ...fees, dataQuality: dataQuality.map(({ code, severity, cardId, diagnosis, suggestion }) =>
            ({ code, severity, cardId, diagnosis, suggestion })) });
      }
      case 'get_financial_profile': {
        const { revision, profile } = await request('profile');
        const { netWorth, surplus } = profile.assetsAndCashFlow;
        return output(id, `${profile.asOf} 脱敏财务画像：净资产 ${netWorth}，本月结余 ${surplus}，在用信用卡 ${profile.cards.length} 张。`,
          { mode, revision, asOf: profile.asOf, profile });
      }
      case 'preview_repayment': {
        const { preview, expectedRevision, asOf } = await request('repayments/preview');
        const { beforeCents, amountCents, remainingCents, period, dueDate, isPartial, originalDueCents, statementId, input } = preview;
        const confirmation = '请在本机界面确认后提交';
        const target = input.statementId ? `statement=${encodeURIComponent(input.statementId)}` : `card=${encodeURIComponent(input.cardId)}`;
        const deepLink = link(`/cards?tab=statements&month=${period}&${target}`, expectedRevision);
        return output(id, `${period} 还款预览：待还 ${money(beforeCents)}，本次 ${money(amountCents)}，还后剩余 ${money(remainingCents)}。`
          + `尚未入账，${confirmation}。\n${deepLink}`, { mode, asOf, expectedRevision, confirmation, deepLink,
            preview: { statementId, period, dueDate, originalDueCents, deductedRepaymentCents: preview.deductedRepaymentCents,
              beforeCents, amountCents, remainingCents, isPartial } });
      }
    }
  } catch (cause) {
    const text = cause instanceof ToolError ? cause.message : '无法连接本机账本服务，请先运行 npm run server 并检查 LEDGER_SERVER_URL。';
    return result(id, { isError: true, content: [{ type: 'text', text }] });
  }
}

export async function handleMcpMessage(msg: unknown, baseUrl = process.env.LEDGER_SERVER_URL ?? 'http://127.0.0.1:8787') {
  if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(null, -32600, '无效的 JSON-RPC 请求。');
  const { id, method, params = {} } = msg;
  if (id === undefined) return; // Notifications, including notifications/initialized, never receive a reply.
  if (id !== null && typeof id !== 'string' && typeof id !== 'number') return error(null, -32600, '无效的请求编号。');
  if (!isObject(params)) return error(id, -32602, '参数须为对象。');
  switch (method) {
    case 'initialize': return result(id, { protocolVersion: '2024-11-05', capabilities: { tools: {} },
      serverInfo: { name: 'spendlens-local', version: '1.0.0' } });
    case 'ping': return result<Record<string, never>>(id, {});
    case 'tools/list': return result(id, { tools });
    case 'tools/call': return callTool(id, params, baseUrl);
    default: return error(id, -32601, '未知的 JSON-RPC 方法。');
  }
}

async function main() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let message: unknown;
    try { message = JSON.parse(line); }
    catch {
      process.stdout.write(`${JSON.stringify(error(null, -32700, '无法解析 JSON。'))}\n`);
      continue;
    }
    const reply = await handleMcpMessage(message);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();

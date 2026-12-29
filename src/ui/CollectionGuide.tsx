import { ChartNoAxesCombined, Download, Landmark, MessageCircle, ShieldCheck, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, CardSurface, SectionHeading } from './components';

const guides = [
  { icon: Landmark, color: 'bg-indigo-50 text-indigo-700', name: '银行电子账单', steps: ['在银行 App 按账户、月份导出明细。', '分开消费和还款，核对账期与退款。', '按模板整理消费，独立录入对账余额。'], to: '/accounts', link: '银行对账' },
  { icon: Wallet, color: 'bg-blue-50 text-blue-700', name: '支付宝账单 CSV', steps: ['在「我的 → 账单」申请下载交易明细。', '本机解压，保留成功交易与退款。', '将交易对方映射为商户，按付款账户分表。'] },
  { icon: MessageCircle, color: 'bg-emerald-50 text-emerald-700', name: '微信账单 CSV', steps: ['在「服务 → 钱包 → 账单」下载对账单。', '去掉文件说明行，将交易时间转为日期。', '按支付方式核对银行侧重复项，再导入。'] },
  { icon: ChartNoAxesCombined, color: 'bg-violet-50 text-violet-700', name: '券商 / 理财持仓', steps: ['导出同一截止日的资产和持仓明细。', '核实币种、持仓成本、最新市值及可用资金。', '在持仓页逐项录入，现金绑定对应资金户。'], to: '/assets', link: '登记持仓' },
];

export const standardCsv = '\uFEFF日期,账期,商户,金额,类型,分类,来源\r\n2026-12-01,2026-12,虚构晨星咖啡,28.50,消费,餐饮,示例账户\r\n';

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([standardCsv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'SpendLens-标准消费流水模板.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

export function CollectionGuide() {
  return <CardSurface>
    <SectionHeading eyebrow="Collection guide" title="多平台数据采集与汇聚向导" action={<Button onClick={downloadTemplate}><Download size={16} />下载标准 CSV 模板</Button>} />
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{guides.map(({ name, icon: Icon, color, steps, to, link }) =>
      <section key={name} className="rounded-xl border border-slate-100 bg-slate-50/70 p-4">
        <h3 className="flex items-center gap-2 font-bold"><span className={`rounded-xl p-2 ${color}`}><Icon size={20} /></span>{name}</h3>
        <ol className="my-3 space-y-2 text-xs leading-5 text-slate-600">{steps.map((step, i) => <li key={step} className="flex gap-2"><b className="text-brand">0{i + 1}</b>{step}</li>)}</ol>
        {to && <Link className="text-xs font-bold text-brand hover:underline" to={to}>{link} →</Link>}
      </section>)}</div>
    <p className="mt-4 flex gap-2 text-xs font-medium leading-5 text-emerald-800"><ShieldCheck className="shrink-0" size={17} />纯本地解析，文件不会上传云端。消费流水按模板列名整理，金额单位为元，替换示例行后上传；收入和互转请在银行账户页登记。</p>
  </CardSurface>;
}

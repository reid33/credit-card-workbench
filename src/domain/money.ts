/** Parse a user-facing amount into integer cents without floating point arithmetic. */
export function parseMoneyToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('金额必须是有限数字');
    return Math.round(input * 100);
  }
  const normalized = input.trim().replace(/[¥￥,\s]/g, '');
  if (!normalized) throw new Error('金额不能为空');
  const negative = normalized.startsWith('(') && normalized.endsWith(')');
  const value = negative ? normalized.slice(1, -1) : normalized;
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) throw new Error(`无法识别金额：${input}`);
  const [yuan, fraction = ''] = value.replace('-', '').split('.');
  const cents = Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
  return (negative || value.startsWith('-')) ? -cents : cents;
}

export function formatCents(cents: number, withSign = false): string {
  const sign = cents < 0 ? '-' : withSign && cents > 0 ? '+' : '';
  const absolute = Math.abs(cents);
  return `${sign}¥${Math.floor(absolute / 100).toLocaleString('zh-CN')}.${String(absolute % 100).padStart(2, '0')}`;
}

export function sumCents(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

import { createContext, useContext } from 'react';
import { formatCents } from '../domain/money';

export const PRIVACY_KEY = 'wealth.hideAmounts';
export const MASK = '¥ •••••';
export const PrivacyContext = createContext(false);

export function readPrivacy() {
  try { return localStorage.getItem(PRIVACY_KEY) === '1'; } catch { return false; }
}

export function savePrivacy(hidden: boolean) {
  try { localStorage.setItem(PRIVACY_KEY, hidden ? '1' : '0'); } catch { /* Session state still works when storage is unavailable. */ }
}

// Reports and tasks can contain amounts embedded in prose, including signed and foreign values.
export function maskAmounts(text: string) {
  return text.replace(/[+\-−]?(?:[¥￥]|HK\$|\b(?:RMB|CNY|HKD|USD))\s*[+\-−]?\d[\d,]*(?:\.\d+)?万?|[+\-−]?\d[\d,]*(?:\.\d+)?(?=\s*万?元)/gi, MASK);
}

const visible = {
  hidden: false, formatCents, text: (value: string) => value,
  moneyTick: (cents: number) => Math.abs(cents) >= 1000000 ? `¥${Number((cents / 1000000).toFixed(1))}万` : `¥${cents / 100}`,
};
const concealed: typeof visible = { hidden: true, formatCents: () => MASK, text: maskAmounts, moneyTick: () => '•••' };
export const moneyDisplay = (hidden: boolean) => hidden ? concealed : visible;
export const usePrivacy = () => moneyDisplay(useContext(PrivacyContext));

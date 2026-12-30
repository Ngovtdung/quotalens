import type { CurrencyCode } from '../shared/types.js';

export interface NumberFormat {
  en: boolean;
  tokens(n: number): string;
  money(usd: number | null | undefined): string;
  count(n: number): string;
  pct(n: number): string;
}

const SYMBOLS: Record<CurrencyCode, string> = { USD: '$', VND: '₫', EUR: '€', JPY: '¥', CNY: '¥', GBP: '£' };
const UNITS: Array<[number, string]> = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const two = (n: number) => String(n).padStart(2, '0');

export function clock(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())} ${two(d.getDate())}/${two(d.getMonth() + 1)}`;
}

export function numberFormat({ en, currency, rate }: { en: boolean; currency: CurrencyCode; rate: number }): NumberFormat {
  const say = (n: number, min: number, max: number) =>
    n.toLocaleString(en ? 'en-US' : 'vi-VN', { minimumFractionDigits: min, maximumFractionDigits: max });
  return {
    en,
    count: (n) => say(n, 0, 0),
    pct: (n) => `${say(n, 0, 1)}%`,
    tokens(n) {
      if (!Number.isFinite(n)) return '0';
      const unit = UNITS.find(([size]) => n >= size * 0.99995);
      return unit ? `${say(n / unit[0], 0, 1)}${unit[1]}` : say(n, 0, 0);
    },
    money(usd) {
      if (usd === null || usd === undefined || !Number.isFinite(usd)) return '—';
      const v = usd * rate;
      const digits = currency === 'VND' || currency === 'JPY' || v === 0 || v >= 99.995 ? 0 : v >= 1 ? 2 : v >= 0.01 ? 3 : 4;
      const text = say(v, digits, digits);
      return en && currency !== 'VND' ? `${SYMBOLS[currency]}${text}` : `${text} ${SYMBOLS[currency]}`;
    },
  };
}

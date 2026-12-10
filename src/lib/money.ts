export const toCents = (dollars: number): number => Math.round(dollars * 100);

export function fmt(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "not readable";
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Money in any currency: "$1,200.00" for US dollars, "CAD 1,200.00" otherwise. */
export function fmtIn(cents: number | null | undefined, currency: string): string {
  if (currency === "USD" || cents === null || cents === undefined) return fmt(cents);
  return `${currency} ${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A unit rate in cents, kept to four decimal places so quantity times rate is exact. */
export const toRateCents = (dollars: number): number => Math.round(dollars * 1_000_000) / 10_000;

export const pct = (n: number): string => `${Math.round(n * 10) / 10}%`;

/** "INV-0042" and "42" both become "42"; "INV-RC-20931" becomes "20931". */
export function normaliseInvoiceNumber(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^[A-Z]+/, "")
    .replace(/^0+/, "");
}

const SUFFIXES = /\b(llc|inc|incorporated|co|corp|corporation|ltd|limited|company|group|lp|llp)\b/g;

export function normaliseName(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(SUFFIXES, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const squash = (s: string | null | undefined): string =>
  (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

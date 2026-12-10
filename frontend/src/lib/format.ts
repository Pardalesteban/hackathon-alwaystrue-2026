// Amounts are bigint lovelace everywhere; ADA only at the edges (display and
// input). 1 ADA = 1_000_000 lovelace.

export const LOVELACE_PER_ADA = 1_000_000n;

/**
 * Parse an ADA amount typed by a person ("12", "1.5", "1,5", " 0.000001 ") to
 * lovelace. One decimal separator (dot or comma), at most 6 decimals, no sign,
 * no thousands separators. Null when it is not such a number.
 */
export function parseAda(input: string): bigint | null {
  const text = input.trim();
  const m = /^(\d+)(?:[.,](\d{1,6}))?$/.exec(text);
  if (!m) return null;
  const whole = BigInt(m[1]!);
  const frac = BigInt((m[2] ?? "").padEnd(6, "0") || "0");
  return whole * LOVELACE_PER_ADA + frac;
}

/** Lovelace as a plain ADA string for an input field ("1.5", "12"). */
export function adaInputValue(lovelace: bigint): string {
  const abs = lovelace < 0n ? -lovelace : lovelace;
  const frac = (abs % LOVELACE_PER_ADA).toString().padStart(6, "0").replace(/0+$/, "");
  return `${lovelace < 0n ? "-" : ""}${abs / LOVELACE_PER_ADA}${frac ? `.${frac}` : ""}`;
}

/**
 * Lovelace as ADA for display, grouped and with the decimal mark of `locale`:
 * at least `minDecimals` and up to 6 decimals ("2.450,00" in es-AR).
 */
export function formatAda(lovelace: bigint, locale: string, minDecimals = 2): string {
  const negative = lovelace < 0n;
  const abs = negative ? -lovelace : lovelace;
  const whole = new Intl.NumberFormat(locale, { useGrouping: true }).format(abs / LOVELACE_PER_ADA);
  let frac = (abs % LOVELACE_PER_ADA).toString().padStart(6, "0").replace(/0+$/, "");
  if (frac.length < minDecimals) frac = frac.padEnd(minDecimals, "0");
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === "decimal")?.value ?? ".";
  return `${negative ? "-" : ""}${whole}${frac ? `${decimal}${frac}` : ""}`;
}

/** "addr_test1qz8m…7k3f". */
export function shortAddress(address: string, head = 14, tail = 6): string {
  return address.length <= head + tail + 1 ? address : `${address.slice(0, head)}…${address.slice(-tail)}`;
}

/** "3f9a2c…b81d". */
export function shortHash(hash: string, head = 6, tail = 4): string {
  return hash.length <= head + tail + 1 ? hash : `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

/** A date and time in `locale` ("10 dic 2026, 14:05"). */
export function formatDateTime(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ms);
}

/** A date in `locale` ("10 dic 2026"). */
export function formatDate(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(ms);
}

/** A duration split into days, hours and minutes (rounded up to the minute). */
export function splitDuration(ms: number): { days: number; hours: number; minutes: number } {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60_000));
  return {
    days: Math.floor(totalMinutes / 1440),
    hours: Math.floor((totalMinutes % 1440) / 60),
    minutes: totalMinutes % 60,
  };
}

/** A compact duration: "2 d 3 h", "7 h 14 min", "5 min". Units are not translated. */
export function formatDuration(ms: number): string {
  const { days, hours, minutes } = splitDuration(ms);
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return `${minutes} min`;
}

/** `<input type="datetime-local">` value for a POSIX ms time (local time zone). */
export function toDateTimeLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** POSIX ms of a `datetime-local` value (local time zone); null if malformed. */
export function fromDateTimeLocal(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

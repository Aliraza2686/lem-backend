// Money and quantity helpers. Integers only: money in minor units (cents), quantity in kg,
// rates in basis points. Decimal input arrives as strings and is parsed without floats.
import { HttpError } from "./http.js";

const decimal = (value, scale, field) => {
  const s = String(value ?? "").trim().replace(/,/g, "");
  const m = new RegExp(`^(\\d{1,12})(?:\\.(\\d{1,${scale}}))?$`).exec(s);
  if (!m) throw new HttpError(400, "validation_error", "Check the number format", { fields: { [field]: `Use a number with up to ${scale} decimals` } });
  const frac = (m[2] || "").padEnd(scale, "0");
  return Number(BigInt(m[1]) * 10n ** BigInt(scale) + BigInt(frac || "0"));
};

/** "1234.56" → 123456 (cents) */
export const parseMoney = (v, field = "amount") => decimal(v, 2, field);
/** "500.5" → 500500 (kg) */
export const parseTonsToKg = (v, field = "quantityTons") => decimal(v, 3, field);
/** "20" → 2000, "2.5" → 250 (basis points) */
export const parsePercentToBps = (v, field = "ratePercent") => {
  const bps = decimal(v, 2, field);
  if (bps > 10000) throw new HttpError(400, "validation_error", "Rate cannot exceed 100%", { fields: { [field]: "Max 100" } });
  return bps;
};

const optMoney = (v, field) => (v === undefined || v === null || v === "" ? null : parseMoney(v, field));
export const optionalMoney = optMoney;

/** Builds a stored rate object from admin input { type, ratePercent?, perTonAmount? }. */
export const rateFromInput = (input) => {
  if (!input) return null;
  if (input.type === "profit_share") {
    if (input.ratePercent === undefined || input.ratePercent === "") throw new HttpError(400, "validation_error", "Enter the profit share %", { fields: { ratePercent: "Required" } });
    return { type: "profit_share", rateBps: parsePercentToBps(input.ratePercent), perTonMinor: null };
  }
  if (input.type === "fixed_per_ton") {
    if (input.perTonAmount === undefined || input.perTonAmount === "") throw new HttpError(400, "validation_error", "Enter the amount per tonne", { fields: { perTonAmount: "Required" } });
    return { type: "fixed_per_ton", rateBps: null, perTonMinor: parseMoney(input.perTonAmount, "perTonAmount") };
  }
  throw new HttpError(400, "validation_error", "Choose a commission type", { fields: { type: "Required" } });
};

// a * b / d, rounded half up, all BigInt.
const mulDivRound = (a, b, d) => {
  const n = BigInt(a) * BigInt(b);
  const D = BigInt(d);
  return Number((n * 2n + D) / (2n * D));
};

/**
 * Commission for an order, or null when it cannot be calculated yet
 * (no rate set, or a profit share with Lumina's profit not entered).
 */
export const computeCommission = ({ rate, profitMinor, quantityKg }) => {
  if (!rate) return null;
  if (rate.type === "profit_share") {
    if (profitMinor === null || profitMinor === undefined || rate.rateBps === null) return null;
    if (profitMinor <= 0) return 0;
    return mulDivRound(profitMinor, rate.rateBps, 10000);
  }
  if (rate.type === "fixed_per_ton") {
    if (rate.perTonMinor === null || !quantityKg) return null;
    return mulDivRound(rate.perTonMinor, quantityKg, 1000);
  }
  return null;
};

export const addMonths = (date, months) => {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
};

export const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Neutralise spreadsheet formulas and quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};
export const minorToDecimal = (m) => (m === null || m === undefined ? "" : `${m < 0 ? "-" : ""}${Math.trunc(Math.abs(m) / 100)}.${String(Math.abs(m) % 100).padStart(2, "0")}`);

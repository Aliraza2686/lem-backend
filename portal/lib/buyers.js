// Buyer duplicate detection. Results are shown to admins only; agents never learn that
// another agent registered the same buyer.
import { PortalBuyer } from "../models/index.js";

const COMPANY_NOISE = /\b(co|company|ltd|limited|llc|llp|inc|corp|corporation|group|trading|industry|industries|international|intl|pvt|plc|gmbh|sa|the)\b/g;
const CN_NOISE = /(有限责任公司|股份有限公司|有限公司|集团|公司|贸易|实业|国际)/g;

export const buyerKeys = (b) => ({
  company: String(b.company || "").toLowerCase().replace(CN_NOISE, "").replace(/[^\p{L}\p{N} ]+/gu, " ").replace(COMPANY_NOISE, " ").replace(/\s+/g, "").slice(0, 120) || null,
  website: String(b.website || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").trim() || null,
  phone: (() => {
    const d = String(b.phone || "").replace(/\D/g, "");
    return d.length >= 7 ? d.slice(-9) : null; // last 9 digits ignores country-code formatting
  })(),
  email: String(b.email || "").trim().toLowerCase() || null,
});

/** Other buyers that match on any key. Returns [{ buyer, matchedOn: [...] }]. */
export const findDuplicates = async (buyer) => {
  const keys = buyer.keys || buyerKeys(buyer);
  const or = Object.entries(keys)
    .filter(([, v]) => v)
    .map(([k, v]) => ({ [`keys.${k}`]: v }));
  if (!or.length) return [];
  const matches = await PortalBuyer.find({ _id: { $ne: buyer._id }, $or: or }).populate("agentId", "agentNumber firstName").lean();
  return matches.map((m) => ({
    buyer: m,
    matchedOn: Object.keys(keys).filter((k) => keys[k] && m.keys?.[k] === keys[k]),
  }));
};

/** An approved, unexpired buyer of a different agent that matches: the first approved registration owns it. */
export const ownedByAnotherAgent = (dups, agentId) =>
  dups.find((d) => String(d.buyer.agentId?._id || d.buyer.agentId) !== String(agentId) && d.buyer.status === "approved" && (!d.buyer.expiresAt || new Date(d.buyer.expiresAt) > new Date()));

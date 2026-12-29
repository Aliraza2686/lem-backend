// Background jobs: buyer expiry (+ warning email) and unread-chat email alerts.
// Run every 10 minutes by startPortalJobs() and on demand from POST /admin/jobs/run.
import { PortalBuyer, PortalMessage, PortalAgent, PortalUser, getSettings } from "../models/index.js";
import { emailBuyerStatus, emailUnreadToAgent, emailUnreadToAdmin } from "./emails.js";

const userOfAgent = async (agentId) => {
  const a = await PortalAgent.findById(agentId, { userId: 1, agentNumber: 1, firstName: 1 }).lean();
  return a ? { agent: a, user: await PortalUser.findById(a.userId).lean() } : null;
};

export const runJobs = async (now = new Date()) => {
  const s = await getSettings();
  let expired = 0;
  let warned = 0;
  let alerts = 0;

  // 1. Expire approved buyers with no order in time.
  const toExpire = await PortalBuyer.find({ status: "approved", expiresAt: { $ne: null, $lte: now } });
  for (const b of toExpire) {
    b.status = "expired";
    b.history.push({ status: "expired", at: now, note: "No order in time" });
    await b.save();
    expired++;
    const u = await userOfAgent(b.agentId);
    if (u?.user) await emailBuyerStatus(u.user, b.company, "expired").catch(() => {});
  }

  // 2. Warn N days before expiry (once).
  const warnBefore = new Date(now.getTime() + s.buyerWarningDays * 86400000);
  const toWarn = await PortalBuyer.find({ status: "approved", expiryWarnedAt: null, expiresAt: { $gt: now, $lte: warnBefore } });
  for (const b of toWarn) {
    const u = await userOfAgent(b.agentId);
    if (u?.user) await emailBuyerStatus(u.user, b.company, "expiry_warning", b.expiresAt.toISOString().slice(0, 10)).catch(() => {});
    b.expiryWarnedAt = now;
    await b.save();
    warned++;
  }

  // 3. Unread chat messages older than chatAlertMinutes → one email per recipient.
  const cutoff = new Date(now.getTime() - s.chatAlertMinutes * 60000);
  const pending = await PortalMessage.find({ readAt: null, alertedAt: null, createdAt: { $lte: cutoff } }).lean();
  const toAgents = {};
  const toAdmin = {};
  for (const m of pending) {
    const bucket = m.senderRole === "admin" ? toAgents : toAdmin;
    bucket[String(m.agentId)] = (bucket[String(m.agentId)] || 0) + 1;
  }
  for (const [agentId, count] of Object.entries(toAgents)) {
    const u = await userOfAgent(agentId);
    if (u?.user) {
      await emailUnreadToAgent(u.user, count).catch(() => {});
      alerts++;
    }
  }
  const adminRows = [];
  for (const [agentId, count] of Object.entries(toAdmin)) {
    const u = await userOfAgent(agentId);
    if (u) adminRows.push({ agentNumber: u.agent.agentNumber, firstName: u.agent.firstName, count });
  }
  if (adminRows.length) {
    await emailUnreadToAdmin(adminRows).catch(() => {});
    alerts++;
  }
  if (pending.length) await PortalMessage.updateMany({ _id: { $in: pending.map((m) => m._id) } }, { $set: { alertedAt: now } });

  return { expired, warned, alerts };
};

let timer = null;
export const startPortalJobs = (intervalMs = 10 * 60 * 1000) => {
  if (timer || process.env.PORTAL_DISABLE_JOBS === "1") return;
  const tick = () => runJobs().catch((e) => console.error("[portal] jobs failed:", e?.message));
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 30000).unref?.();
};

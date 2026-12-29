import express from "express";
import mongoose from "mongoose";
import {
  PortalApplication,
  PortalAgent,
  PortalUser,
  PortalFile,
  PortalInvite,
  PortalAudit,
  APPLICATION_STATUSES,
  nextSeq,
} from "../models/index.js";
import { ah, validate, HttpError, notFound } from "../lib/http.js";
import { statusChangeSchema, inviteCreateSchema, listQuery } from "../lib/schemas.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { fileMeta } from "../lib/files.js";
import { requireAdmin, destroyAllSessions } from "../middleware/session.js";
import { emailStatus } from "../lib/emails.js";
import { audit } from "../lib/audit.js";
import admin2 from "./admin2.js";
import { PortalBuyer, PortalOrder, PortalMessage } from "../models/index.js";

const router = express.Router();
router.use(requireAdmin);
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

const PAGE = 25;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const oid = (id) => {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  return id;
};

// ---------- Overview ----------
router.get(
  "/overview",
  ah(async (_req, res) => {
    const [byStatus, agentsActive, agentsSuspended, recent] = await Promise.all([
      PortalApplication.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
      PortalAgent.countDocuments({ status: "active" }),
      PortalAgent.countDocuments({ status: "suspended" }),
      PortalApplication.find({}, { fullName: 1, country: 1, status: 1, source: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(8).lean(),
    ]);
    const counts = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0]));
    byStatus.forEach((b) => (counts[b._id] = b.n));
    const [buyersPending, unreadChats, openOrders, payable] = await Promise.all([
      PortalBuyer.countDocuments({ status: "pending" }),
      PortalMessage.distinct("agentId", { senderRole: "agent", readAt: null }).then((a) => a.length),
      PortalOrder.countDocuments({ status: { $nin: ["paid_in_full", "cancelled"] } }),
      PortalOrder.aggregate([{ $match: { "commission.status": "payable" } }, { $group: { _id: null, n: { $sum: 1 }, sum: { $sum: "$commission.amountMinor" } } }]),
    ]);
    res.json({
      applications: counts,
      agents: { active: agentsActive, suspended: agentsSuspended },
      recent,
      buyersPending,
      unreadChats,
      openOrders,
      commissionPayable: { count: payable[0]?.n || 0, amountMinor: payable[0]?.sum || 0, currency: "USD" },
    });
  })
);

// ---------- Applications ----------
router.get(
  "/applications",
  validate(listQuery, "query"),
  ah(async (req, res) => {
    const { status, source, q, page } = req.validQuery;
    const filter = {};
    if (status && APPLICATION_STATUSES.includes(status)) filter.status = status;
    if (source) filter.source = source;
    if (q) {
      const re = new RegExp(escRe(q), "i");
      filter.$or = [{ fullName: re }, { email: re }, { companyName: re }, { wechatId: re }];
    }
    const [items, total] = await Promise.all([
      PortalApplication.find(filter, { fullName: 1, email: 1, country: 1, city: 1, status: 1, source: 1, entityType: 1, companyName: 1, createdAt: 1 })
        .sort({ createdAt: -1 })
        .skip((page - 1) * PAGE)
        .limit(PAGE)
        .lean(),
      PortalApplication.countDocuments(filter),
    ]);
    res.json({ items, total, page, pageSize: PAGE });
  })
);

router.get(
  "/applications/:id",
  ah(async (req, res) => {
    const app = await PortalApplication.findById(oid(req.params.id)).lean();
    if (!app) throw notFound();
    const [user, files, agent, invite] = await Promise.all([
      PortalUser.findById(app.userId, { emailVerifiedAt: 1, lastLoginAt: 1, status: 1 }).lean(),
      PortalFile.find({ ownerUserId: app.userId, status: "attached" }).sort({ createdAt: 1 }).lean(),
      app.agentId ? PortalAgent.findById(app.agentId).lean() : null,
      app.inviteId ? PortalInvite.findById(app.inviteId, { label: 1, source: 1 }).lean() : null,
    ]);
    res.json({
      application: { ...app, consentIp: undefined },
      user: { emailVerified: Boolean(user?.emailVerifiedAt), lastLoginAt: user?.lastLoginAt, status: user?.status },
      files: files.map(fileMeta),
      agent,
      invite,
    });
  })
);

const TRANSITIONS = {
  submitted: ["under_review", "info_requested", "approved", "rejected"],
  under_review: ["info_requested", "approved", "rejected"],
  info_requested: ["under_review", "approved", "rejected"],
  rejected: ["under_review"],
  approved: [],
};

// Issues LEM-<country>-<number>. The number comes from one atomic counter, so it never repeats.
const issueAgent = async (app, adminId) => {
  const existing = await PortalAgent.findOne({ userId: app.userId });
  if (existing) return existing;
  const seq = await nextSeq("agentNumber");
  const agentNumber = `LEM-${app.country}-${String(seq).padStart(4, "0")}`;
  return PortalAgent.create({
    userId: app.userId,
    applicationId: app._id,
    agentNumber,
    seq,
    firstName: app.fullName.trim().split(/\s+/)[0],
    country: app.country,
    status: "active",
    approvedAt: new Date(),
    approvedBy: adminId,
  });
};

router.post(
  "/applications/:id/status",
  validate(statusChangeSchema),
  ah(async (req, res) => {
    const app = await PortalApplication.findById(oid(req.params.id));
    if (!app) throw notFound();
    const { status, message } = req.body;
    if (!TRANSITIONS[app.status].includes(status)) {
      throw new HttpError(409, "bad_transition", `Cannot move from ${app.status} to ${status}`);
    }
    if (status === "info_requested" && !message) throw new HttpError(400, "validation_error", "Write what information you need", { fields: { message: "Required" } });

    let agent = null;
    if (status === "approved") {
      agent = await issueAgent(app, req.portal.user._id);
      app.agentId = agent._id;
      await PortalUser.updateOne({ _id: app.userId }, { $set: { role: "agent" } });
    }
    if (status === "info_requested") app.infoRequestMessage = message;
    if (status === "rejected") app.rejectionReason = message || "";
    app.status = status;
    app.history.push({ status, at: new Date(), byUserId: req.portal.user._id, note: message || undefined });
    await app.save();

    await audit(req, `application.${status}`, { targetType: "application", targetId: app._id, meta: { agentNumber: agent?.agentNumber, message: message || undefined } });
    await emailStatus(app, status, { message, agentNumber: agent?.agentNumber });
    res.json({ ok: true, status: app.status, agentNumber: agent?.agentNumber || null });
  })
);

// ---------- Agents ----------
router.get(
  "/agents",
  ah(async (req, res) => {
    const filter = {};
    if (["active", "suspended"].includes(req.query.status)) filter.status = req.query.status;
    const agents = await PortalAgent.find(filter).sort({ seq: -1 }).limit(500).lean();
    const apps = await PortalApplication.find({ _id: { $in: agents.map((a) => a.applicationId) } }, { fullName: 1, email: 1, city: 1, source: 1 }).lean();
    const byId = Object.fromEntries(apps.map((a) => [String(a._id), a]));
    res.json({ items: agents.map((a) => ({ ...a, application: byId[String(a.applicationId)] || null })) });
  })
);

const setAgentStatus = (status) =>
  ah(async (req, res) => {
    const agent = await PortalAgent.findById(oid(req.params.id));
    if (!agent) throw notFound();
    agent.status = status;
    await agent.save();
    await PortalUser.updateOne({ _id: agent.userId }, { $set: { status: status === "active" ? "active" : "suspended" } });
    if (status === "suspended") await destroyAllSessions(agent.userId); // ends every session immediately
    await audit(req, `agent.${status === "active" ? "reactivated" : "suspended"}`, { targetType: "agent", targetId: agent._id, meta: { agentNumber: agent.agentNumber } });
    res.json({ ok: true, status: agent.status });
  });

router.post("/agents/:id/suspend", setAgentStatus("suspended"));
router.post("/agents/:id/reactivate", setAgentStatus("active"));

// ---------- Invite links & sources ----------
const portalUrl = () => (process.env.PORTAL_URL || "https://agent.luminaearthminerals.com").replace(/\/$/, "");

router.get(
  "/invites",
  ah(async (_req, res) => {
    const items = await PortalInvite.find({}, { tokenHash: 0 }).sort({ createdAt: -1 }).limit(300).lean();
    res.json({ items });
  })
);

router.post(
  "/invites",
  validate(inviteCreateSchema),
  ah(async (req, res) => {
    const token = randomToken(18);
    const invite = await PortalInvite.create({
      ...req.body,
      expiresAt: req.body.expiresAt || null,
      tokenHash: sha256(token),
      tokenHint: token.slice(-4),
      createdBy: req.portal.user._id,
    });
    await audit(req, "invite.created", { targetType: "invite", targetId: invite._id, meta: { label: invite.label, source: invite.source } });
    // The full link is shown once; only its hash is stored.
    res.status(201).json({ invite: { ...invite.toObject(), tokenHash: undefined }, url: `${portalUrl()}/en/apply?invite=${token}`, urlZh: `${portalUrl()}/zh/apply?invite=${token}` });
  })
);

router.post(
  "/invites/:id/revoke",
  ah(async (req, res) => {
    const invite = await PortalInvite.findByIdAndUpdate(oid(req.params.id), { $set: { revokedAt: new Date() } }, { returnDocument: "after" });
    if (!invite) throw notFound();
    await audit(req, "invite.revoked", { targetType: "invite", targetId: invite._id });
    res.json({ ok: true });
  })
);

router.get(
  "/sources",
  ah(async (_req, res) => {
    const rows = await PortalApplication.aggregate([
      { $group: { _id: "$source", applications: { $sum: 1 }, approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } } } },
      { $sort: { applications: -1 } },
    ]);
    res.json({ items: rows.map((r) => ({ source: r._id, applications: r.applications, approved: r.approved })) });
  })
);

// ---------- Audit log ----------
router.get(
  "/audit",
  validate(listQuery, "query"),
  ah(async (req, res) => {
    const { page } = req.validQuery;
    const [items, total] = await Promise.all([
      PortalAudit.find({}).sort({ createdAt: -1 }).skip((page - 1) * 50).limit(50).lean(),
      PortalAudit.countDocuments({}),
    ]);
    res.json({ items, total, page, pageSize: 50 });
  })
);

router.use("/", admin2);

export default router;

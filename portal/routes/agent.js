// Logged-in agent routes. EVERY query filters by req.portal.agent._id on the server; no route
// accepts an agent id from the client. Another agent's buyer/order/file returns 404.
import express from "express";
import { PortalBuyer, PortalOrder, PortalPayout, PortalMessage, PortalApplication, PortalAgent, BUYER_STATUSES } from "../models/index.js";
import { ah, validate, HttpError, notFound } from "../lib/http.js";
import { rateLimit } from "../lib/rateLimit.js";
import { buyerCreateSchema, buyerReplySchema, chatSendSchema, bankSchema, rangeQuery } from "../lib/schemas.js";
import { buyerKeys } from "../lib/buyers.js";
import { claimFiles } from "../lib/files.js";
import { encrypt } from "../lib/crypto.js";
import { csvCell, minorToDecimal } from "../lib/money.js";
import { emailAdminNewBuyer } from "../lib/emails.js";
import { audit } from "../lib/audit.js";
import { oid, buyerForAgent, orderSummaryForAgent, orderDetailForAgent, messageOut, postMessage, OPEN_STATUSES, parseRange, parseQuery } from "../lib/portalData.js";

const router = express.Router();

router.use((req, res, next) => {
  if (!req.portal || req.portal.session.stage !== "full") return next(new HttpError(401, "unauthorized", "Please log in"));
  if (req.portal.user.role !== "agent" || !req.portal.agent) return next(new HttpError(403, "forbidden", "Forbidden"));
  res.set("Cache-Control", "no-store");
  next();
});

const me = (req) => req.portal.agent._id;

// ---------- Dashboard ----------
router.get(
  "/dashboard",
  ah(async (req, res) => {
    const agentId = me(req);
    const [buyerAgg, activeOrders, comm, unread, orders, buyers, payouts] = await Promise.all([
      PortalBuyer.aggregate([{ $match: { agentId } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
      PortalOrder.countDocuments({ agentId, status: { $in: OPEN_STATUSES } }),
      PortalOrder.aggregate([{ $match: { agentId, "commission.amountMinor": { $ne: null } } }, { $group: { _id: "$commission.status", sum: { $sum: "$commission.amountMinor" } } }]),
      PortalMessage.countDocuments({ agentId, senderRole: "admin", readAt: null }),
      PortalOrder.find({ agentId }).sort({ updatedAt: -1 }).limit(10).populate("buyerId", "company").lean(),
      PortalBuyer.find({ agentId }).sort({ updatedAt: -1 }).limit(10).lean(),
      PortalPayout.find({ agentId }).sort({ paidAt: -1 }).limit(5).lean(),
    ]);
    const counts = Object.fromEntries(BUYER_STATUSES.map((s) => [s, 0]));
    buyerAgg.forEach((b) => (counts[b._id] = b.n));
    const c = Object.fromEntries(comm.map((r) => [r._id, r.sum]));
    const updates = [
      ...orders.map((o) => ({ type: "order", at: o.updatedAt, title: `${o.orderNumber} · ${o.buyerId?.company || ""}`, refId: String(o._id), status: o.status })),
      ...buyers.map((b) => ({ type: "buyer", at: b.updatedAt, title: b.company, refId: String(b._id), status: b.status })),
      ...payouts.map((p) => ({ type: "payout", at: p.paidAt, title: minorToDecimal(p.amountMinor) + " " + p.currency, refId: String(p._id), status: "paid" })),
    ]
      .sort((a, b) => new Date(b.at) - new Date(a.at))
      .slice(0, 10);
    res.json({
      counts: { buyers: counts, activeOrders },
      commission: { currency: "USD", pendingMinor: c.pending || 0, payableMinor: c.payable || 0, paidMinor: c.paid || 0 },
      unreadMessages: unread,
      updates,
    });
  })
);

// ---------- Buyers ----------
router.get(
  "/buyers",
  ah(async (req, res) => {
    const filter = { agentId: me(req) };
    if (BUYER_STATUSES.includes(req.query.status)) filter.status = req.query.status;
    const items = await PortalBuyer.find(filter).sort({ createdAt: -1 }).limit(500).lean();
    res.json({ items: items.map(buyerForAgent) });
  })
);

router.post(
  "/buyers",
  rateLimit({ name: "buyer-create", max: 30, windowSec: 3600, keyFn: (req) => [req.portal.user._id] }),
  validate(buyerCreateSchema),
  ah(async (req, res) => {
    const d = req.body;
    const buyer = await PortalBuyer.create({ ...d, agentId: me(req), keys: buyerKeys(d), status: "pending", history: [{ status: "pending", at: new Date(), byUserId: req.portal.user._id }] });
    await audit(req, "buyer.registered", { targetType: "buyer", targetId: buyer._id });
    emailAdminNewBuyer(req.portal.agent.agentNumber, buyer.company).catch(() => {});
    res.status(201).json({ buyer: buyerForAgent(buyer.toObject()) });
  })
);

router.get(
  "/buyers/:id",
  ah(async (req, res) => {
    const buyer = await PortalBuyer.findOne({ _id: oid(req.params.id), agentId: me(req) }).lean();
    if (!buyer) throw notFound();
    const orders = await PortalOrder.find({ buyerId: buyer._id, agentId: me(req) }).sort({ createdAt: -1 }).lean();
    res.json({ buyer: buyerForAgent(buyer), orders: orders.map((o) => orderSummaryForAgent(o, buyer)) });
  })
);

router.post(
  "/buyers/:id/reply",
  validate(buyerReplySchema),
  ah(async (req, res) => {
    const buyer = await PortalBuyer.findOne({ _id: oid(req.params.id), agentId: me(req) });
    if (!buyer) throw notFound();
    if (buyer.status !== "info_requested") throw new HttpError(409, "not_requested", "No information has been requested.");
    buyer.agentReply = req.body.message;
    buyer.status = "pending";
    buyer.history.push({ status: "pending", at: new Date(), byUserId: req.portal.user._id, note: req.body.message });
    await buyer.save();
    res.json({ buyer: buyerForAgent(buyer.toObject()) });
  })
);

// ---------- Orders ----------
router.get(
  "/orders",
  ah(async (req, res) => {
    const filter = { agentId: me(req) };
    if (typeof req.query.status === "string" && req.query.status) filter.status = req.query.status;
    const items = await PortalOrder.find(filter).sort({ createdAt: -1 }).limit(500).populate("buyerId", "company").lean();
    res.json({ items: items.map((o) => orderSummaryForAgent(o, o.buyerId)) });
  })
);

router.get(
  "/orders/:id",
  ah(async (req, res) => {
    const order = await PortalOrder.findOne({ _id: oid(req.params.id), agentId: me(req) }).populate("buyerId", "company").lean();
    if (!order) throw notFound();
    res.json({ order: await orderDetailForAgent(order, order.buyerId) });
  })
);

// ---------- Commission ----------
const commissionRows = async (req) => {
  const q = parseQuery(req.query);
  const filter = { agentId: me(req), ...parseRange(q) };
  if (q.status) filter["commission.status"] = q.status;
  const orders = await PortalOrder.find(filter).sort({ createdAt: -1 }).limit(2000).populate("buyerId", "company").lean();
  return orders.map((o) => ({
    orderId: String(o._id),
    orderNumber: o.orderNumber,
    buyer: o.buyerId?.company || "",
    product: o.product,
    quantityKg: o.quantityKg,
    status: o.commission?.status || "pending",
    amountMinor: o.commission?.amountMinor ?? null,
    currency: o.currency,
    createdAt: o.createdAt,
    payableAt: o.commission?.payableAt || null,
    paidAt: o.commission?.paidAt || null,
    payoutId: o.commission?.payoutId ? String(o.commission.payoutId) : null,
  }));
};

router.get(
  "/commissions",
  ah(async (req, res) => {
    const items = await commissionRows(req);
    const sum = (s) => items.filter((i) => i.status === s).reduce((a, i) => a + (i.amountMinor || 0), 0);
    res.json({ items, totals: { pendingMinor: sum("pending"), payableMinor: sum("payable"), paidMinor: sum("paid"), currency: "USD" } });
  })
);

router.get(
  "/commissions.csv",
  ah(async (req, res) => {
    const items = await commissionRows(req);
    const head = ["Order", "Buyer", "Product", "Quantity (t)", "Commission status", "Commission", "Currency", "Order date", "Payable date", "Paid date"];
    const lines = [head.map(csvCell).join(",")].concat(
      items.map((i) =>
        [i.orderNumber, i.buyer, i.product, (i.quantityKg / 1000).toString(), i.status, minorToDecimal(i.amountMinor), i.currency, i.createdAt?.toISOString().slice(0, 10), i.payableAt ? new Date(i.payableAt).toISOString().slice(0, 10) : "", i.paidAt ? new Date(i.paidAt).toISOString().slice(0, 10) : ""].map(csvCell).join(",")
      )
    );
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="commission-${req.portal.agent.agentNumber}.csv"`);
    res.send("\uFEFF" + lines.join("\r\n"));
  })
);

router.get(
  "/payouts",
  ah(async (req, res) => {
    const payouts = await PortalPayout.find({ agentId: me(req) }).sort({ paidAt: -1 }).lean();
    const orders = await PortalOrder.find({ _id: { $in: payouts.flatMap((p) => p.orderIds) }, agentId: me(req) }, { orderNumber: 1 }).lean();
    const num = Object.fromEntries(orders.map((o) => [String(o._id), o.orderNumber]));
    res.json({ items: payouts.map((p) => ({ id: String(p._id), amountMinor: p.amountMinor, currency: p.currency, paidAt: p.paidAt, reference: p.reference || "", proofFileId: String(p.proofFileId), orderNumbers: p.orderIds.map((id) => num[String(id)]).filter(Boolean) })) });
  })
);

// ---------- Chat ----------
router.get(
  "/chat/messages",
  ah(async (req, res) => {
    const q = parseQuery(req.query);
    const filter = { agentId: me(req) };
    if (q.after) filter.createdAt = { $gt: q.after };
    const msgs = await PortalMessage.find(filter).sort({ createdAt: q.after ? 1 : -1 }).limit(q.after ? 200 : 100).lean();
    if (!q.after) msgs.reverse();
    const unread = await PortalMessage.countDocuments({ agentId: me(req), senderRole: "admin", readAt: null });
    res.json({ messages: await messageOut(msgs), unread });
  })
);

router.post(
  "/chat/messages",
  rateLimit({ name: "chat", max: 60, windowSec: 600, keyFn: (req) => [req.portal.user._id] }),
  validate(chatSendSchema),
  ah(async (req, res) => {
    const fileIds = await claimFiles(req.body.files, req.portal.user._id);
    const msg = await postMessage({ agentId: me(req), user: req.portal.user, role: "agent", kind: req.body.kind, body: req.body.body, product: req.body.product, fileIds });
    const [out] = await messageOut([msg.toObject()]);
    res.status(201).json({ message: out });
  })
);

router.post(
  "/chat/read",
  ah(async (req, res) => {
    await PortalMessage.updateMany({ agentId: me(req), senderRole: "admin", readAt: null }, { $set: { readAt: new Date() } });
    res.json({ ok: true });
  })
);

// ---------- Profile ----------
router.get(
  "/profile",
  ah(async (req, res) => {
    const agent = await PortalAgent.findById(me(req)).lean();
    const app = await PortalApplication.findById(agent.applicationId).lean();
    res.json({
      agent: { agentNumber: agent.agentNumber, firstName: agent.firstName, country: agent.country, status: agent.status, approvedAt: agent.approvedAt },
      user: { name: req.portal.user.name, email: req.portal.user.email, locale: req.portal.user.locale },
      application: app ? { fullName: app.fullName, whatsapp: app.whatsapp || "", phone: app.phone || "", wechatId: app.wechatId || "", city: app.city || "", entityType: app.entityType, companyName: app.companyName || "" } : null,
      bank: { masked: agent.bankMasked || null, updatedAt: agent.bankUpdatedAt || null },
      commission: agent.commission || null,
    });
  })
);

const mask = (s) => {
  const t = String(s).replace(/\s+/g, "");
  return t.length <= 4 ? "••••" : `•••• ${t.slice(-4)}`;
};

router.put(
  "/profile/bank",
  rateLimit({ name: "bank", max: 10, windowSec: 3600, keyFn: (req) => [req.portal.user._id] }),
  validate(bankSchema),
  ah(async (req, res) => {
    const masked = `${req.body.bankName} ${mask(req.body.iban || req.body.accountNumber)}`;
    const now = new Date();
    await PortalAgent.updateOne({ _id: me(req) }, { $set: { bankEnc: encrypt(JSON.stringify(req.body)), bankMasked: masked, bankUpdatedAt: now } });
    await audit(req, "agent.bank_updated", { targetType: "agent", targetId: me(req) });
    res.json({ bank: { masked, updatedAt: now } });
  })
);

export default router;

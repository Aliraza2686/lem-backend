// Admin routes for Phases 2–4: agents detail, buyers, orders, commission, payouts, chat,
// settings, reports and jobs. Mounted under /admin after requireAdmin (see admin.js).
import express from "express";
import {
  PortalAgent,
  PortalApplication,
  PortalUser,
  PortalBuyer,
  PortalOrder,
  PortalPayout,
  PortalMessage,
  PortalConversation,
  PortalFile,
  PortalSettings,
  getSettings,
  nextSeq,
  BUYER_STATUSES,
  ORDER_STATUSES,
} from "../models/index.js";
import { ah, validate, HttpError, notFound } from "../lib/http.js";
import {
  buyerStatusSchema,
  orderCreateSchema,
  orderPatchSchema,
  orderStatusSchema,
  orderDocsSchema,
  orderDocPatchSchema,
  agentCommissionSchema,
  payoutSchema,
  chatSendSchema,
  settingsSchema,
  rangeQuery,
} from "../lib/schemas.js";
import { findDuplicates, ownedByAnotherAgent } from "../lib/buyers.js";
import { claimFiles } from "../lib/files.js";
import { decrypt } from "../lib/crypto.js";
import { parseMoney, parseTonsToKg, optionalMoney, rateFromInput, computeCommission, addMonths, csvCell, minorToDecimal } from "../lib/money.js";
import { emailBuyerStatus, emailOrderStatus, emailPayout } from "../lib/emails.js";
import { audit } from "../lib/audit.js";
import { runJobs } from "../lib/jobs.js";
import { oid, buyerForAgent, orderForAdmin, messageOut, postMessage, FLOW, OPEN_STATUSES, parseRange, parseQuery } from "../lib/portalData.js";

const router = express.Router();
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const agentRef = (a) => (a ? { id: String(a._id), agentNumber: a.agentNumber, firstName: a.firstName } : null);
const agentUser = async (agentId) => {
  const a = await PortalAgent.findById(agentId).lean();
  return a ? PortalUser.findById(a.userId).lean() : null;
};

// ---------- Agents ----------
router.get(
  "/agents/:id",
  ah(async (req, res) => {
    const agent = await PortalAgent.findById(oid(req.params.id)).lean();
    if (!agent) throw notFound();
    const [application, user, buyers, orders, comm] = await Promise.all([
      PortalApplication.findById(agent.applicationId).lean(),
      PortalUser.findById(agent.userId, { email: 1, locale: 1, lastLoginAt: 1 }).lean(),
      PortalBuyer.countDocuments({ agentId: agent._id }),
      PortalOrder.countDocuments({ agentId: agent._id }),
      PortalOrder.aggregate([{ $match: { agentId: agent._id, "commission.amountMinor": { $ne: null } } }, { $group: { _id: "$commission.status", sum: { $sum: "$commission.amountMinor" } } }]),
    ]);
    const c = Object.fromEntries(comm.map((r) => [r._id, r.sum]));
    res.json({
      agent: { ...agent, bankEnc: undefined },
      application: application ? { ...application, consentIp: undefined } : null,
      user,
      bank: { masked: agent.bankMasked || null, updatedAt: agent.bankUpdatedAt || null },
      stats: { buyers, orders, commission: { pendingMinor: c.pending || 0, payableMinor: c.payable || 0, paidMinor: c.paid || 0 } },
    });
  })
);

router.put(
  "/agents/:id/commission",
  validate(agentCommissionSchema),
  ah(async (req, res) => {
    const commission = req.body.clear ? null : rateFromInput(req.body);
    const agent = await PortalAgent.findByIdAndUpdate(oid(req.params.id), { $set: { commission } }, { returnDocument: "after" }).lean();
    if (!agent) throw notFound();
    await audit(req, "agent.commission_set", { targetType: "agent", targetId: agent._id, meta: { commission } });
    res.json({ agent: { ...agent, bankEnc: undefined } });
  })
);

router.get(
  "/agents/:id/bank",
  ah(async (req, res) => {
    const agent = await PortalAgent.findById(oid(req.params.id)).lean();
    if (!agent) throw notFound();
    await audit(req, "agent.bank_viewed", { targetType: "agent", targetId: agent._id, meta: { agentNumber: agent.agentNumber } });
    res.set("Cache-Control", "no-store");
    res.json({ bank: agent.bankEnc ? JSON.parse(decrypt(agent.bankEnc)) : null });
  })
);

// ---------- Buyers ----------
router.get(
  "/buyers",
  ah(async (req, res) => {
    const q = parseQuery(req.query);
    const filter = {};
    if (BUYER_STATUSES.includes(q.status)) filter.status = q.status;
    if (q.agentId) filter.agentId = oid(q.agentId);
    if (q.q) {
      const re = new RegExp(escRe(q.q), "i");
      filter.$or = [{ company: re }, { contactName: re }, { email: re }, { phone: re }, { wechatId: re }];
    }
    const items = await PortalBuyer.find(filter).sort({ createdAt: -1 }).limit(500).populate("agentId", "agentNumber firstName").lean();
    // Duplicate counts (admin only).
    const out = await Promise.all(
      items.map(async (b) => ({ ...buyerForAgent(b), agent: agentRef(b.agentId), duplicateCount: (await findDuplicates(b)).length }))
    );
    res.json({ items: out, total: out.length });
  })
);

router.get(
  "/buyers/:id",
  ah(async (req, res) => {
    const buyer = await PortalBuyer.findById(oid(req.params.id)).populate("agentId", "agentNumber firstName").lean();
    if (!buyer) throw notFound();
    const [dups, orders] = await Promise.all([findDuplicates(buyer), PortalOrder.find({ buyerId: buyer._id }).sort({ createdAt: -1 }).lean()]);
    res.json({
      buyer: { ...buyer, id: String(buyer._id), agentId: undefined },
      agent: agentRef(buyer.agentId),
      duplicates: dups.map((d) => ({ id: String(d.buyer._id), company: d.buyer.company, status: d.buyer.status, agent: agentRef(d.buyer.agentId), matchedOn: d.matchedOn, createdAt: d.buyer.createdAt })),
      orders: orders.map((o) => ({ id: String(o._id), orderNumber: o.orderNumber, status: o.status, product: o.product, createdAt: o.createdAt })),
    });
  })
);

router.post(
  "/buyers/:id/status",
  validate(buyerStatusSchema),
  ah(async (req, res) => {
    const buyer = await PortalBuyer.findById(oid(req.params.id));
    if (!buyer) throw notFound();
    const { status, message, confirmDuplicate } = req.body;
    if (!["pending", "info_requested", "rejected", "expired"].includes(buyer.status) && status !== "rejected") {
      throw new HttpError(409, "bad_transition", `Cannot move from ${buyer.status} to ${status}`);
    }
    if (status === "info_requested" && !message) throw new HttpError(400, "validation_error", "Write what information you need", { fields: { message: "Required" } });
    if (status === "approved") {
      const owner = ownedByAnotherAgent(await findDuplicates(buyer.toObject()), buyer.agentId);
      if (owner && !confirmDuplicate) {
        throw new HttpError(409, "duplicate_owned", `This buyer looks like ${owner.buyer.company}, already approved for ${owner.buyer.agentId?.agentNumber}.`, {
          duplicate: { id: String(owner.buyer._id), company: owner.buyer.company, agentNumber: owner.buyer.agentId?.agentNumber, matchedOn: owner.matchedOn },
        });
      }
      const settings = await getSettings();
      buyer.approvedAt = new Date();
      buyer.expiresAt = addMonths(buyer.lastOrderAt || buyer.approvedAt, settings.buyerExpiryMonths);
      buyer.expiryWarnedAt = null;
    }
    buyer.status = status;
    buyer.messageToAgent = status === "approved" ? "" : message || "";
    buyer.history.push({ status, at: new Date(), byUserId: req.portal.user._id, note: message || undefined });
    await buyer.save();
    await audit(req, `buyer.${status}`, { targetType: "buyer", targetId: buyer._id, meta: { confirmDuplicate: confirmDuplicate || undefined } });
    const user = await agentUser(buyer.agentId);
    if (user) emailBuyerStatus(user, buyer.company, status, message).catch(() => {});
    res.json({ buyer: buyerForAgent(buyer.toObject()) });
  })
);

// ---------- Orders ----------
const loadOrderOut = async (order) => {
  const [buyer, agent] = await Promise.all([PortalBuyer.findById(order.buyerId, { company: 1 }).lean(), PortalAgent.findById(order.agentId).lean()]);
  const userIds = [...new Set((order.events || []).map((e) => String(e.byUserId)).filter(Boolean))];
  const users = Object.fromEntries((await PortalUser.find({ _id: { $in: userIds } }, { name: 1 }).lean()).map((u) => [String(u._id), u.name]));
  return orderForAdmin(order, { buyer, agent, users });
};

const recalc = (order) => {
  const c = order.commission;
  if (c.status === "paid") return;
  if (!c.eligible) {
    c.amountMinor = null;
    if (c.status !== "cancelled") c.status = "not_eligible";
    return;
  }
  c.amountMinor = computeCommission({ rate: c.rate, profitMinor: order.profitMinor, quantityKg: order.quantityKg });
  if (order.status === "cancelled") c.status = "cancelled";
  else if (order.status === "paid_in_full") {
    if (c.amountMinor !== null) {
      c.status = "payable";
      c.payableAt = c.payableAt || new Date();
    } else c.status = "pending";
  } else c.status = "pending";
};

router.get(
  "/orders",
  ah(async (req, res) => {
    const q = parseQuery(req.query);
    const filter = { ...parseRange(q) };
    if (ORDER_STATUSES.includes(q.status)) filter.status = q.status;
    if (q.status === "open") filter.status = { $in: OPEN_STATUSES };
    if (q.agentId) filter.agentId = oid(q.agentId);
    if (q.q) {
      const re = new RegExp(escRe(q.q), "i");
      const buyers = await PortalBuyer.find({ company: re }, { _id: 1 }).lean();
      filter.$or = [{ orderNumber: re }, { product: re }, { buyerId: { $in: buyers.map((b) => b._id) } }];
    }
    const orders = await PortalOrder.find(filter).sort({ createdAt: -1 }).limit(500).populate("buyerId", "company").populate("agentId", "agentNumber firstName").lean();
    const items = await Promise.all(orders.map((o) => orderForAdmin({ ...o, buyerId: o.buyerId?._id, agentId: o.agentId?._id }, { buyer: o.buyerId, agent: o.agentId })));
    res.json({ items, total: items.length });
  })
);

router.post(
  "/orders",
  validate(orderCreateSchema),
  ah(async (req, res) => {
    const d = req.body;
    const buyer = await PortalBuyer.findById(oid(d.buyerId));
    if (!buyer) throw notFound();
    if (buyer.status !== "approved") throw new HttpError(409, "buyer_not_approved", "Approve the buyer before creating an order.");
    const [agent, settings] = await Promise.all([PortalAgent.findById(buyer.agentId).lean(), getSettings()]);
    const now = new Date();
    const rate = d.commission ? rateFromInput(d.commission) : agent?.commission || settings.defaultCommission || null;
    const withinWindow = !buyer.firstOrderAt || now < addMonths(buyer.firstOrderAt, settings.repeatWindowMonths);
    const eligible = withinWindow || d.forceEligible;
    const seq = await nextSeq("orderNumber");
    const order = new PortalOrder({
      orderNumber: `ORD-${String(seq).padStart(5, "0")}`,
      agentId: buyer.agentId,
      buyerId: buyer._id,
      product: d.product,
      quantityKg: parseTonsToKg(d.quantityTons),
      currency: d.currency || settings.currency || "USD",
      invoiceMinor: optionalMoney(d.invoiceAmount, "invoiceAmount"),
      profitMinor: optionalMoney(d.profitAmount, "profitAmount"),
      noteToAgent: d.noteToAgent,
      internalNote: d.internalNote,
      status: "enquiry",
      events: [{ status: "enquiry", at: now, byUserId: req.portal.user._id, note: "Order created" }],
      // The rate is COPIED here so later changes to the agent's or default rate never alter this order.
      commission: { eligible, rate, status: eligible ? "pending" : "not_eligible" },
    });
    recalc(order);
    await order.save();
    buyer.firstOrderAt = buyer.firstOrderAt || now;
    buyer.lastOrderAt = now;
    buyer.expiresAt = addMonths(now, settings.buyerExpiryMonths);
    buyer.expiryWarnedAt = null;
    await buyer.save();
    await audit(req, "order.created", { targetType: "order", targetId: order._id, meta: { orderNumber: order.orderNumber, rate, eligible } });
    res.status(201).json({ order: await loadOrderOut(order.toObject()) });
  })
);

router.get(
  "/orders/:id",
  ah(async (req, res) => {
    const order = await PortalOrder.findById(oid(req.params.id)).lean();
    if (!order) throw notFound();
    res.json({ order: await loadOrderOut(order) });
  })
);

router.patch(
  "/orders/:id",
  validate(orderPatchSchema),
  ah(async (req, res) => {
    const order = await PortalOrder.findById(oid(req.params.id));
    if (!order) throw notFound();
    if (order.commission.status === "paid") throw new HttpError(409, "commission_paid", "Commission on this order is already paid; it can no longer be changed.");
    const d = req.body;
    const changed = {};
    if (d.product !== undefined) order.product = changed.product = d.product;
    if (d.quantityTons !== undefined) order.quantityKg = changed.quantityKg = parseTonsToKg(d.quantityTons);
    if (d.invoiceAmount !== undefined) order.invoiceMinor = changed.invoiceMinor = d.invoiceAmount === null || d.invoiceAmount === "" ? null : parseMoney(d.invoiceAmount, "invoiceAmount");
    if (d.profitAmount !== undefined) order.profitMinor = changed.profitMinor = d.profitAmount === null || d.profitAmount === "" ? null : parseMoney(d.profitAmount, "profitAmount");
    if (d.noteToAgent !== undefined) order.noteToAgent = d.noteToAgent;
    if (d.internalNote !== undefined) order.internalNote = d.internalNote;
    if (d.commission !== undefined) order.commission.rate = changed.rate = d.commission ? rateFromInput(d.commission) : null;
    if (d.eligible !== undefined) {
      order.commission.eligible = changed.eligible = d.eligible;
      if (d.eligible && order.commission.status === "not_eligible") order.commission.status = "pending";
    }
    recalc(order);
    await order.save();
    await audit(req, "order.updated", { targetType: "order", targetId: order._id, meta: { orderNumber: order.orderNumber, ...changed } });
    res.json({ order: await loadOrderOut(order.toObject()) });
  })
);

router.post(
  "/orders/:id/status",
  validate(orderStatusSchema),
  ah(async (req, res) => {
    const order = await PortalOrder.findById(oid(req.params.id));
    if (!order) throw notFound();
    const { status, note } = req.body;
    const from = FLOW.indexOf(order.status);
    const ok = order.status !== "cancelled" && order.status !== "paid_in_full" && (status === "cancelled" || FLOW.indexOf(status) > from);
    if (!ok) throw new HttpError(409, "bad_transition", `Cannot move from ${order.status} to ${status}`);
    order.status = status;
    order.events.push({ status, at: new Date(), byUserId: req.portal.user._id, note: note || undefined });
    recalc(order);
    await order.save();
    await audit(req, `order.${status}`, { targetType: "order", targetId: order._id, meta: { orderNumber: order.orderNumber, note: note || undefined, commission: order.commission.status } });
    const user = await agentUser(order.agentId);
    if (user) emailOrderStatus(user, order, status).catch(() => {});
    res.json({ order: await loadOrderOut(order.toObject()) });
  })
);

const syncShare = async (order) => {
  const agent = await PortalAgent.findById(order.agentId, { userId: 1 }).lean();
  for (const d of order.documents) {
    await PortalFile.updateOne({ _id: d.fileId }, d.visibleToAgent ? { $addToSet: { sharedWithUserIds: agent.userId } } : { $pull: { sharedWithUserIds: agent.userId } });
  }
};

router.post(
  "/orders/:id/documents",
  validate(orderDocsSchema),
  ah(async (req, res) => {
    const order = await PortalOrder.findById(oid(req.params.id));
    if (!order) throw notFound();
    const ids = await claimFiles(req.body.files, req.portal.user._id);
    ids.forEach((fileId) => order.documents.push({ fileId, label: req.body.label, visibleToAgent: req.body.visibleToAgent, addedAt: new Date() }));
    await order.save();
    await syncShare(order);
    await audit(req, "order.documents_added", { targetType: "order", targetId: order._id, meta: { count: ids.length, visibleToAgent: req.body.visibleToAgent } });
    res.json({ order: await loadOrderOut(order.toObject()) });
  })
);

router.patch(
  "/orders/:id/documents/:fileId",
  validate(orderDocPatchSchema),
  ah(async (req, res) => {
    const order = await PortalOrder.findById(oid(req.params.id));
    if (!order) throw notFound();
    const doc = order.documents.find((d) => String(d.fileId) === String(req.params.fileId));
    if (!doc) throw notFound();
    if (req.body.visibleToAgent !== undefined) doc.visibleToAgent = req.body.visibleToAgent;
    if (req.body.label !== undefined) doc.label = req.body.label;
    await order.save();
    await syncShare(order);
    await audit(req, "order.document_updated", { targetType: "order", targetId: order._id, meta: { fileId: req.params.fileId, visibleToAgent: doc.visibleToAgent } });
    res.json({ order: await loadOrderOut(order.toObject()) });
  })
);

// ---------- Commission & payouts ----------
const adminCommissionRows = async (req) => {
  const q = parseQuery(req.query);
  const filter = { ...parseRange(q) };
  if (q.status) filter["commission.status"] = q.status;
  if (q.agentId) filter.agentId = oid(q.agentId);
  const orders = await PortalOrder.find(filter).sort({ createdAt: -1 }).limit(5000).populate("buyerId", "company").populate("agentId", "agentNumber firstName").lean();
  return orders.map((o) => ({
    orderId: String(o._id),
    orderNumber: o.orderNumber,
    agent: agentRef(o.agentId),
    buyer: o.buyerId?.company || "",
    product: o.product,
    orderStatus: o.status,
    status: o.commission?.status || "pending",
    amountMinor: o.commission?.amountMinor ?? null,
    rate: o.commission?.rate || null,
    currency: o.currency,
    createdAt: o.createdAt,
    payableAt: o.commission?.payableAt || null,
    paidAt: o.commission?.paidAt || null,
  }));
};

router.get(
  "/commissions",
  ah(async (req, res) => {
    const items = await adminCommissionRows(req);
    const sum = (s) => items.filter((i) => i.status === s).reduce((a, i) => a + (i.amountMinor || 0), 0);
    res.json({ items, totals: { pendingMinor: sum("pending"), payableMinor: sum("payable"), paidMinor: sum("paid"), currency: "USD" } });
  })
);

router.get(
  "/commissions.csv",
  ah(async (req, res) => {
    const items = await adminCommissionRows(req);
    const head = ["Order", "Agent", "Buyer", "Product", "Order status", "Commission status", "Commission", "Currency", "Order date", "Payable date", "Paid date"];
    const lines = [head.map(csvCell).join(",")].concat(
      items.map((i) => [i.orderNumber, i.agent?.agentNumber, i.buyer, i.product, i.orderStatus, i.status, minorToDecimal(i.amountMinor), i.currency, i.createdAt?.toISOString().slice(0, 10), i.payableAt ? new Date(i.payableAt).toISOString().slice(0, 10) : "", i.paidAt ? new Date(i.paidAt).toISOString().slice(0, 10) : ""].map(csvCell).join(","))
    );
    await audit(req, "commission.exported", { meta: { rows: items.length } });
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="commission.csv"');
    res.send("\uFEFF" + lines.join("\r\n"));
  })
);

router.post(
  "/payouts",
  validate(payoutSchema),
  ah(async (req, res) => {
    const agent = await PortalAgent.findById(oid(req.body.agentId)).lean();
    if (!agent) throw notFound();
    const orderIds = req.body.orderIds.map(oid);
    const orders = await PortalOrder.find({ _id: { $in: orderIds }, agentId: agent._id, "commission.status": "payable" });
    if (orders.length !== orderIds.length) throw new HttpError(409, "not_payable", "Every selected order must belong to this agent and have payable commission.");
    const currencies = [...new Set(orders.map((o) => o.currency))];
    if (currencies.length > 1) throw new HttpError(409, "mixed_currency", "Record one payout per currency.");
    const [proofFileId] = await claimFiles([req.body.proof], req.portal.user._id);
    await PortalFile.updateOne({ _id: proofFileId }, { $addToSet: { sharedWithUserIds: agent.userId } });
    const amountMinor = orders.reduce((a, o) => a + o.commission.amountMinor, 0);
    const paidAt = req.body.paidAt || new Date();
    const payout = await PortalPayout.create({ agentId: agent._id, orderIds, amountMinor, currency: currencies[0], paidAt, reference: req.body.reference, note: req.body.note, proofFileId, createdBy: req.portal.user._id });
    // Only flip orders that are still payable (guards against a double submit).
    const r = await PortalOrder.updateMany({ _id: { $in: orderIds }, "commission.status": "payable" }, { $set: { "commission.status": "paid", "commission.paidAt": paidAt, "commission.payoutId": payout._id } });
    if (r.modifiedCount !== orderIds.length) {
      await PortalOrder.updateMany({ "commission.payoutId": payout._id }, { $set: { "commission.status": "payable", "commission.paidAt": null, "commission.payoutId": null } });
      await PortalPayout.deleteOne({ _id: payout._id });
      throw new HttpError(409, "not_payable", "Some commissions were changed at the same time. Please try again.");
    }
    await audit(req, "payout.recorded", { targetType: "payout", targetId: payout._id, meta: { agentNumber: agent.agentNumber, amountMinor, currency: currencies[0], orders: orders.map((o) => o.orderNumber) } });
    const user = await PortalUser.findById(agent.userId).lean();
    if (user) emailPayout(user, `${minorToDecimal(amountMinor)} ${currencies[0]}`).catch(() => {});
    res.status(201).json({ payout });
  })
);

router.get(
  "/payouts",
  ah(async (req, res) => {
    const filter = {};
    if (req.query.agentId) filter.agentId = oid(req.query.agentId);
    const items = await PortalPayout.find(filter).sort({ paidAt: -1 }).limit(500).populate("agentId", "agentNumber firstName").lean();
    res.json({ items: items.map((p) => ({ ...p, agent: agentRef(p.agentId), agentId: p.agentId?._id })) });
  })
);

// ---------- Chat ----------
router.get(
  "/chat",
  ah(async (_req, res) => {
    const convs = await PortalConversation.find({ lastMessageAt: { $ne: null } }).sort({ lastMessageAt: -1 }).limit(500).populate("agentId", "agentNumber firstName").lean();
    const unread = await PortalMessage.aggregate([{ $match: { senderRole: "agent", readAt: null } }, { $group: { _id: "$agentId", n: { $sum: 1 } } }]);
    const u = Object.fromEntries(unread.map((r) => [String(r._id), r.n]));
    res.json({ items: convs.filter((c) => c.agentId).map((c) => ({ agent: agentRef(c.agentId), lastMessageAt: c.lastMessageAt, lastMessagePreview: c.lastMessagePreview || "", unread: u[String(c.agentId._id)] || 0 })) });
  })
);

router.get(
  "/chat/:agentId/messages",
  ah(async (req, res) => {
    const agent = await PortalAgent.findById(oid(req.params.agentId)).lean();
    if (!agent) throw notFound();
    const q = parseQuery(req.query);
    const filter = { agentId: agent._id };
    if (q.after) filter.createdAt = { $gt: q.after };
    const msgs = await PortalMessage.find(filter).sort({ createdAt: q.after ? 1 : -1 }).limit(q.after ? 200 : 200).lean();
    if (!q.after) msgs.reverse();
    res.json({ messages: await messageOut(msgs), agent: agentRef(agent) });
  })
);

router.post(
  "/chat/:agentId/messages",
  validate(chatSendSchema),
  ah(async (req, res) => {
    const agent = await PortalAgent.findById(oid(req.params.agentId)).lean();
    if (!agent) throw notFound();
    const fileIds = await claimFiles(req.body.files, req.portal.user._id);
    if (fileIds.length) await PortalFile.updateMany({ _id: { $in: fileIds } }, { $addToSet: { sharedWithUserIds: agent.userId } });
    const msg = await postMessage({ agentId: agent._id, user: req.portal.user, role: "admin", kind: "text", body: req.body.body, fileIds });
    const [out] = await messageOut([msg.toObject()]);
    res.status(201).json({ message: out });
  })
);

router.post(
  "/chat/:agentId/read",
  ah(async (req, res) => {
    await PortalMessage.updateMany({ agentId: oid(req.params.agentId), senderRole: "agent", readAt: null }, { $set: { readAt: new Date() } });
    res.json({ ok: true });
  })
);

// ---------- Settings ----------
const settingsOut = (s) => ({
  buyerExpiryMonths: s.buyerExpiryMonths,
  buyerWarningDays: s.buyerWarningDays,
  repeatWindowMonths: s.repeatWindowMonths,
  currency: s.currency,
  defaultCommission: s.defaultCommission || null,
  chatAlertMinutes: s.chatAlertMinutes,
});

router.get("/settings", ah(async (_req, res) => res.json({ settings: settingsOut(await getSettings()) })));

router.put(
  "/settings",
  validate(settingsSchema),
  ah(async (req, res) => {
    await getSettings();
    const { defaultCommission, ...rest } = req.body;
    const set = { ...rest };
    if (defaultCommission !== undefined) set.defaultCommission = defaultCommission ? rateFromInput(defaultCommission) : null;
    const s = await PortalSettings.findByIdAndUpdate("global", { $set: set }, { returnDocument: "after" }).lean();
    await audit(req, "settings.updated", { meta: set });
    res.json({ settings: settingsOut(s) });
  })
);

// ---------- Reports ----------
router.get(
  "/reports",
  ah(async (req, res) => {
    const q = parseQuery(req.query);
    const match = parseRange(q);
    const [months, agents, sources] = await Promise.all([
      PortalOrder.aggregate([
        { $match: match },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
            orders: { $sum: 1 },
            paidInFull: { $sum: { $cond: [{ $eq: ["$status", "paid_in_full"] }, 1, 0] } },
            commissionMinor: { $sum: { $ifNull: ["$commission.amountMinor", 0] } },
            profitMinor: { $sum: { $ifNull: ["$profitMinor", 0] } },
          },
        },
        { $sort: { _id: -1 } },
      ]),
      PortalOrder.aggregate([{ $match: match }, { $group: { _id: "$agentId", orders: { $sum: 1 }, commissionMinor: { $sum: { $ifNull: ["$commission.amountMinor", 0] } } } }]),
      PortalApplication.aggregate([
        { $match: match },
        { $group: { _id: "$source", applications: { $sum: 1 }, approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } } } },
        { $sort: { applications: -1 } },
      ]),
    ]);
    const allAgents = await PortalAgent.find({}, { agentNumber: 1, firstName: 1 }).lean();
    const buyerCounts = Object.fromEntries((await PortalBuyer.aggregate([{ $group: { _id: "$agentId", n: { $sum: 1 } } }])).map((r) => [String(r._id), r.n]));
    const byAgent = Object.fromEntries(agents.map((a) => [String(a._id), a]));
    res.json({
      months: months.map((m) => ({ month: m._id, orders: m.orders, paidInFull: m.paidInFull, commissionMinor: m.commissionMinor, profitMinor: m.profitMinor })),
      agents: allAgents.map((a) => ({ agentNumber: a.agentNumber, firstName: a.firstName, buyers: buyerCounts[String(a._id)] || 0, orders: byAgent[String(a._id)]?.orders || 0, commissionMinor: byAgent[String(a._id)]?.commissionMinor || 0 })),
      sources: sources.map((s) => ({ source: s._id, applications: s.applications, approved: s.approved })),
      currency: "USD",
    });
  })
);

// ---------- Jobs ----------
router.post(
  "/jobs/run",
  ah(async (req, res) => {
    const result = await runJobs();
    await audit(req, "jobs.run", { meta: result });
    res.json({ ok: true, ...result });
  })
);

export default router;

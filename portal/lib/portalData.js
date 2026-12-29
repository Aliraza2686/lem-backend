// Serializers and shared logic for buyers, orders, commission and chat.
// Agent serializers deliberately leave out profit, invoice value, internal notes and duplicate info.
import mongoose from "mongoose";
import { PortalFile, PortalConversation, PortalMessage, ORDER_STATUSES } from "../models/index.js";
import { fileMeta } from "./files.js";
import { notFound } from "./http.js";

export const FLOW = ORDER_STATUSES.filter((s) => s !== "cancelled");
export const OPEN_STATUSES = FLOW.filter((s) => s !== "paid_in_full");

export const oid = (id) => {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  return new mongoose.Types.ObjectId(String(id));
};

export const buyerForAgent = (b) => ({
  id: String(b._id),
  company: b.company,
  country: b.country,
  city: b.city || "",
  contactName: b.contactName || "",
  phone: b.phone || "",
  wechatId: b.wechatId || "",
  email: b.email || "",
  website: b.website || "",
  mineralsNeeded: b.mineralsNeeded || [],
  expectedQuantity: b.expectedQuantity || "",
  notes: b.notes || "",
  status: b.status,
  messageToAgent: ["info_requested", "rejected"].includes(b.status) ? b.messageToAgent || null : null,
  expiresAt: b.status === "approved" ? b.expiresAt : null,
  createdAt: b.createdAt,
  approvedAt: b.approvedAt || null,
});

const commissionForAgent = (o) => ({
  status: o.commission?.status || "pending",
  amountMinor: o.commission?.amountMinor ?? null,
  currency: o.currency,
  eligible: o.commission?.eligible !== false,
});

export const orderSummaryForAgent = (o, buyer) => ({
  id: String(o._id),
  orderNumber: o.orderNumber,
  buyer: buyer ? { id: String(buyer._id), company: buyer.company } : null,
  product: o.product,
  quantityKg: o.quantityKg,
  status: o.status,
  createdAt: o.createdAt,
  updatedAt: o.updatedAt,
  commission: commissionForAgent(o),
});

const filesById = async (ids) => {
  const files = await PortalFile.find({ _id: { $in: ids } }).lean();
  return Object.fromEntries(files.map((f) => [String(f._id), f]));
};

export const orderDetailForAgent = async (o, buyer) => {
  const visible = (o.documents || []).filter((d) => d.visibleToAgent);
  const fm = await filesById(visible.map((d) => d.fileId));
  return {
    ...orderSummaryForAgent(o, buyer),
    events: (o.events || []).map((e) => ({ status: e.status, at: e.at, note: e.note || "" })),
    noteToAgent: o.noteToAgent || "",
    documents: visible.map((d) => ({ fileId: String(d.fileId), label: d.label || "", name: fm[String(d.fileId)]?.originalName || "document", format: fm[String(d.fileId)]?.format, addedAt: d.addedAt })),
    steps: FLOW,
  };
};

export const orderForAdmin = async (o, { buyer, agent, users = {} } = {}) => {
  const fm = await filesById((o.documents || []).map((d) => d.fileId));
  return {
    ...orderSummaryForAgent(o, buyer),
    agent: agent ? { id: String(agent._id), agentNumber: agent.agentNumber, firstName: agent.firstName } : null,
    currency: o.currency,
    invoiceMinor: o.invoiceMinor ?? null,
    profitMinor: o.profitMinor ?? null,
    noteToAgent: o.noteToAgent || "",
    internalNote: o.internalNote || "",
    events: (o.events || []).map((e) => ({ status: e.status, at: e.at, note: e.note || "", by: users[String(e.byUserId)] || null })),
    documents: (o.documents || []).map((d) => ({ fileId: String(d.fileId), label: d.label || "", name: fm[String(d.fileId)]?.originalName || "document", format: fm[String(d.fileId)]?.format, visibleToAgent: Boolean(d.visibleToAgent), addedAt: d.addedAt })),
    commission: {
      eligible: o.commission?.eligible !== false,
      rate: o.commission?.rate || null,
      amountMinor: o.commission?.amountMinor ?? null,
      status: o.commission?.status || "pending",
      payableAt: o.commission?.payableAt || null,
      paidAt: o.commission?.paidAt || null,
      payoutId: o.commission?.payoutId ? String(o.commission.payoutId) : null,
    },
    steps: FLOW,
  };
};

// ---------- Chat ----------
export const conversationFor = async (agentId) =>
  PortalConversation.findOneAndUpdate({ agentId }, { $setOnInsert: { agentId } }, { upsert: true, returnDocument: "after" });

export const messageOut = async (messages) => {
  const fm = await filesById(messages.flatMap((m) => m.fileIds || []));
  return messages.map((m) => ({
    id: String(m._id),
    senderRole: m.senderRole,
    kind: m.kind,
    body: m.body || "",
    product: m.product || "",
    files: (m.fileIds || []).map((id) => fm[String(id)]).filter(Boolean).map(fileMeta),
    readAt: m.readAt,
    createdAt: m.createdAt,
  }));
};

export const KIND_PREVIEW = { price_request: "Price request", document_request: "Document request", sample_request: "Sample request" };

export const postMessage = async ({ agentId, user, role, kind = "text", body = "", product = "", fileIds = [] }) => {
  const conv = await conversationFor(agentId);
  const msg = await PortalMessage.create({ conversationId: conv._id, agentId, senderUserId: user._id, senderRole: role, kind, body, product, fileIds });
  const preview = (body || (kind !== "text" ? `${KIND_PREVIEW[kind]}${product ? `: ${product}` : ""}` : fileIds.length ? "📎 File" : "")).slice(0, 140);
  await PortalConversation.updateOne({ _id: conv._id }, { $set: { lastMessageAt: msg.createdAt, lastMessagePreview: preview } });
  return msg;
};

export const parseRange = (q, field = "createdAt") => {
  const f = {};
  if (q.from) f.$gte = q.from;
  if (q.to) f.$lte = new Date(q.to.getTime() + 24 * 3600 * 1000 - 1);
  return Object.keys(f).length ? { [field]: f } : {};
};

import { rangeQuery } from "./schemas.js";
import { HttpError } from "./http.js";
/** Parses list/range query params; bad input is a 400, never a 500. */
export const parseQuery = (query) => {
  const r = rangeQuery.safeParse(query || {});
  if (!r.success) throw new HttpError(400, "validation_error", "Invalid filter");
  return r.data;
};

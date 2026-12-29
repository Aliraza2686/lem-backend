// Agent portal models. Every collection is prefixed `portal_` so nothing collides with
// the website's existing collections (users, products, articles, ...) in the same database.
import mongoose from "mongoose";

const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const opts = (collection) => ({ collection, timestamps: true });
export const LOCALES = ["en", "zh", "ur"];

// ---------- Users & auth ----------
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: null },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ["applicant", "agent", "admin"], required: true, default: "applicant" },
    status: { type: String, enum: ["active", "suspended"], default: "active" },
    locale: { type: String, enum: LOCALES, default: "en" },
    emailVerifiedAt: { type: Date, default: null },
    totpSecretEnc: { type: String, default: null },
    totpPendingSecretEnc: { type: String, default: null },
    totpEnabled: { type: Boolean, default: false },
    totpLastCounter: { type: Number, default: 0 },
    lastLoginAt: Date,
  },
  opts("portal_users")
);
export const PortalUser = mongoose.models.PortalUser || mongoose.model("PortalUser", userSchema);

const sessionSchema = new Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: ObjectId, ref: "PortalUser", required: true, index: true },
    // full: normal access. totp: password ok, waiting for code. enroll: admin must set up TOTP.
    stage: { type: String, enum: ["full", "totp", "enroll"], default: "full" },
    expiresAt: { type: Date, required: true },
    ip: String,
    userAgent: String,
  },
  opts("portal_sessions")
);
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const PortalSession = mongoose.models.PortalSession || mongoose.model("PortalSession", sessionSchema);

const tokenSchema = new Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: ObjectId, ref: "PortalUser", required: true, index: true },
    purpose: { type: String, enum: ["verify_email", "reset_password"], required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  opts("portal_tokens")
);
tokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const PortalToken = mongoose.models.PortalToken || mongoose.model("PortalToken", tokenSchema);

export const FILE_KINDS = ["id_document", "business_licence", "other", "order_document", "payout_proof", "chat", "lab_report"];

// ---------- Files (Cloudinary, private "authenticated" delivery) ----------
const fileSchema = new Schema(
  {
    publicId: { type: String, required: true, unique: true },
    ownerUserId: { type: ObjectId, ref: "PortalUser", default: null, index: true },
    claimTokenHash: { type: String, default: null },
    kind: { type: String, enum: FILE_KINDS, default: "other" },
    // Users other than the owner who may open this file (e.g. the agent an order document or chat file was shared with).
    sharedWithUserIds: { type: [{ type: ObjectId, ref: "PortalUser" }], default: [], index: true },
    status: { type: String, enum: ["reserved", "attached"], default: "reserved" },
    format: String,
    bytes: Number,
    originalName: { type: String, maxlength: 200 },
  },
  opts("portal_files")
);
export const PortalFile = mongoose.models.PortalFile || mongoose.model("PortalFile", fileSchema);

// ---------- Applications ----------
export const APPLICATION_STATUSES = ["submitted", "under_review", "info_requested", "approved", "rejected"];

const historySchema = new Schema(
  {
    status: { type: String, enum: APPLICATION_STATUSES },
    at: { type: Date, default: Date.now },
    byUserId: { type: ObjectId, ref: "PortalUser", default: null },
    note: String,
  },
  { _id: false }
);

const replySchema = new Schema(
  {
    message: String,
    fileIds: [{ type: ObjectId, ref: "PortalFile" }],
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const applicationSchema = new Schema(
  {
    userId: { type: ObjectId, ref: "PortalUser", required: true, unique: true },
    status: { type: String, enum: APPLICATION_STATUSES, default: "submitted", index: true },
    fullName: { type: String, required: true },
    email: { type: String, required: true, lowercase: true },
    whatsapp: String,
    phone: String,
    wechatId: String,
    profileLinks: [{ _id: false, label: String, url: String }],
    country: { type: String, required: true },
    city: String,
    languages: [String],
    entityType: { type: String, enum: ["individual", "company"], required: true },
    companyName: String,
    yearsInTrade: Number,
    mineralsSold: [String],
    buyerTypes: [String],
    lastSale: String,
    heardFrom: String,
    source: { type: String, default: "direct", index: true },
    inviteId: { type: ObjectId, ref: "PortalInvite", default: null },
    locale: { type: String, enum: LOCALES, default: "en" },
    consentAt: Date,
    consentDataTransferAt: Date,
    consentIp: String,
    idDocumentIds: [{ type: ObjectId, ref: "PortalFile" }],
    history: [historySchema],
    infoRequestMessage: String,
    rejectionReason: String,
    replies: [replySchema],
    agentId: { type: ObjectId, ref: "PortalAgent", default: null },
  },
  opts("portal_applications")
);
export const PortalApplication =
  mongoose.models.PortalApplication || mongoose.model("PortalApplication", applicationSchema);

// ---------- Commission ----------
// profit_share: a share (basis points, 2000 = 20%) of Lumina's profit on the order.
// fixed_per_ton: a fixed amount (minor units, e.g. US cents) per tonne.
export const COMMISSION_TYPES = ["profit_share", "fixed_per_ton"];
const commissionRateSchema = new Schema(
  {
    type: { type: String, enum: COMMISSION_TYPES, required: true },
    rateBps: { type: Number, default: null },
    perTonMinor: { type: Number, default: null },
  },
  { _id: false }
);

// ---------- Agents ----------
const agentSchema = new Schema(
  {
    userId: { type: ObjectId, ref: "PortalUser", required: true, unique: true },
    applicationId: { type: ObjectId, ref: "PortalApplication", required: true },
    agentNumber: { type: String, required: true, unique: true },
    seq: { type: Number, required: true, unique: true },
    firstName: { type: String, required: true },
    country: { type: String, required: true },
    status: { type: String, enum: ["active", "suspended"], default: "active", index: true },
    approvedAt: Date,
    approvedBy: { type: ObjectId, ref: "PortalUser" },
    // Default commission for new orders. null = use the default in settings.
    commission: { type: commissionRateSchema, default: null },
    // Bank details for payouts, AES-256-GCM encrypted. Shown masked; admin views are audit-logged.
    bankEnc: { type: String, default: null },
    bankMasked: { type: String, default: null },
    bankUpdatedAt: { type: Date, default: null },
  },
  opts("portal_agents")
);
export const PortalAgent = mongoose.models.PortalAgent || mongoose.model("PortalAgent", agentSchema);

// Atomic counters (agent numbers never repeat, even after deletion).
const counterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } }, { collection: "portal_counters" });
export const PortalCounter = mongoose.models.PortalCounter || mongoose.model("PortalCounter", counterSchema);

export const nextSeq = async (name) => {
  const doc = await PortalCounter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { returnDocument: "after", upsert: true });
  return doc.seq;
};

// ---------- Invite links ----------
const inviteSchema = new Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    tokenHint: String, // last 4 characters, shown in admin lists
    label: { type: String, required: true },
    source: { type: String, required: true },
    note: String,
    expiresAt: { type: Date, default: null },
    singleUse: { type: Boolean, default: false },
    useCount: { type: Number, default: 0 },
    revokedAt: { type: Date, default: null },
    createdBy: { type: ObjectId, ref: "PortalUser" },
  },
  opts("portal_invites")
);
export const PortalInvite = mongoose.models.PortalInvite || mongoose.model("PortalInvite", inviteSchema);

// ---------- Audit log ----------
const auditSchema = new Schema(
  {
    actorId: { type: ObjectId, ref: "PortalUser", default: null },
    actorEmail: String,
    action: { type: String, required: true },
    targetType: String,
    targetId: String,
    meta: Schema.Types.Mixed,
    ip: String,
  },
  opts("portal_audit_logs")
);
auditSchema.index({ createdAt: -1 });
export const PortalAudit = mongoose.models.PortalAudit || mongoose.model("PortalAudit", auditSchema);

// ---------- Rate limit buckets ----------
const rateSchema = new Schema(
  { key: { type: String, required: true, unique: true }, count: { type: Number, default: 0 }, expiresAt: Date },
  { collection: "portal_rate_limits" }
);
rateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const PortalRate = mongoose.models.PortalRate || mongoose.model("PortalRate", rateSchema);

// ---------- Settings (one document, _id "global") ----------
const settingsSchema = new Schema(
  {
    _id: { type: String, default: "global" },
    buyerExpiryMonths: { type: Number, default: 6 },
    buyerWarningDays: { type: Number, default: 30 },
    repeatWindowMonths: { type: Number, default: 12 },
    currency: { type: String, default: "USD" },
    // No default rate until the owner sets one: commission stays "rate not set" until then.
    defaultCommission: { type: commissionRateSchema, default: null },
    chatAlertMinutes: { type: Number, default: 10 },
  },
  { collection: "portal_settings", timestamps: true }
);
export const PortalSettings = mongoose.models.PortalSettings || mongoose.model("PortalSettings", settingsSchema);
export const getSettings = async () =>
  (await PortalSettings.findById("global").lean()) || (await PortalSettings.create({ _id: "global" })).toObject();

// ---------- Buyers ----------
export const BUYER_STATUSES = ["pending", "approved", "rejected", "info_requested", "expired"];
const buyerHistorySchema = new Schema(
  { status: String, at: { type: Date, default: Date.now }, byUserId: { type: ObjectId, ref: "PortalUser" }, note: String },
  { _id: false }
);
const buyerSchema = new Schema(
  {
    agentId: { type: ObjectId, ref: "PortalAgent", required: true, index: true },
    company: { type: String, required: true },
    country: { type: String, required: true },
    city: String,
    contactName: String,
    phone: String,
    wechatId: String,
    email: String,
    website: String,
    mineralsNeeded: [String],
    expectedQuantity: String,
    notes: String,
    // Normalised keys for duplicate checks (admin only).
    keys: {
      company: { type: String, index: true },
      website: { type: String, index: true },
      phone: { type: String, index: true },
      email: { type: String, index: true },
    },
    status: { type: String, enum: BUYER_STATUSES, default: "pending", index: true },
    messageToAgent: String, // info request or rejection reason, visible to the agent
    agentReply: String,
    history: [buyerHistorySchema],
    approvedAt: Date,
    firstOrderAt: { type: Date, default: null },
    lastOrderAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null, index: true },
    expiryWarnedAt: { type: Date, default: null },
  },
  opts("portal_buyers")
);
export const PortalBuyer = mongoose.models.PortalBuyer || mongoose.model("PortalBuyer", buyerSchema);

// ---------- Orders & commission ----------
export const ORDER_STATUSES = ["enquiry", "quoted", "contract_signed", "advance_paid", "shipped", "paid_in_full", "cancelled"];
export const COMMISSION_STATUSES = ["pending", "payable", "paid", "cancelled", "not_eligible"];
const orderEventSchema = new Schema(
  { status: String, at: { type: Date, default: Date.now }, byUserId: { type: ObjectId, ref: "PortalUser" }, note: String },
  { _id: false }
);
const orderDocSchema = new Schema(
  { fileId: { type: ObjectId, ref: "PortalFile", required: true }, label: String, visibleToAgent: { type: Boolean, default: false }, addedAt: { type: Date, default: Date.now } },
  { _id: false }
);
const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true },
    agentId: { type: ObjectId, ref: "PortalAgent", required: true, index: true },
    buyerId: { type: ObjectId, ref: "PortalBuyer", required: true, index: true },
    product: { type: String, required: true }, // mineral name / grade as agreed
    quantityKg: { type: Number, required: true }, // integer kilograms
    currency: { type: String, default: "USD" },
    invoiceMinor: { type: Number, default: null }, // admin only
    profitMinor: { type: Number, default: null }, // admin only, never sent to agents
    status: { type: String, enum: ORDER_STATUSES, default: "enquiry", index: true },
    events: [orderEventSchema],
    documents: [orderDocSchema],
    noteToAgent: String,
    internalNote: String, // admin only
    commission: {
      eligible: { type: Boolean, default: true },
      rate: { type: commissionRateSchema, default: null }, // copied when the order is created
      amountMinor: { type: Number, default: null },
      status: { type: String, enum: COMMISSION_STATUSES, default: "pending", index: true },
      payableAt: Date,
      paidAt: Date,
      payoutId: { type: ObjectId, ref: "PortalPayout", default: null },
    },
  },
  opts("portal_orders")
);
orderSchema.index({ agentId: 1, createdAt: -1 });
export const PortalOrder = mongoose.models.PortalOrder || mongoose.model("PortalOrder", orderSchema);

const payoutSchema = new Schema(
  {
    agentId: { type: ObjectId, ref: "PortalAgent", required: true, index: true },
    orderIds: [{ type: ObjectId, ref: "PortalOrder" }],
    amountMinor: { type: Number, required: true },
    currency: { type: String, default: "USD" },
    paidAt: { type: Date, required: true },
    reference: String,
    note: String,
    proofFileId: { type: ObjectId, ref: "PortalFile", required: true },
    createdBy: { type: ObjectId, ref: "PortalUser" },
  },
  opts("portal_payouts")
);
export const PortalPayout = mongoose.models.PortalPayout || mongoose.model("PortalPayout", payoutSchema);

// ---------- Chat ----------
export const MESSAGE_KINDS = ["text", "price_request", "document_request", "sample_request"];
const conversationSchema = new Schema(
  {
    agentId: { type: ObjectId, ref: "PortalAgent", required: true, unique: true },
    lastMessageAt: { type: Date, default: null, index: true },
    lastMessagePreview: String,
  },
  opts("portal_conversations")
);
export const PortalConversation = mongoose.models.PortalConversation || mongoose.model("PortalConversation", conversationSchema);

const messageSchema = new Schema(
  {
    conversationId: { type: ObjectId, ref: "PortalConversation", required: true, index: true },
    agentId: { type: ObjectId, ref: "PortalAgent", required: true, index: true },
    senderUserId: { type: ObjectId, ref: "PortalUser", required: true },
    senderRole: { type: String, enum: ["agent", "admin"], required: true },
    kind: { type: String, enum: MESSAGE_KINDS, default: "text" },
    body: { type: String, default: "" },
    product: String,
    fileIds: [{ type: ObjectId, ref: "PortalFile" }],
    readAt: { type: Date, default: null }, // read by the other side
    alertedAt: { type: Date, default: null }, // unread-message email sent
  },
  opts("portal_messages")
);
messageSchema.index({ agentId: 1, createdAt: 1 });
messageSchema.index({ readAt: 1, alertedAt: 1, createdAt: 1 });
export const PortalMessage = mongoose.models.PortalMessage || mongoose.model("PortalMessage", messageSchema);

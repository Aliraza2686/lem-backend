// Agent portal models. Every collection is prefixed `portal_` so nothing collides with
// the website's existing collections (users, products, articles, ...) in the same database.
import mongoose from "mongoose";

const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const opts = (collection) => ({ collection, timestamps: true });

// ---------- Users & auth ----------
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: null },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ["applicant", "agent", "admin"], required: true, default: "applicant" },
    status: { type: String, enum: ["active", "suspended"], default: "active" },
    locale: { type: String, enum: ["en", "zh"], default: "en" },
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

// ---------- Files (Cloudinary, private "authenticated" delivery) ----------
const fileSchema = new Schema(
  {
    publicId: { type: String, required: true, unique: true },
    ownerUserId: { type: ObjectId, ref: "PortalUser", default: null, index: true },
    claimTokenHash: { type: String, default: null },
    kind: { type: String, enum: ["id_document", "business_licence", "other"], default: "other" },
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
    locale: { type: String, enum: ["en", "zh"], default: "en" },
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

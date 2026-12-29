import { z } from "zod";

const str = (max, min = 0) => z.string().trim().min(min).max(max);
const optStr = (max) => z.string().trim().max(max).optional().default("");

export const BUYER_TYPES = ["refinery", "refractory", "ceramic", "glass", "chemical", "fertiliser", "steel", "drilling", "trader", "other"];
export const LANGUAGES = ["zh", "en", "ur", "ar", "ru", "fr", "es", "other"];

export const email = z.string().trim().toLowerCase().email().max(254);
export const password = z.string().min(8, "Password must be at least 8 characters").max(128);
export const locale = z.enum(["en", "zh", "ur"]).default("en");

export const fileClaim = z.object({
  publicId: str(200, 1),
  claimToken: str(200, 1),
});

const profileLink = z.object({
  label: str(40).optional().default(""),
  url: z
    .string()
    .trim()
    .max(300)
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "Link must start with http:// or https://"),
});

export const applySchema = z
  .object({
    fullName: str(100, 2),
    email,
    password,
    whatsapp: optStr(40),
    phone: optStr(40),
    wechatId: optStr(60),
    profileLinks: z.array(profileLink).max(3).optional().default([]),
    country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Choose a country"),
    city: optStr(80),
    languages: z.array(z.enum(LANGUAGES)).max(8).optional().default([]),
    entityType: z.enum(["individual", "company"]),
    companyName: optStr(120),
    yearsInTrade: z.coerce.number().int().min(0).max(60).optional().default(0),
    mineralsSold: z.array(str(60, 1)).max(20).optional().default([]),
    buyerTypes: z.array(z.enum(BUYER_TYPES)).max(BUYER_TYPES.length).optional().default([]),
    lastSale: optStr(1000),
    heardFrom: optStr(200),
    ref: optStr(60),
    invite: optStr(120),
    locale,
    consentTerms: z.literal(true, { message: "Please accept to continue" }),
    consentDataTransfer: z.literal(true, { message: "Please accept to continue" }),
    idDocuments: z.array(fileClaim).min(1, "Please upload your ID").max(4),
    hp: z.string().max(500).optional().default(""), // honeypot: real people never fill it
  })
  .refine((d) => d.whatsapp || d.phone, { message: "Add a WhatsApp or phone number", path: ["whatsapp"] })
  .refine((d) => d.entityType === "individual" || d.companyName, { message: "Add your company name", path: ["companyName"] });

export const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
export const totpSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") });
export const tokenSchema = z.object({ token: str(200, 10) });
export const resetSchema = z.object({ token: str(200, 10), password });
export const forgotSchema = z.object({ email });
export const uploadSignSchema = z.object({
  kind: z.enum(["id_document", "business_licence", "other", "order_document", "payout_proof", "chat", "lab_report"]).default("id_document"),
  name: optStr(200),
});
export const replySchema = z.object({
  message: str(2000, 1),
  files: z.array(fileClaim).max(4).optional().default([]),
});
export const localeSchema = z.object({ locale: z.enum(["en", "zh"]) });

export const statusChangeSchema = z.object({
  status: z.enum(["under_review", "info_requested", "approved", "rejected"]),
  message: optStr(2000),
});

export const inviteCreateSchema = z.object({
  label: str(80, 1),
  source: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-_]{0,39}$/, "Use letters, numbers and dashes"),
  note: optStr(300),
  expiresAt: z.coerce.date().optional().nullable(),
  singleUse: z.boolean().optional().default(false),
});

export const listQuery = z.object({
  status: z.string().optional(),
  source: z.string().max(40).optional(),
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
});

export const cleanRef = (ref) => {
  const r = String(ref || "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "")
    .slice(0, 40);
  return r || "direct";
};

// ---------- Phases 2–4 ----------
export const localeSchemaAll = z.object({ locale: z.enum(["en", "zh", "ur"]) });

export const buyerCreateSchema = z
  .object({
    company: str(160, 2),
    country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Choose a country"),
    city: optStr(80),
    contactName: optStr(100),
    phone: optStr(40),
    wechatId: optStr(60),
    email: z.union([z.literal(""), z.string().trim().toLowerCase().email().max(254)]).optional().default(""),
    website: optStr(200),
    mineralsNeeded: z.array(str(60, 1)).max(15).optional().default([]),
    expectedQuantity: optStr(120),
    notes: optStr(2000),
  })
  .refine((d) => d.phone || d.wechatId || d.email, { message: "Add a phone, WeChat ID or email", path: ["phone"] });

export const buyerReplySchema = z.object({ message: str(2000, 1) });

export const buyerStatusSchema = z.object({
  status: z.enum(["approved", "rejected", "info_requested"]),
  message: optStr(2000),
  confirmDuplicate: z.boolean().optional().default(false),
});

const moneyStr = z.union([z.string().trim().max(20), z.number()]).optional();
const rateInput = z.object({
  type: z.enum(["profit_share", "fixed_per_ton"]),
  ratePercent: moneyStr,
  perTonAmount: moneyStr,
});

export const orderCreateSchema = z.object({
  buyerId: str(40, 1),
  product: str(120, 1),
  quantityTons: z.union([z.string().trim().max(20), z.number()]),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  invoiceAmount: moneyStr,
  profitAmount: moneyStr,
  noteToAgent: optStr(2000),
  internalNote: optStr(2000),
  commission: rateInput.optional().nullable(),
  forceEligible: z.boolean().optional().default(false),
});

export const orderPatchSchema = z.object({
  product: str(120, 1).optional(),
  quantityTons: z.union([z.string().trim().max(20), z.number()]).optional(),
  invoiceAmount: moneyStr.nullable(),
  profitAmount: moneyStr.nullable(),
  noteToAgent: z.string().trim().max(2000).optional(),
  internalNote: z.string().trim().max(2000).optional(),
  commission: rateInput.optional().nullable(),
  eligible: z.boolean().optional(),
});

export const orderStatusSchema = z.object({
  status: z.enum(["quoted", "contract_signed", "advance_paid", "shipped", "paid_in_full", "cancelled"]),
  note: optStr(1000),
});

export const orderDocsSchema = z.object({
  files: z.array(fileClaim).min(1).max(6),
  label: optStr(120),
  visibleToAgent: z.boolean().optional().default(false),
});
export const orderDocPatchSchema = z.object({ visibleToAgent: z.boolean().optional(), label: z.string().trim().max(120).optional() });

export const agentCommissionSchema = z.union([z.object({ clear: z.literal(true) }), rateInput]);

export const bankSchema = z.object({
  accountName: str(120, 2),
  bankName: str(120, 2),
  accountNumber: str(60, 4),
  swift: optStr(20),
  iban: optStr(40),
  bankAddress: optStr(300),
  notes: optStr(500),
});

export const payoutSchema = z.object({
  agentId: str(40, 1),
  orderIds: z.array(str(40, 1)).min(1).max(200),
  paidAt: z.coerce.date().optional(),
  reference: optStr(120),
  note: optStr(1000),
  proof: fileClaim,
});

export const chatSendSchema = z
  .object({
    kind: z.enum(["text", "price_request", "document_request", "sample_request"]).optional().default("text"),
    body: z.string().trim().max(4000).optional().default(""),
    product: optStr(120),
    files: z.array(fileClaim).max(4).optional().default([]),
  })
  .refine((d) => d.kind !== "text" || d.body || d.files.length, { message: "Write a message", path: ["body"] });

export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: password });

export const settingsSchema = z.object({
  buyerExpiryMonths: z.coerce.number().int().min(1).max(60).optional(),
  buyerWarningDays: z.coerce.number().int().min(1).max(180).optional(),
  repeatWindowMonths: z.coerce.number().int().min(0).max(120).optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  chatAlertMinutes: z.coerce.number().int().min(1).max(1440).optional(),
  defaultCommission: rateInput.nullable().optional(),
});

export const rangeQuery = z.object({
  status: z.string().max(30).optional(),
  agentId: z.string().max(40).optional(),
  q: z.string().max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  after: z.coerce.date().optional(),
});

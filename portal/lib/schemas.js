import { z } from "zod";

const str = (max, min = 0) => z.string().trim().min(min).max(max);
const optStr = (max) => z.string().trim().max(max).optional().default("");

export const BUYER_TYPES = ["refinery", "refractory", "ceramic", "glass", "chemical", "fertiliser", "steel", "drilling", "trader", "other"];
export const LANGUAGES = ["zh", "en", "ur", "ar", "ru", "fr", "es", "other"];

export const email = z.string().trim().toLowerCase().email().max(254);
export const password = z.string().min(8, "Password must be at least 8 characters").max(128);
export const locale = z.enum(["en", "zh"]).default("en");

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
  kind: z.enum(["id_document", "business_licence", "other"]).default("id_document"),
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

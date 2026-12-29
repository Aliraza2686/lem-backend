import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import request from "supertest";
import bcrypt from "bcryptjs";
import portalRoutes from "../index.js";
import { setFileStore } from "../lib/fileStore.js";
import { PortalUser } from "../models/index.js";
import { encrypt, generateTotpSecret, totpCode } from "../lib/crypto.js";

process.env.NODE_ENV = "test";
process.env.PORTAL_EMAIL_MODE = "log";
process.env.PORTAL_INSECURE_COOKIES = "1";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-for-hkdf-only";

// In-memory stand-in for Cloudinary.
export const fakeStore = {
  uploaded: new Map(),
  signUpload() {
    const publicId = `test/${Math.random().toString(36).slice(2)}`;
    return { publicId, uploadUrl: "memory://upload", fields: { public_id: publicId } };
  },
  async inspect(publicId) {
    return this.uploaded.get(publicId) || null;
  },
  async remove(publicId) {
    this.uploaded.delete(publicId);
  },
  signedUrl(publicId) {
    return `https://signed.example/${publicId}?exp=300`;
  },
};

let mongo;
export const startDb = async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  setFileStore(fakeStore);
};
export const stopDb = async () => {
  await mongoose.disconnect();
  await mongo?.stop();
};
export const clearDb = async () => {
  const cols = await mongoose.connection.db.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
  fakeStore.uploaded.clear();
};

export const makeApp = () => {
  const app = express();
  app.set("trust proxy", true);
  app.use(cookieParser());
  app.use("/api/portal", portalRoutes);
  return app;
};

// supertest agent that keeps cookies and always sends the CSRF header.
export const client = (app) => {
  const agent = request.agent(app);
  const wrap = (method) => (url) => agent[method](url).set("x-portal-request", "1");
  return { get: wrap("get"), post: wrap("post"), patch: wrap("patch"), put: wrap("put"), raw: agent };
};

export const uploadFake = async (c, { format = "pdf", bytes = 2048, kind = "id_document" } = {}) => {
  const res = await c.post("/api/portal/uploads/sign").send({ kind, name: "id.pdf" });
  fakeStore.uploaded.set(res.body.publicId, { format, bytes });
  return { publicId: res.body.publicId, claimToken: res.body.claimToken };
};

export const validApplication = (overrides = {}) => ({
  fullName: "Wei Zhang",
  email: `wei${Math.random().toString(36).slice(2, 8)}@example.com`,
  password: "correct horse battery",
  whatsapp: "+86 138 0000 0000",
  wechatId: "wei_trader",
  profileLinks: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/example" }],
  country: "CN",
  city: "Tianjin",
  languages: ["zh", "en"],
  entityType: "individual",
  yearsInTrade: 6,
  mineralsSold: ["celestite"],
  buyerTypes: ["chemical"],
  lastSale: "Sold 200 t of barite to a drilling fluids company.",
  heardFrom: "LinkedIn",
  ref: "linkedin",
  locale: "zh",
  consentTerms: true,
  consentDataTransfer: true,
  ...overrides,
});

export const apply = async (app, overrides = {}) => {
  const c = client(app);
  const doc = await uploadFake(c);
  const body = validApplication({ idDocuments: [doc], ...overrides });
  const res = await c.post("/api/portal/apply").send(body);
  return { c, res, body };
};

// Creates an admin with TOTP enabled and returns a logged-in client.
export const adminClient = async (app) => {
  const secret = generateTotpSecret();
  const email = `admin${Math.random().toString(36).slice(2, 6)}@example.com`;
  await PortalUser.create({
    email,
    name: "Owner",
    role: "admin",
    passwordHash: await bcrypt.hash("admin password 123", 4),
    totpEnabled: true,
    totpSecretEnc: encrypt(secret),
  });
  const c = client(app);
  const login = await c.post("/api/portal/auth/login").send({ email, password: "admin password 123" });
  if (login.body.user.stage !== "totp") throw new Error("expected totp stage");
  const v = await c.post("/api/portal/auth/totp/verify").send({ code: totpCode(secret, Math.floor(Date.now() / 30000)) });
  if (v.status !== 200) throw new Error("totp failed " + JSON.stringify(v.body));
  return c;
};

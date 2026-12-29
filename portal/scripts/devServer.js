// Local development server for the agent portal. NEVER touches the live database, real
// Cloudinary or real email:
//   - throwaway in-memory MongoDB
//   - products copied read-only from the public website API
//   - uploads stored in memory, emails kept in an outbox you can read at /__dev/outbox
//   - a dev admin and a dev agent (test values below); the admin TOTP code is at /__dev/totp
//
//   npm run portal:dev     (API on http://localhost:4000)
import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import multer from "multer";
import bcrypt from "bcryptjs";
import { MongoMemoryServer } from "mongodb-memory-server-core";

process.env.PORTAL_EMAIL_MODE = "log";
process.env.PORTAL_INSECURE_COOKIES = "1";
process.env.PORTAL_URL = process.env.PORTAL_URL || "http://localhost:3000";
process.env.JWT_SECRET = "local-dev-only-secret";
process.env.TO_EMAIL = "admin-notify@example.test";
// Local only: automated browser tests log in many times. The live API keeps its rate limits.
process.env.PORTAL_DISABLE_RATE_LIMIT = process.env.PORTAL_DISABLE_RATE_LIMIT ?? "1";

const { default: portalRoutes, startPortalJobs } = await import("../index.js");
const { setFileStore } = await import("../lib/fileStore.js");
const { outbox } = await import("../lib/mailer.js");
const { PortalUser, PortalApplication, PortalAgent, nextSeq } = await import("../models/index.js");
const { encrypt, totpCode } = await import("../lib/crypto.js");
const { default: Product } = await import("../../modals/Product.js");

const PORT = Number(process.env.PORT || 4000);
const ORIGIN = `http://localhost:${PORT}`;
// Test values for local development only (in-memory database, reset on every restart).
const DEV_AGENT = { email: "agent@dev.test", password: "dev-agent-password" };
const DEV_ADMIN = { email: "admin@dev.test", password: "dev-admin-password", totpSecret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP" };

const mongo = await MongoMemoryServer.create();
await mongoose.connect(mongo.getUri());

// ----- fake private storage -----
const blobs = new Map();
const sniff = (buf) => {
  if (buf.subarray(0, 4).toString() === "%PDF") return "pdf";
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString() === "PNG") return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  return null;
};
setFileStore({
  signUpload() {
    const publicId = `dev/${Math.random().toString(36).slice(2)}`;
    return { publicId, uploadUrl: `${ORIGIN}/__dev/upload`, fields: { public_id: publicId } };
  },
  async inspect(publicId) {
    const b = blobs.get(publicId);
    return b ? { format: b.format, bytes: b.buf.length } : null;
  },
  async remove(publicId) {
    blobs.delete(publicId);
  },
  signedUrl(publicId) {
    return `${ORIGIN}/__dev/file/${encodeURIComponent(publicId)}`;
  },
});

const app = express();
app.set("trust proxy", true);
app.use(cookieParser());
app.use("/api/portal", portalRoutes);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });
app.options("/__dev/upload", (_req, res) => res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }).sendStatus(204));
app.post("/__dev/upload", upload.single("file"), (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  const format = req.file && sniff(req.file.buffer);
  if (!format) return res.status(400).json({ error: { message: "Invalid image file" } });
  blobs.set(req.body.public_id, { buf: req.file.buffer, format });
  res.json({ public_id: req.body.public_id, format, bytes: req.file.size });
});
app.get("/__dev/file/:id", (req, res) => {
  const b = blobs.get(req.params.id);
  if (!b) return res.sendStatus(404);
  res.type(b.format === "pdf" ? "application/pdf" : `image/${b.format === "jpg" ? "jpeg" : "png"}`).send(b.buf);
});
app.get("/__dev/outbox", (_req, res) => res.json(outbox.map((m) => ({ to: m.to, subject: m.subject, links: [...m.html.matchAll(/href="([^"]+)"/g)].map((x) => x[1]) }))));
app.get("/__dev/totp", (_req, res) => res.json({ code: totpCode(DEV_ADMIN.totpSecret, Math.floor(Date.now() / 30000)) }));

// ----- seed -----
await PortalUser.create({
  email: DEV_ADMIN.email,
  name: "Dev Admin",
  role: "admin",
  passwordHash: await bcrypt.hash(DEV_ADMIN.password, 10),
  totpEnabled: true,
  totpSecretEnc: encrypt(DEV_ADMIN.totpSecret),
});
{
  const user = await PortalUser.create({
    email: DEV_AGENT.email,
    name: "Dev Agent",
    role: "agent",
    locale: "en",
    emailVerifiedAt: new Date(),
    passwordHash: await bcrypt.hash(DEV_AGENT.password, 10),
  });
  const now = new Date();
  const application = await PortalApplication.create({
    userId: user._id, status: "approved", fullName: "Dev Agent", email: DEV_AGENT.email,
    whatsapp: "+86 100 0000 0000", country: "CN", city: "Shanghai", entityType: "individual",
    source: "dev-seed", consentAt: now, consentDataTransferAt: now,
    history: [{ status: "submitted", at: now }, { status: "approved", at: now }],
  });
  const seq = await nextSeq("agentNumber");
  const agent = await PortalAgent.create({
    userId: user._id, applicationId: application._id, agentNumber: `LEM-CN-${String(seq).padStart(4, "0")}`,
    seq, firstName: "Dev", country: "CN", status: "active", approvedAt: now,
  });
  application.agentId = agent._id;
  await application.save();
  console.log(`[dev] seeded agent ${DEV_AGENT.email} (${agent.agentNumber})`);
}
// The live API can answer with an HTML page while it wakes up, so retry a few times.
for (let attempt = 1; attempt <= 5; attempt++) {
  try {
    const r = await fetch("https://api.luminaearthminerals.com/api/products");
    const list = await r.json();
    await Product.insertMany((Array.isArray(list) ? list : list.products || []).map(({ _id, __v, ...p }) => p));
    console.log(`[dev] copied ${await Product.countDocuments()} products (read-only) from the public API`);
    break;
  } catch (e) {
    console.log(`[dev] could not copy products (attempt ${attempt}):`, e.message);
    await new Promise((r) => setTimeout(r, 4000));
  }
}

startPortalJobs(60 * 1000);
app.listen(PORT, () => console.log(`[dev] portal API on ${ORIGIN}/api/portal  (admin: ${DEV_ADMIN.email}, agent: ${DEV_AGENT.email}, TOTP code at ${ORIGIN}/__dev/totp)`));

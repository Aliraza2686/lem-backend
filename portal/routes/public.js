import express from "express";
import bcrypt from "bcryptjs";
import Product from "../../modals/Product.js";
import { PortalUser, PortalApplication, PortalAgent, PortalFile, PortalInvite, PortalToken } from "../models/index.js";
import { PORTAL_MINERALS } from "../config/minerals.js";
import { ah, validate, HttpError, clientIp } from "../lib/http.js";
import { rateLimit } from "../lib/rateLimit.js";
import { applySchema, uploadSignSchema, cleanRef } from "../lib/schemas.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { fileStore } from "../lib/fileStore.js";
import { claimFiles } from "../lib/files.js";
import { createSession } from "../middleware/session.js";
import { emailVerify, emailStatus, emailAdminNewApplication } from "../lib/emails.js";

const router = express.Router();

// ---------- Products (read from the website's product collection) ----------
let productCache = { at: 0, data: null };

router.get(
  "/products",
  ah(async (_req, res) => {
    if (!productCache.data || Date.now() - productCache.at > 10 * 60 * 1000) {
      const ids = PORTAL_MINERALS.map((m) => m.productId).filter(Boolean);
      const products = await Product.find({ id: { $in: ids } }).lean();
      const byId = Object.fromEntries(products.map((p) => [p.id, p]));
      productCache = {
        at: Date.now(),
        data: PORTAL_MINERALS.map((m) => {
          const p = m.productId ? byId[m.productId] : null;
          const images = (p?.variants || [])
            .flatMap((v) => v.images || [])
            .filter((i) => i && !i.is_video && i.src)
            .slice(0, 4)
            .map((i) => i.src);
          return {
            key: m.key,
            websiteUrl: p ? `https://www.luminaearthminerals.com/product-details/${p.id}` : null,
            images,
            packaging: p?.packaging || [],
            applications: p?.applications || [],
            confirmedSpec: m.confirmedSpec || null,
            grades: m.grades || [],
          };
        }),
      };
    }
    res.set("Cache-Control", "public, max-age=300");
    res.json({ minerals: productCache.data });
  })
);

// ---------- Agent verification ----------
router.get(
  "/verify/:number",
  rateLimit({ name: "verify", max: 30, windowSec: 3600 }),
  ah(async (req, res) => {
    const number = String(req.params.number || "").trim().toUpperCase();
    if (!/^LEM-[A-Z]{2}-\d{4,6}$/.test(number)) return res.status(404).json({ found: false });
    const agent = await PortalAgent.findOne({ agentNumber: number }).lean();
    if (!agent) return res.status(404).json({ found: false });
    res.set("Cache-Control", "no-store");
    res.json({ found: true, agentNumber: agent.agentNumber, firstName: agent.firstName, country: agent.country, active: agent.status === "active" });
  })
);

// ---------- Invite links ----------
const findUsableInvite = async (token) => {
  if (!token) return null;
  const invite = await PortalInvite.findOne({ tokenHash: sha256(token) });
  if (!invite || invite.revokedAt) return null;
  if (invite.expiresAt && invite.expiresAt < new Date()) return null;
  if (invite.singleUse && invite.useCount > 0) return null;
  return invite;
};

router.get(
  "/invites/check",
  rateLimit({ name: "invite-check", max: 60, windowSec: 3600 }),
  ah(async (req, res) => {
    const invite = await findUsableInvite(String(req.query.token || "").slice(0, 120));
    res.json({ valid: Boolean(invite) });
  })
);

// ---------- Uploads (signed, direct to private storage) ----------
router.post(
  "/uploads/sign",
  rateLimit({ name: "upload-sign", max: 30, windowSec: 3600 }),
  validate(uploadSignSchema),
  ah(async (req, res) => {
    // Only the application's ID/licence uploads are open to visitors; the rest need a login.
    const role = req.portal?.session?.stage === "full" ? req.portal.user.role : null;
    const kind = req.body.kind;
    if (["order_document", "payout_proof", "lab_report"].includes(kind) && role !== "admin") throw new HttpError(403, "forbidden", "Forbidden");
    if (kind === "chat" && !["agent", "admin"].includes(role)) throw new HttpError(401, "unauthorized", "Please log in");
    const signed = fileStore.signUpload();
    const claimToken = randomToken(24);
    await PortalFile.create({
      publicId: signed.publicId,
      ownerUserId: req.portal?.user?._id || null,
      claimTokenHash: sha256(claimToken),
      kind: req.body.kind,
      originalName: req.body.name,
    });
    res.json({ ...signed, claimToken });
  })
);

// ---------- Application ----------
router.post(
  "/apply",
  rateLimit({ name: "apply", max: 5, windowSec: 3600 }),
  // Honeypot filled: pretend success before validation, store nothing.
  (req, res, next) => (req.body?.hp ? res.status(201).json({ ok: true }) : next()),
  validate(applySchema),
  ah(async (req, res) => {
    const d = req.body;
    // Honeypot filled: pretend success, store nothing.
    if (d.hp) return res.status(201).json({ ok: true });

    if (await PortalUser.exists({ email: d.email })) {
      throw new HttpError(409, "email_in_use", "An account with this email already exists. Please log in.");
    }

    let source = cleanRef(d.ref);
    let invite = null;
    if (d.invite) {
      invite = await findUsableInvite(d.invite);
      if (!invite) throw new HttpError(400, "invite_invalid", "This invite link has expired or was already used.");
      // Claim atomically so a single-use link cannot be used twice in parallel.
      const claimed = await PortalInvite.findOneAndUpdate(
        { _id: invite._id, $or: [{ singleUse: false }, { useCount: 0 }] },
        { $inc: { useCount: 1 } },
        { returnDocument: "after" }
      );
      if (!claimed) throw new HttpError(400, "invite_invalid", "This invite link has expired or was already used.");
      source = invite.source;
    }

    const user = await PortalUser.create({
      email: d.email,
      name: d.fullName,
      passwordHash: await bcrypt.hash(d.password, 12),
      role: "applicant",
      locale: d.locale,
    });

    let idDocumentIds;
    try {
      idDocumentIds = await claimFiles(d.idDocuments, user._id);
    } catch (err) {
      await PortalUser.deleteOne({ _id: user._id });
      if (invite) await PortalInvite.updateOne({ _id: invite._id }, { $inc: { useCount: -1 } });
      throw err;
    }

    const now = new Date();
    const application = await PortalApplication.create({
      userId: user._id,
      status: "submitted",
      fullName: d.fullName,
      email: d.email,
      whatsapp: d.whatsapp,
      phone: d.phone,
      wechatId: d.wechatId,
      profileLinks: d.profileLinks,
      country: d.country,
      city: d.city,
      languages: d.languages,
      entityType: d.entityType,
      companyName: d.entityType === "company" ? d.companyName : "",
      yearsInTrade: d.yearsInTrade,
      mineralsSold: d.mineralsSold,
      buyerTypes: d.buyerTypes,
      lastSale: d.lastSale,
      heardFrom: d.heardFrom,
      source,
      inviteId: invite?._id || null,
      locale: d.locale,
      consentAt: now,
      consentDataTransferAt: now,
      consentIp: clientIp(req),
      idDocumentIds,
      history: [{ status: "submitted", at: now }],
    });

    const token = randomToken(32);
    await PortalToken.create({ tokenHash: sha256(token), userId: user._id, purpose: "verify_email", expiresAt: new Date(Date.now() + 48 * 3600 * 1000) });
    await createSession(res, req, user);

    // Emails are best-effort; a mail outage must not lose the application.
    await Promise.allSettled([emailVerify(user, token), emailStatus(application, "submitted"), emailAdminNewApplication(application)]);

    res.status(201).json({ ok: true, status: application.status });
  })
);

export default router;

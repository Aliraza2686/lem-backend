import express from "express";
import bcrypt from "bcryptjs";
import { PortalUser, PortalToken, PortalApplication, PortalAgent, PortalSession } from "../models/index.js";
import { ah, validate, HttpError, clientIp } from "../lib/http.js";
import { rateLimit } from "../lib/rateLimit.js";
import { loginSchema, totpSchema, tokenSchema, resetSchema, forgotSchema, localeSchemaAll as localeSchema, changePasswordSchema } from "../lib/schemas.js";
import { randomToken, sha256, encrypt, decrypt, generateTotpSecret, verifyTotp, totpUri } from "../lib/crypto.js";
import { createSession, destroySession, destroyAllSessions, requireUser } from "../middleware/session.js";
import { emailReset, emailVerify } from "../lib/emails.js";
import { audit } from "../lib/audit.js";

const router = express.Router();

// A real bcrypt hash of a random string, compared against when the email is unknown so
// response time does not reveal which emails have accounts.
const DUMMY_HASH = bcrypt.hashSync(randomToken(16), 12);

const publicUser = (user, agent, stage = "full") => ({
  id: String(user._id),
  email: user.email,
  name: user.name,
  role: user.role,
  locale: user.locale,
  emailVerified: Boolean(user.emailVerifiedAt),
  stage,
  totpEnabled: user.role === "admin" ? user.totpEnabled : undefined,
  agent: agent ? { agentNumber: agent.agentNumber, firstName: agent.firstName, country: agent.country, status: agent.status } : null,
});

router.get("/me", (req, res) => {
  if (!req.portal) return res.status(401).json({ error: "unauthorized" });
  res.set("Cache-Control", "no-store");
  res.json({ user: publicUser(req.portal.user, req.portal.agent, req.portal.session.stage) });
});

// Same as /me but answers 200 with user: null when logged out, so the public site can
// show "My account" vs "Agent login" without a 401 in the browser console.
router.get("/session", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ user: req.portal ? publicUser(req.portal.user, req.portal.agent, req.portal.session.stage) : null });
});

router.post(
  "/login",
  rateLimit({ name: "login", max: 10, windowSec: 900, keyFn: (req) => [clientIp(req), req.body?.email && `email:${req.body.email}`] }),
  validate(loginSchema),
  ah(async (req, res) => {
    const user = await PortalUser.findOne({ email: req.body.email });
    const ok = await bcrypt.compare(req.body.password, user?.passwordHash || DUMMY_HASH);
    if (!user || !user.passwordHash || !ok) throw new HttpError(401, "invalid_credentials", "Email or password is incorrect.");
    if (user.status !== "active") throw new HttpError(403, "suspended", "This account is not active. Please contact Lumina.");
    if (user.role === "agent") {
      const agent = await PortalAgent.findOne({ userId: user._id });
      if (!agent || agent.status !== "active") throw new HttpError(403, "suspended", "This account is not active. Please contact Lumina.");
    }

    await destroySession(req, res);
    let stage = "full";
    if (user.role === "admin") stage = user.totpEnabled ? "totp" : "enroll";
    await createSession(res, req, user, stage);
    if (stage === "full") {
      user.lastLoginAt = new Date();
      await user.save();
    }
    res.json({ user: publicUser(user, null, stage) });
  })
);

router.post(
  "/logout",
  ah(async (req, res) => {
    await destroySession(req, res);
    res.json({ ok: true });
  })
);

// ---------- Admin two-step login ----------
const totpLimiter = rateLimit({ name: "totp", max: 8, windowSec: 900, keyFn: (req) => [clientIp(req), req.portal?.user?._id] });

const requireStage = (stage) => (req, _res, next) => {
  if (!req.portal || req.portal.session.stage !== stage) return next(new HttpError(401, "unauthorized", "Please log in again"));
  next();
};

router.post(
  "/totp/setup",
  requireStage("enroll"),
  ah(async (req, res) => {
    const user = req.portal.user;
    const secret = generateTotpSecret();
    user.totpPendingSecretEnc = encrypt(secret);
    await user.save();
    res.set("Cache-Control", "no-store");
    res.json({ otpauthUrl: totpUri(secret, user.email), secret });
  })
);

router.post(
  "/totp/enable",
  requireStage("enroll"),
  totpLimiter,
  validate(totpSchema),
  ah(async (req, res) => {
    const user = req.portal.user;
    const secret = decrypt(user.totpPendingSecretEnc);
    const counter = secret && verifyTotp(secret, req.body.code);
    if (!counter) throw new HttpError(400, "invalid_code", "That code is not correct. Check the time on your phone and try again.");
    user.totpSecretEnc = user.totpPendingSecretEnc;
    user.totpPendingSecretEnc = null;
    user.totpEnabled = true;
    user.totpLastCounter = counter;
    user.lastLoginAt = new Date();
    await user.save();
    await destroySession(req, res);
    await createSession(res, req, user, "full");
    await audit(req, "admin.totp_enabled", { targetType: "user", targetId: user._id });
    res.json({ user: publicUser(user, null, "full") });
  })
);

router.post(
  "/totp/verify",
  requireStage("totp"),
  totpLimiter,
  validate(totpSchema),
  ah(async (req, res) => {
    const user = req.portal.user;
    const counter = verifyTotp(decrypt(user.totpSecretEnc), req.body.code);
    if (!counter || counter <= user.totpLastCounter) throw new HttpError(400, "invalid_code", "That code is not correct.");
    user.totpLastCounter = counter;
    user.lastLoginAt = new Date();
    await user.save();
    await destroySession(req, res);
    await createSession(res, req, user, "full");
    res.json({ user: publicUser(user, null, "full") });
  })
);

// ---------- Email verification ----------
router.post(
  "/verify-email",
  rateLimit({ name: "verify-email", max: 20, windowSec: 3600 }),
  validate(tokenSchema),
  ah(async (req, res) => {
    const t = await PortalToken.findOne({ tokenHash: sha256(req.body.token), purpose: "verify_email", usedAt: null, expiresAt: { $gt: new Date() } });
    if (!t) throw new HttpError(400, "token_invalid", "This link has expired or was already used.");
    t.usedAt = new Date();
    await t.save();
    await PortalUser.updateOne({ _id: t.userId, emailVerifiedAt: null }, { $set: { emailVerifiedAt: new Date() } });
    res.json({ ok: true });
  })
);

router.post(
  "/resend-verification",
  requireUser,
  rateLimit({ name: "resend-verify", max: 3, windowSec: 3600, keyFn: (req) => [req.portal.user._id] }),
  ah(async (req, res) => {
    const user = req.portal.user;
    if (!user.emailVerifiedAt) {
      const token = randomToken(32);
      await PortalToken.create({ tokenHash: sha256(token), userId: user._id, purpose: "verify_email", expiresAt: new Date(Date.now() + 48 * 3600 * 1000) });
      await emailVerify(user, token);
    }
    res.json({ ok: true });
  })
);

// ---------- Password reset ----------
router.post(
  "/forgot-password",
  rateLimit({ name: "forgot", max: 5, windowSec: 3600, keyFn: (req) => [clientIp(req), req.body?.email && `email:${req.body.email}`] }),
  validate(forgotSchema),
  ah(async (req, res) => {
    const user = await PortalUser.findOne({ email: req.body.email, status: "active" });
    if (user) {
      const token = randomToken(32);
      await PortalToken.create({ tokenHash: sha256(token), userId: user._id, purpose: "reset_password", expiresAt: new Date(Date.now() + 3600 * 1000) });
      await emailReset(user, token);
    }
    // Same answer either way, so the form cannot be used to discover accounts.
    res.json({ ok: true });
  })
);

router.post(
  "/reset-password",
  rateLimit({ name: "reset", max: 10, windowSec: 3600 }),
  validate(resetSchema),
  ah(async (req, res) => {
    const t = await PortalToken.findOne({ tokenHash: sha256(req.body.token), purpose: "reset_password", usedAt: null, expiresAt: { $gt: new Date() } });
    if (!t) throw new HttpError(400, "token_invalid", "This link has expired or was already used.");
    const user = await PortalUser.findById(t.userId);
    if (!user || user.status !== "active") throw new HttpError(400, "token_invalid", "This link has expired or was already used.");
    t.usedAt = new Date();
    await t.save();
    user.passwordHash = await bcrypt.hash(req.body.password, 12);
    // Clicking the emailed link proves the address.
    if (!user.emailVerifiedAt) user.emailVerifiedAt = new Date();
    await user.save();
    await destroyAllSessions(user._id);
    res.json({ ok: true, role: user.role });
  })
);

router.patch(
  "/locale",
  requireUser,
  validate(localeSchema),
  ah(async (req, res) => {
    req.portal.user.locale = req.body.locale;
    await req.portal.user.save();
    await PortalApplication.updateOne({ userId: req.portal.user._id }, { $set: { locale: req.body.locale } });
    res.json({ ok: true });
  })
);

// Change password while logged in. Ends every other session of this user.
router.post(
  "/change-password",
  requireUser,
  rateLimit({ name: "change-password", max: 10, windowSec: 3600, keyFn: (req) => [req.portal.user._id] }),
  validate(changePasswordSchema),
  ah(async (req, res) => {
    const user = await PortalUser.findById(req.portal.user._id);
    if (!(await bcrypt.compare(req.body.currentPassword, user.passwordHash || DUMMY_HASH))) {
      throw new HttpError(400, "validation_error", "Your current password is not correct", { fields: { currentPassword: "Incorrect password" } });
    }
    user.passwordHash = await bcrypt.hash(req.body.newPassword, 12);
    await user.save();
    await PortalSession.deleteMany({ userId: user._id, _id: { $ne: req.portal.session._id } });
    await audit(req, "auth.password_changed", { targetType: "user", targetId: user._id });
    res.json({ ok: true });
  })
);

export default router;

import { PortalSession, PortalUser, PortalAgent } from "../models/index.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { HttpError, clientIp } from "../lib/http.js";

export const COOKIE = "lem_portal";
const AGENT_TTL_MS = 30 * 24 * 3600 * 1000;
const ADMIN_TTL_MS = 12 * 3600 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;

const cookieOpts = (maxAge) => ({
  httpOnly: true,
  secure: process.env.PORTAL_INSECURE_COOKIES !== "1",
  sameSite: "lax",
  path: "/",
  maxAge,
});

export const createSession = async (res, req, user, stage = "full") => {
  const token = randomToken(32);
  const ttl = stage !== "full" ? PENDING_TTL_MS : user.role === "admin" ? ADMIN_TTL_MS : AGENT_TTL_MS;
  await PortalSession.create({
    tokenHash: sha256(token),
    userId: user._id,
    stage,
    expiresAt: new Date(Date.now() + ttl),
    ip: clientIp(req),
    userAgent: String(req.get("user-agent") || "").slice(0, 300),
  });
  res.cookie(COOKIE, token, cookieOpts(ttl));
  return token;
};

export const destroySession = async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (token) await PortalSession.deleteOne({ tokenHash: sha256(token) });
  res.clearCookie(COOKIE, { ...cookieOpts(0), maxAge: undefined });
};

export const destroyAllSessions = (userId) => PortalSession.deleteMany({ userId });

// Loads req.portal = { session, user, agent } when a valid cookie is present.
export const loadSession = async (req, _res, next) => {
  try {
    req.portal = null;
    const token = req.cookies?.[COOKIE];
    if (!token) return next();
    const session = await PortalSession.findOne({ tokenHash: sha256(token), expiresAt: { $gt: new Date() } });
    if (!session) return next();
    const user = await PortalUser.findById(session.userId);
    if (!user || user.status !== "active") {
      await PortalSession.deleteOne({ _id: session._id });
      return next();
    }
    let agent = null;
    if (user.role === "agent") {
      agent = await PortalAgent.findOne({ userId: user._id });
      if (!agent || agent.status !== "active") {
        await PortalSession.deleteMany({ userId: user._id });
        return next();
      }
    }
    req.portal = { session, user, agent };
    next();
  } catch (err) {
    next(err);
  }
};

export const requireUser = (req, _res, next) => {
  if (!req.portal || req.portal.session.stage !== "full") return next(new HttpError(401, "unauthorized", "Please log in"));
  next();
};

export const requireAdmin = (req, _res, next) => {
  if (!req.portal || req.portal.session.stage !== "full") return next(new HttpError(401, "unauthorized", "Please log in"));
  if (req.portal.user.role !== "admin" || !req.portal.user.totpEnabled) return next(new HttpError(403, "forbidden", "Forbidden"));
  next();
};

// CSRF defence: state-changing requests must carry a custom header (which a cross-site form
// cannot send) and, when the browser supplies one, an Origin we trust.
export const csrfGuard = (req, _res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.get("x-portal-request") !== "1") return next(new HttpError(403, "csrf", "Missing request header"));
  const origin = req.get("origin");
  if (origin) {
    const allowed = (process.env.PORTAL_ORIGINS || "https://agent.luminaearthminerals.com,http://localhost:3000")
      .split(",")
      .map((s) => s.trim());
    if (!allowed.includes(origin)) return next(new HttpError(403, "csrf", "Origin not allowed"));
  }
  next();
};

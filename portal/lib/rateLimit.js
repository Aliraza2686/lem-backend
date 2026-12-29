import { PortalRate } from "../models/index.js";
import { HttpError, clientIp } from "./http.js";

// Fixed-window counter stored in MongoDB, so limits survive restarts and work with more than one instance.
export const hit = async (key, windowSec) => {
  const windowStart = Math.floor(Date.now() / 1000 / windowSec) * windowSec;
  const doc = await PortalRate.findOneAndUpdate(
    { key: `${key}:${windowStart}` },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((windowStart + windowSec) * 1000) } },
    { returnDocument: "after", upsert: true }
  );
  return doc.count;
};

// keyFn returns one or more keys; the request is blocked if any of them is over the limit.
export const rateLimit = ({ name, max, windowSec, keyFn = (req) => [clientIp(req)] }) =>
  async (req, res, next) => {
    if (process.env.PORTAL_DISABLE_RATE_LIMIT === "1") return next();
    try {
      const keys = keyFn(req).filter(Boolean);
      for (const k of keys) {
        const count = await hit(`${name}:${String(k).toLowerCase()}`, windowSec);
        if (count > max) {
          res.set("Retry-After", String(windowSec));
          return next(new HttpError(429, "rate_limited", "Too many requests. Please try again later."));
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  };

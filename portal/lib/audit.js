import { PortalAudit } from "../models/index.js";
import { clientIp } from "./http.js";

export const audit = (req, action, { targetType, targetId, meta } = {}) =>
  PortalAudit.create({
    actorId: req.portal?.user?._id || null,
    actorEmail: req.portal?.user?.email || null,
    action,
    targetType,
    targetId: targetId ? String(targetId) : undefined,
    meta,
    ip: clientIp(req),
  }).catch((err) => console.error("[portal audit] write failed:", err.message));

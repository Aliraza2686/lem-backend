// Routes for the logged-in applicant/agent. Every query is scoped to req.portal.user._id
// on the server; nothing here accepts a user or agent id from the client.
import express from "express";
import { PortalApplication, PortalFile } from "../models/index.js";
import { ah, validate, HttpError, notFound } from "../lib/http.js";
import { rateLimit } from "../lib/rateLimit.js";
import { replySchema } from "../lib/schemas.js";
import { claimFiles, fileMeta } from "../lib/files.js";
import { requireUser } from "../middleware/session.js";
import { audit } from "../lib/audit.js";

const router = express.Router();
router.use(requireUser);

router.get(
  "/application",
  ah(async (req, res) => {
    const app = await PortalApplication.findOne({ userId: req.portal.user._id }).lean();
    if (!app) throw notFound();
    const files = await PortalFile.find({ ownerUserId: req.portal.user._id, status: "attached" }).sort({ createdAt: 1 }).lean();
    res.set("Cache-Control", "no-store");
    res.json({
      application: {
        status: app.status,
        submittedAt: app.createdAt,
        history: app.history.map((h) => ({ status: h.status, at: h.at })),
        infoRequestMessage: app.status === "info_requested" ? app.infoRequestMessage : null,
        rejectionReason: app.status === "rejected" ? app.rejectionReason || null : null,
        replies: app.replies.map((r) => ({ message: r.message, at: r.at, fileCount: r.fileIds.length })),
        fullName: app.fullName,
        country: app.country,
        entityType: app.entityType,
        companyName: app.companyName,
      },
      files: files.map(fileMeta),
    });
  })
);

router.post(
  "/application/reply",
  rateLimit({ name: "reply", max: 10, windowSec: 3600, keyFn: (req) => [req.portal.user._id] }),
  validate(replySchema),
  ah(async (req, res) => {
    const app = await PortalApplication.findOne({ userId: req.portal.user._id });
    if (!app) throw notFound();
    if (app.status !== "info_requested") throw new HttpError(409, "not_requested", "No information has been requested.");
    const fileIds = await claimFiles(req.body.files, req.portal.user._id);
    app.replies.push({ message: req.body.message, fileIds, at: new Date() });
    app.idDocumentIds.push(...fileIds);
    app.status = "under_review";
    app.history.push({ status: "under_review", at: new Date(), byUserId: req.portal.user._id, note: "Applicant replied" });
    await app.save();
    await audit(req, "application.reply", { targetType: "application", targetId: app._id });
    res.json({ ok: true, status: app.status });
  })
);

export default router;

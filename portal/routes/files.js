import express from "express";
import mongoose from "mongoose";
import { PortalFile } from "../models/index.js";
import { ah, notFound } from "../lib/http.js";
import { fileStore } from "../lib/fileStore.js";
import { requireUser } from "../middleware/session.js";
import { audit } from "../lib/audit.js";

const router = express.Router();

// Redirects to a 5-minute signed link. Owners and users a file is shared with can open it; admins can open
// any file and every view is written to the audit log. Everyone else gets 404.
router.get(
  "/:id",
  requireUser,
  ah(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound();
    const { user } = req.portal;
    const isAdmin = user.role === "admin" && user.totpEnabled;
    const filter = { _id: req.params.id, status: "attached" };
    // Owner, or a user the file was shared with (order documents, chat files, payout proofs).
    if (!isAdmin) filter.$or = [{ ownerUserId: user._id }, { sharedWithUserIds: user._id }];
    const file = await PortalFile.findOne(filter).lean();
    if (!file) throw notFound();
    if (isAdmin) await audit(req, "file.view", { targetType: "file", targetId: file._id, meta: { kind: file.kind, owner: String(file.ownerUserId) } });
    res.set("Cache-Control", "no-store");
    res.redirect(302, fileStore.signedUrl(file.publicId, file.format));
  })
);

export default router;

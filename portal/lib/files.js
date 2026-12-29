import { PortalFile } from "../models/index.js";
import { fileStore, ALLOWED_FORMATS, MAX_BYTES } from "./fileStore.js";
import { sha256 } from "./crypto.js";
import { HttpError } from "./http.js";

const CLAIM_WINDOW_MS = 3 * 3600 * 1000;

// Attaches uploaded files to a user after checking the claim token and the real
// format/size reported by Cloudinary. Anything that fails is deleted from storage.
export const claimFiles = async (claims, userId) => {
  const ids = [];
  for (const claim of claims) {
    const file = await PortalFile.findOne({ publicId: claim.publicId, status: "reserved" });
    const tokenOk = file && file.claimTokenHash === sha256(claim.claimToken);
    const ownerOk = file && (!file.ownerUserId || String(file.ownerUserId) === String(userId));
    const fresh = file && Date.now() - file.createdAt.getTime() < CLAIM_WINDOW_MS;
    if (!tokenOk || !ownerOk || !fresh) throw new HttpError(400, "file_invalid", "An uploaded file could not be found. Please upload it again.");

    const info = await fileStore.inspect(file.publicId);
    if (!info) throw new HttpError(400, "file_missing", "An uploaded file could not be found. Please upload it again.");
    if (!ALLOWED_FORMATS.includes(info.format) || info.bytes > MAX_BYTES) {
      await fileStore.remove(file.publicId);
      await PortalFile.deleteOne({ _id: file._id });
      throw new HttpError(400, "file_rejected", "Files must be PDF, JPG or PNG and no larger than 10 MB.");
    }
    file.ownerUserId = userId;
    file.status = "attached";
    file.claimTokenHash = null;
    file.format = info.format;
    file.bytes = info.bytes;
    await file.save();
    ids.push(file._id);
  }
  return ids;
};

export const fileMeta = (f) => ({ id: String(f._id), kind: f.kind, name: f.originalName || "document", format: f.format, bytes: f.bytes, uploadedAt: f.createdAt });

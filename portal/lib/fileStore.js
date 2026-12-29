// Private document storage on the existing Cloudinary account.
// Files are uploaded straight from the browser to Cloudinary with a signature this server
// issues, stored with type "authenticated" (not publicly reachable), and served only through
// short-lived signed download links after a permission check.
import cloudinary from "../../config/cloudinary.js";
import { randomToken } from "./crypto.js";

export const ALLOWED_FORMATS = ["pdf", "jpg", "png"];
export const MAX_BYTES = 10 * 1024 * 1024;
const FOLDER = () => process.env.PORTAL_CLOUDINARY_FOLDER || "lem-portal/private";

const real = {
  // Returns the fields the browser must post to Cloudinary together with the file.
  signUpload() {
    const publicId = `${FOLDER()}/${randomToken(18)}`;
    const params = {
      public_id: publicId,
      timestamp: Math.floor(Date.now() / 1000),
      type: "authenticated",
      allowed_formats: "pdf,jpg,jpeg,png",
      overwrite: "false",
    };
    const signature = cloudinary.utils.api_sign_request(params, process.env.CLOUDINARY_API_SECRET);
    return {
      publicId,
      uploadUrl: `https://api.cloudinary.com/v1_1/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload`,
      fields: { ...params, signature, api_key: process.env.CLOUDINARY_API_KEY },
    };
  },

  // Looks the upload up on Cloudinary (the source of truth for real format and size).
  async inspect(publicId) {
    try {
      const r = await cloudinary.api.resource(publicId, { type: "authenticated", resource_type: "image" });
      return { format: r.format === "jpeg" ? "jpg" : r.format, bytes: r.bytes };
    } catch {
      return null;
    }
  },

  async remove(publicId) {
    try {
      await cloudinary.uploader.destroy(publicId, { type: "authenticated", resource_type: "image", invalidate: true });
    } catch (err) {
      console.error("[portal files] delete failed:", err.message);
    }
  },

  // Signed link valid for `ttlSec` seconds.
  signedUrl(publicId, format, ttlSec = 300) {
    return cloudinary.utils.private_download_url(publicId, format, {
      resource_type: "image",
      type: "authenticated",
      expires_at: Math.floor(Date.now() / 1000) + ttlSec,
    });
  },
};

// Tests swap this for an in-memory implementation.
export let fileStore = real;
export const setFileStore = (impl) => {
  fileStore = impl || real;
};

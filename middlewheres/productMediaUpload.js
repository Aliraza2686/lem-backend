import multer from "multer";

// Product variants accept videos as well as images, so they can't reuse the
// image-only `upload` middleware (shared with articles). Same memory storage —
// files go straight to Cloudinary.
export const MAX_IMAGE_SIZE = 8 * 1024 * 1024;
// Cloudinary's non-chunked upload limit is 100MB, which is what upload_stream uses.
export const MAX_VIDEO_SIZE = 100 * 1024 * 1024;

export const isVideoFile = (file) => file.mimetype.startsWith("video/");

const fileFilter = (req, file, cb) => {
  if (file.mimetype.startsWith("image/") || isVideoFile(file)) return cb(null, true);
  cb(new Error("Only image or video files are allowed"));
};

const productMediaUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  // multer has a single size limit, so it's set to the video cap; the stricter
  // image cap is enforced below once the files are buffered.
  limits: { fileSize: MAX_VIDEO_SIZE, files: 10 },
});

// Wraps multer so a rejected/oversized file returns the usual JSON error shape
// instead of falling through to Express's default HTML error page.
export const productMediaFiles = (req, res, next) => {
  productMediaUpload.array("images", 10)(req, res, (err) => {
    if (err) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? "Videos must be 100MB or smaller"
          : err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE"
            ? "Upload at most 10 files per request"
            : err.message || "File upload failed";
      return res.status(400).json({ success: false, message });
    }

    const oversizedImage = (req.files || []).find((f) => !isVideoFile(f) && f.size > MAX_IMAGE_SIZE);
    if (oversizedImage) {
      return res.status(400).json({ success: false, message: `"${oversizedImage.originalname}" is over 8MB — images must be 8MB or smaller` });
    }

    next();
  });
};

export default productMediaUpload;

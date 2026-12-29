// Small helpers shared by the portal routes.

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = () => new HttpError(404, "not_found", "Not found");

// Express 4 does not catch rejected promises; wrap every async handler.
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Validates req.body / req.query with a Zod schema and replaces it with the parsed value.
export const validate = (schema, source = "body") => (req, _res, next) => {
  const result = schema.safeParse(req[source] ?? {});
  if (!result.success) {
    const fields = {};
    for (const issue of result.error.issues) {
      const key = issue.path.join(".") || "_";
      if (!fields[key]) fields[key] = issue.message;
    }
    return next(new HttpError(400, "validation_error", "Invalid input", { fields }));
  }
  if (source === "query") req.validQuery = result.data;
  else req[source] = result.data;
  next();
};

export const clientIp = (req) => req.ip || req.socket?.remoteAddress || "unknown";

export const errorHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.code, message: err.message, ...(err.details || {}) });
  }
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "bad_json", message: "Invalid JSON body" });
  }
  if (err?.name === "CastError") {
    return res.status(404).json({ error: "not_found", message: "Not found" });
  }
  console.error("[portal] unhandled error:", err?.message);
  res.status(500).json({ error: "server_error", message: "Something went wrong" });
};

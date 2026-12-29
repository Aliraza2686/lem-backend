// Lumina Agent Portal API, mounted at /api/portal by server.js.
import express from "express";
import publicRoutes from "./routes/public.js";
import authRoutes from "./routes/auth.js";
import meRoutes from "./routes/me.js";
import fileRoutes from "./routes/files.js";
import adminRoutes from "./routes/admin.js";
import agentRoutes from "./routes/agent.js";
import { loadSession, csrfGuard } from "./middleware/session.js";
import { errorHandler } from "./lib/http.js";

const router = express.Router();

router.use(express.json({ limit: "100kb" }));
router.use((_req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
router.use(csrfGuard);
router.use(loadSession);

router.get("/health", (_req, res) => res.json({ ok: true }));
router.use("/", publicRoutes);
router.use("/auth", authRoutes);
router.use("/me", meRoutes);
router.use("/files", fileRoutes);
router.use("/agent", agentRoutes);
router.use("/admin", adminRoutes);

router.use((_req, res) => res.status(404).json({ error: "not_found" }));
router.use(errorHandler);

export default router;

export { startPortalJobs } from "./lib/jobs.js";

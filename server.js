import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import cookieParser from "cookie-parser";
import contactRoutes from "./routes/contactRoutes.js";
import visitorRoutes from './routes/visitorRoutes.js';
import userRoutes from './routes/userRoutes.js';
import productRoutes from './routes/productRoutes.js';
import articleRoutes from './routes/articleRoutes.js';
import certificationRoutes from './routes/certificationRoutes.js';
import galleryRoutes from './routes/galleryRoutes.js';
import testimonialRoutes from './routes/testimonialRoutes.js';
import portalRoutes, { startPortalJobs } from './portal/index.js';

import sgMail from "@sendgrid/mail";
import connectDB from "./config/db.js";

dotenv.config();

const app = express();
// Render sits behind a proxy; needed so req.ip is the visitor's address (used by portal rate limits).
app.set("trust proxy", true);
const PORT = process.env.PORT || 4000;

// Middlewares

const allowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "https://admin.luminaearthminerals.com",
  "https://www.luminaearthminerals.com",
  // Agent portal (requests normally arrive through the portal's same-origin proxy)
  "https://agent.luminaearthminerals.com",
  "http://localhost:3000",
];
app.use(cors({
  origin: function (origin, callback) {
    // allow requests with no origin (like mobile apps, Postman)
    if (!origin) return callback(null, true);

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error("Not allowed by CORS"));
  },
  credentials: true,
}))
app.use(express.json());
app.use(cookieParser());
sgMail.setApiKey(process.env.SENDGRID_API_KEY);

// Routes
app.use('/api/portal', portalRoutes);
app.use("/api", contactRoutes);
app.use('/api/visitors', visitorRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/articles', articleRoutes);
app.use('/api/certifications', certificationRoutes);
app.use('/api/gallery', galleryRoutes);
app.use('/api/testimonials', testimonialRoutes);

app.get("/test", (req, res) => {
  res.json({ test: "running" });
});

// ✅ Start server only after DB connects
const startServer = async () => {
  await connectDB()
  startPortalJobs(); // agent portal: buyer expiry + unread-chat emails every 10 minutes
  app.listen(PORT, () => {
    console.log(`✅ Server running on http://localhost:${PORT}`);
  });
};

startServer();
import express from "express";
import {
  getTestimonials,
  createTestimonial,
  updateTestimonial,
  deleteTestimonial,
  reorderTestimonials,
} from "../controllers/testimonialController.js";
import auth from "../middlewheres/auth.js";
import optionalAuth from "../middlewheres/optionalAuth.js";
import requireRole from "../middlewheres/requireRole.js";
import {
  createTestimonialValidators,
  updateTestimonialValidators,
  reorderTestimonialValidators,
  handleValidationErrors,
} from "../middlewheres/testimonialValidators.js";

const router = express.Router();

router.get("/", optionalAuth, getTestimonials);

router.post(
  "/",
  auth,
  requireRole("admin", "editor"),
  createTestimonialValidators,
  handleValidationErrors,
  createTestimonial
);

// Declared before /:id so "reorder" is never treated as an id.
router.patch(
  "/reorder",
  auth,
  requireRole("admin", "editor"),
  reorderTestimonialValidators,
  handleValidationErrors,
  reorderTestimonials
);

router.put(
  "/:id",
  auth,
  requireRole("admin", "editor"),
  updateTestimonialValidators,
  handleValidationErrors,
  updateTestimonial
);

router.delete("/:id", auth, requireRole("admin"), deleteTestimonial);

export default router;

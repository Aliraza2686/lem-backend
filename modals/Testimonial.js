import mongoose from "mongoose";

// Buyer testimonials, managed from the admin panel. Only published entries are
// returned to the public site (see controllers/testimonialController.js).
const testimonialSchema = new mongoose.Schema(
  {
    quote: { type: String, required: true, trim: true, maxlength: 600 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    role: { type: String, trim: true, maxlength: 120 },
    company: { type: String, trim: true, maxlength: 160 },
    country: { type: String, trim: true, maxlength: 80 },
    mineral: { type: String, trim: true, maxlength: 120 },
    // One short line on the concrete value delivered, shown prominently on the site.
    highlight: { type: String, trim: true, maxlength: 120 },
    isPublished: { type: Boolean, default: false },
    displayOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

testimonialSchema.index({ isPublished: 1, displayOrder: 1 });

export default mongoose.model("Testimonial", testimonialSchema);

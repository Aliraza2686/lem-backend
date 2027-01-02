import Testimonial from "../modals/Testimonial.js";

const FIELDS = ["quote", "name", "role", "company", "country", "mineral", "highlight", "isPublished"];
const isStaff = (req) => req.user && ["admin", "editor"].includes(req.user.role);
const pick = (body) => Object.fromEntries(FIELDS.filter((f) => body[f] !== undefined).map((f) => [f, body[f]]));
const ORDER = { displayOrder: 1, createdAt: 1 };

// Buyer identity is kept private on the public site: name and company never leave the API
// for anonymous requests (the website shows a deliberately blurred placeholder instead).
const PRIVATE_FIELDS = "-name -company";

// GET /api/testimonials — public: published only, without name/company.
// Staff with ?all=true: everything (drafts too), full records.
export const getTestimonials = async (req, res) => {
  try {
    const all = req.query.all === "true" && isStaff(req);
    const query = Testimonial.find(all ? {} : { isPublished: true }).sort(ORDER);
    const items = await (all ? query : query.select(PRIVATE_FIELDS));
    res.json({ success: true, total: items.length, items });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// POST /api/testimonials
export const createTestimonial = async (req, res) => {
  try {
    const last = await Testimonial.findOne().sort({ displayOrder: -1 }).select("displayOrder");
    const item = await Testimonial.create({
      ...pick(req.body),
      displayOrder: last ? last.displayOrder + 1 : 0,
    });
    res.status(201).json({ success: true, item });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// PUT /api/testimonials/:id
export const updateTestimonial = async (req, res) => {
  try {
    const item = await Testimonial.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: "Testimonial not found" });
    item.set(pick(req.body));
    await item.save();
    res.json({ success: true, item });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// DELETE /api/testimonials/:id
export const deleteTestimonial = async (req, res) => {
  try {
    const item = await Testimonial.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: "Testimonial not found" });
    await item.deleteOne();
    // Keep positions contiguous (0..n-1).
    await Testimonial.updateMany({ displayOrder: { $gt: item.displayOrder } }, { $inc: { displayOrder: -1 } });
    res.json({ success: true, message: "Testimonial deleted successfully" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// PATCH /api/testimonials/reorder  body: { items: [{ id, displayOrder }] }
export const reorderTestimonials = async (req, res) => {
  try {
    const { items } = req.body;
    const result = await Testimonial.bulkWrite(
      items.map(({ id, displayOrder }) => ({
        updateOne: { filter: { _id: id }, update: { $set: { displayOrder } } },
      }))
    );
    if (result.matchedCount !== items.length) {
      return res.status(404).json({
        success: false,
        message: `${items.length - result.matchedCount} of ${items.length} testimonials were not found`,
      });
    }
    const updated = await Testimonial.find().sort(ORDER);
    res.json({ success: true, total: updated.length, items: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

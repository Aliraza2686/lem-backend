import { body } from "express-validator";

export { handleValidationErrors } from "./certificationValidators.js";

const LIMITS = { role: 120, company: 160, country: 80, mineral: 120, highlight: 120 };

const optionalText = Object.entries(LIMITS).map(([field, max]) =>
  body(field)
    .optional({ values: "null" })
    .isString()
    .withMessage(`${field} must be text`)
    .trim()
    .isLength({ max })
    .withMessage(`${field} must be at most ${max} characters`)
);

const isPublished = body("isPublished")
  .optional()
  .isBoolean()
  .withMessage("isPublished must be true or false")
  .toBoolean();

export const createTestimonialValidators = [
  body("quote").isString().trim().notEmpty().withMessage("quote is required").isLength({ max: 600 }).withMessage("quote must be at most 600 characters"),
  body("name").isString().trim().notEmpty().withMessage("name is required").isLength({ max: 120 }).withMessage("name must be at most 120 characters"),
  ...optionalText,
  isPublished,
];

export const updateTestimonialValidators = [
  body("quote").optional().isString().trim().notEmpty().withMessage("quote cannot be empty").isLength({ max: 600 }).withMessage("quote must be at most 600 characters"),
  body("name").optional().isString().trim().notEmpty().withMessage("name cannot be empty").isLength({ max: 120 }).withMessage("name must be at most 120 characters"),
  ...optionalText,
  isPublished,
];

export const reorderTestimonialValidators = [
  body("items").isArray({ min: 1 }).withMessage("items must be a non-empty array"),
  body("items.*.id").isMongoId().withMessage("each item needs a valid id"),
  body("items.*.displayOrder").isInt({ min: 0 }).withMessage("displayOrder must be a non-negative integer").toInt(),
];

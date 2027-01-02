import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import jwt from "jsonwebtoken";
// In-memory MongoDB (never the real database).
import { startDb, stopDb, clearDb } from "../portal/tests/helpers.js";
import testimonialRoutes from "../routes/testimonialRoutes.js";
import Testimonial from "../modals/Testimonial.js";

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/testimonials", testimonialRoutes);

const cookie = (role) => `token=${jwt.sign({ id: "u1", role }, process.env.JWT_SECRET)}`;
const admin = cookie("admin");
const editor = cookie("editor");

beforeAll(startDb, 120_000);
afterAll(stopDb);
beforeEach(clearDb);

const create = (body, as = admin) => request(app).post("/api/testimonials").set("Cookie", as).send(body);

describe("testimonials API", () => {
  it("public GET returns only published testimonials, in order", async () => {
    await create({ quote: "Draft quote here", name: "Draft" });
    await create({ quote: "Published one", name: "A", isPublished: true });
    await create({ quote: "Published two", name: "B", isPublished: true });

    const res = await request(app).get("/api/testimonials");
    expect(res.status).toBe(200);
    expect(res.body.items.map((t) => t.quote)).toEqual(["Published one", "Published two"]);
  });

  it("public GET never exposes buyer name or company", async () => {
    await create({
      quote: "Private buyer quote",
      name: "Jane Buyer",
      company: "Acme Imports",
      role: "Buyer",
      country: "Germany",
      mineral: "Silica Sand",
      isPublished: true,
    });
    const res = await request(app).get("/api/testimonials");
    const [item] = res.body.items;
    expect(item).toMatchObject({ role: "Buyer", country: "Germany", mineral: "Silica Sand" });
    expect(item.name).toBeUndefined();
    expect(item.company).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toMatch(/Jane Buyer|Acme Imports/);

    const staff = await request(app).get("/api/testimonials?all=true").set("Cookie", editor);
    expect(staff.body.items[0]).toMatchObject({ name: "Jane Buyer", company: "Acme Imports" });
  });

  it("returns an empty list when nothing is published", async () => {
    await create({ quote: "Only a draft", name: "Draft" });
    const res = await request(app).get("/api/testimonials");
    expect(res.body).toMatchObject({ success: true, total: 0, items: [] });
  });

  it("?all=true shows drafts to staff only", async () => {
    await create({ quote: "Draft quote here", name: "Draft" });
    const anon = await request(app).get("/api/testimonials?all=true");
    expect(anon.body.total).toBe(0);
    const staff = await request(app).get("/api/testimonials?all=true").set("Cookie", editor);
    expect(staff.body.total).toBe(1);
    expect(staff.body.items[0].isPublished).toBe(false);
  });

  it("defaults new testimonials to draft and appends them to the order", async () => {
    const a = await create({ quote: "First quote", name: "A" });
    const b = await create({ quote: "Second quote", name: "B" });
    expect(a.status).toBe(201);
    expect(a.body.item).toMatchObject({ isPublished: false, displayOrder: 0 });
    expect(b.body.item.displayOrder).toBe(1);
  });

  it("validates required fields and lengths", async () => {
    expect((await create({ name: "No quote" })).status).toBe(400);
    expect((await create({ quote: "No name" })).status).toBe(400);
    expect((await create({ quote: "x".repeat(601), name: "Long" })).status).toBe(400);
    expect((await create({ quote: "ok quote", name: "ok", highlight: "x".repeat(121) })).status).toBe(400);
  });

  it("requires auth to write and admin to delete", async () => {
    expect((await request(app).post("/api/testimonials").send({ quote: "q quote", name: "n" })).status).toBe(401);
    const { body } = await create({ quote: "Keep me", name: "K" }, editor);
    const del = await request(app).delete(`/api/testimonials/${body.item._id}`).set("Cookie", editor);
    expect(del.status).toBe(403);
    expect(await Testimonial.countDocuments()).toBe(1);
  });

  it("publishes via PUT and ignores unknown fields", async () => {
    const { body } = await create({ quote: "Quote here", name: "N" });
    const res = await request(app)
      .put(`/api/testimonials/${body.item._id}`)
      .set("Cookie", editor)
      .send({ isPublished: true, displayOrder: 99, hacked: "x" });
    expect(res.status).toBe(200);
    expect(res.body.item.isPublished).toBe(true);
    expect(res.body.item.displayOrder).toBe(0);
    expect(res.body.item.hacked).toBeUndefined();
  });

  it("accepts empty strings to clear optional fields", async () => {
    const { body } = await create({ quote: "Quote here", name: "N", company: "Acme", highlight: "Fast" });
    const res = await request(app)
      .put(`/api/testimonials/${body.item._id}`)
      .set("Cookie", editor)
      .send({ company: "", highlight: "" });
    expect(res.status).toBe(200);
    expect(res.body.item.company).toBe("");
    expect(res.body.item.highlight).toBe("");
  });

  it("reorders and closes gaps on delete", async () => {
    const ids = [];
    for (const n of ["A", "B", "C"]) ids.push((await create({ quote: `Quote ${n}`, name: n, isPublished: true })).body.item._id);
    const re = await request(app)
      .patch("/api/testimonials/reorder")
      .set("Cookie", admin)
      .send({ items: [{ id: ids[2], displayOrder: 0 }, { id: ids[0], displayOrder: 2 }] });
    expect(re.body.items.map((t) => t.name)).toEqual(["C", "B", "A"]);

    await request(app).delete(`/api/testimonials/${ids[1]}`).set("Cookie", admin);
    const after = await request(app).get("/api/testimonials?all=true").set("Cookie", admin);
    expect(after.body.items.map((t) => [t.name, t.displayOrder])).toEqual([["C", 0], ["A", 1]]);
  });
});

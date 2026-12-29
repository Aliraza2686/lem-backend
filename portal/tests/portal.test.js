import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { startDb, stopDb, clearDb, makeApp, client, apply, adminClient, uploadFake, validApplication, fakeStore } from "./helpers.js";
import { outbox } from "../lib/mailer.js";
import { PortalApplication, PortalUser, PortalAudit, PortalFile } from "../models/index.js";
import { totpCode, verifyTotp, encrypt, decrypt, base32Encode } from "../lib/crypto.js";
import bcrypt from "bcryptjs";

const app = makeApp();

beforeAll(startDb, 120_000);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  outbox.length = 0;
});

const tokenFromOutbox = (to, path) => {
  const mail = [...outbox].reverse().find((m) => m.to === to && m.html.includes(path));
  return mail && mail.html.match(new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`))[1];
};

const approve = async (admin, email) => {
  const app_ = await PortalApplication.findOne({ email });
  return admin.post(`/api/portal/admin/applications/${app_._id}/status`).send({ status: "approved" });
};

describe("crypto", () => {
  it("matches the RFC 6238 test vector", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(totpCode(secret, Math.floor(59 / 30))).toBe("287082");
    expect(verifyTotp(secret, "287082", 59_000)).toBeTruthy();
    expect(verifyTotp(secret, "000000", 59_000)).toBeNull();
  });
  it("round-trips encrypted fields", () => {
    const c = encrypt("secret value");
    expect(c).not.toContain("secret");
    expect(decrypt(c)).toBe("secret value");
  });
});

describe("application", () => {
  it("accepts a valid application, logs the applicant in and records the source", async () => {
    const { c, res, body } = await apply(app);
    expect(res.status).toBe(201);
    const me = await c.get("/api/portal/auth/me");
    expect(me.body.user).toMatchObject({ role: "applicant", stage: "full", emailVerified: false, locale: "zh" });
    const mine = await c.get("/api/portal/me/application");
    expect(mine.body.application.status).toBe("submitted");
    expect(mine.body.files).toHaveLength(1);
    const stored = await PortalApplication.findOne({ email: body.email });
    expect(stored.source).toBe("linkedin");
    expect(stored.profileLinks[0].url).toContain("linkedin.com");
    // verification email, confirmation email, admin notification (admin needs TO_EMAIL)
    expect(outbox.filter((m) => m.to === body.email)).toHaveLength(2);
    const pw = await PortalUser.findOne({ email: body.email });
    expect(pw.passwordHash).not.toContain("battery");
  });

  it("verifies the email address from the emailed link", async () => {
    const { c, body } = await apply(app);
    const token = tokenFromOutbox(body.email, "/verify-email");
    expect((await c.post("/api/portal/auth/verify-email").send({ token })).status).toBe(200);
    expect((await c.get("/api/portal/auth/me")).body.user.emailVerified).toBe(true);
    expect((await c.post("/api/portal/auth/verify-email").send({ token })).status).toBe(400);
  });

  it("requires an ID document, a contact number and a company name for companies", async () => {
    const c = client(app);
    const noId = await c.post("/api/portal/apply").send(validApplication({ idDocuments: [] }));
    expect(noId.status).toBe(400);
    expect(noId.body.fields.idDocuments).toBeTruthy();
    const doc = await uploadFake(c);
    const noPhone = await c.post("/api/portal/apply").send(validApplication({ idDocuments: [doc], whatsapp: "", phone: "" }));
    expect(noPhone.body.fields.whatsapp).toBeTruthy();
    const noCompany = await c.post("/api/portal/apply").send(validApplication({ idDocuments: [doc], entityType: "company", companyName: "" }));
    expect(noCompany.body.fields.companyName).toBeTruthy();
    const badLink = await c.post("/api/portal/apply").send(validApplication({ idDocuments: [doc], profileLinks: [{ url: "javascript:alert(1)" }] }));
    expect(badLink.status).toBe(400);
  });

  it("silently drops honeypot submissions", async () => {
    const res = await client(app).post("/api/portal/apply").send({ hp: "http://spam.example" });
    expect(res.status).toBe(201);
    expect(await PortalApplication.countDocuments()).toBe(0);
  });

  it("rejects a duplicate email", async () => {
    const { body } = await apply(app);
    const { res } = await apply(app, { email: body.email });
    expect(res.status).toBe(409);
  });

  it("rejects files that are not PDF/JPG/PNG or are over 10 MB, and deletes them", async () => {
    const c = client(app);
    const exe = await uploadFake(c, { format: "exe" });
    const r1 = await c.post("/api/portal/apply").send(validApplication({ idDocuments: [exe] }));
    expect(r1.body.error).toBe("file_rejected");
    expect(fakeStore.uploaded.has(exe.publicId)).toBe(false);
    const big = await uploadFake(c, { format: "pdf", bytes: 11 * 1024 * 1024 });
    expect((await c.post("/api/portal/apply").send(validApplication({ idDocuments: [big] }))).body.error).toBe("file_rejected");
    expect(await PortalUser.countDocuments()).toBe(0);
  });

  it("does not let one person claim another person's upload", async () => {
    const a = client(app);
    const doc = await uploadFake(a);
    const b = client(app);
    const res = await b.post("/api/portal/apply").send(validApplication({ idDocuments: [{ publicId: doc.publicId, claimToken: "wrong-token-value" }] }));
    expect(res.body.error).toBe("file_invalid");
  });
});

describe("isolation between applicants and agents", () => {
  it("returns 404 when Agent A asks for Agent B's file, and only ever returns your own application", async () => {
    const admin = await adminClient(app);
    const A = await apply(app, { fullName: "Agent Alpha" });
    const B = await apply(app, { fullName: "Agent Bravo" });
    await approve(admin, A.body.email);
    await approve(admin, B.body.email);

    const bFiles = (await B.c.get("/api/portal/me/application")).body.files;
    expect(bFiles).toHaveLength(1);
    const aTriesB = await A.c.get(`/api/portal/files/${bFiles[0].id}`);
    expect(aTriesB.status).toBe(404);
    const bOwn = await B.c.get(`/api/portal/files/${bFiles[0].id}`);
    expect(bOwn.status).toBe(302);
    expect(bOwn.headers.location).toContain("signed.example");

    expect((await A.c.get("/api/portal/me/application")).body.application.fullName).toBe("Agent Alpha");
    // Agents cannot reach admin routes; anonymous users cannot reach anything private.
    expect((await A.c.get("/api/portal/admin/applications")).status).toBe(403);
    expect((await client(app).get(`/api/portal/files/${bFiles[0].id}`)).status).toBe(401);
    expect((await client(app).get("/api/portal/me/application")).status).toBe(401);
    expect((await A.c.get("/api/portal/files/not-an-id")).status).toBe(404);
  });

  it("logs every admin view of a private file", async () => {
    const admin = await adminClient(app);
    const A = await apply(app);
    const file = await PortalFile.findOne({ status: "attached" });
    expect((await admin.get(`/api/portal/files/${file._id}`)).status).toBe(302);
    expect(await PortalAudit.countDocuments({ action: "file.view" })).toBe(1);
    expect(A).toBeTruthy();
  });
});

describe("admin review and agent IDs", () => {
  it("approves, issues never-repeating agent numbers and exposes only public fields on /verify", async () => {
    const admin = await adminClient(app);
    const A = await apply(app, { fullName: "Li Na Chen", country: "CN" });
    const B = await apply(app, { country: "PK" });
    const r1 = await approve(admin, A.body.email);
    const r2 = await approve(admin, B.body.email);
    expect(r1.body.agentNumber).toBe("LEM-CN-0001");
    expect(r2.body.agentNumber).toBe("LEM-PK-0002");

    const v = await client(app).get("/api/portal/verify/lem-cn-0001");
    expect(v.body).toEqual({ found: true, agentNumber: "LEM-CN-0001", firstName: "Li", country: "CN", active: true });
    expect((await client(app).get("/api/portal/verify/LEM-CN-9999")).status).toBe(404);

    const me = await A.c.get("/api/portal/auth/me");
    expect(me.body.user.agent.agentNumber).toBe("LEM-CN-0001");
    expect(outbox.some((m) => m.to === A.body.email && m.html.includes("LEM-CN-0001"))).toBe(true);
  });

  it("enforces status transitions and handles requests for more information", async () => {
    const admin = await adminClient(app);
    const A = await apply(app);
    const doc = await PortalApplication.findOne({ email: A.body.email });
    const url = `/api/portal/admin/applications/${doc._id}/status`;
    expect((await admin.post(url).send({ status: "info_requested" })).status).toBe(400);
    expect((await admin.post(url).send({ status: "info_requested", message: "Please send your business card" })).status).toBe(200);
    const mine = await A.c.get("/api/portal/me/application");
    expect(mine.body.application.infoRequestMessage).toBe("Please send your business card");
    const extra = await uploadFake(A.c, { format: "jpg" });
    const reply = await A.c.post("/api/portal/me/application/reply").send({ message: "Attached.", files: [extra] });
    expect(reply.body.status).toBe("under_review");
    expect((await admin.post(url).send({ status: "rejected", message: "Not a fit right now" })).status).toBe(200);
    expect((await A.c.get("/api/portal/me/application")).body.application.rejectionReason).toBe("Not a fit right now");
    expect((await admin.post(url).send({ status: "approved" })).status).toBe(409);
    expect(await PortalAudit.countDocuments({ action: /^application\./ })).toBeGreaterThanOrEqual(2);
  });

  it("session check answers 200 with user null when logged out, and the user when logged in", async () => {
    const anon = await client(app).get("/api/portal/auth/session");
    expect(anon.status).toBe(200);
    expect(anon.body.user).toBeNull();
    const A = await apply(app);
    const me = await A.c.get("/api/portal/auth/session");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(A.body.email);
    expect(me.body.user.passwordHash).toBeUndefined();
  });

  it("suspending an agent ends their sessions immediately and blocks login", async () => {
    const admin = await adminClient(app);
    const A = await apply(app);
    await approve(admin, A.body.email);
    const agents = (await admin.get("/api/portal/admin/agents")).body.items;
    expect((await A.c.get("/api/portal/auth/me")).status).toBe(200);
    await admin.post(`/api/portal/admin/agents/${agents[0]._id}/suspend`);
    expect((await A.c.get("/api/portal/auth/me")).status).toBe(401);
    const relog = await client(app).post("/api/portal/auth/login").send({ email: A.body.email, password: A.body.password });
    expect(relog.status).toBe(403);
    expect((await client(app).get(`/api/portal/verify/${agents[0].agentNumber}`)).body.active).toBe(false);
    await admin.post(`/api/portal/admin/agents/${agents[0]._id}/reactivate`);
    expect((await client(app).post("/api/portal/auth/login").send({ email: A.body.email, password: A.body.password })).status).toBe(200);
  });
});

describe("invite links", () => {
  it("records the invite source and refuses a single-use link the second time", async () => {
    const admin = await adminClient(app);
    const created = await admin.post("/api/portal/admin/invites").send({ label: "Mr Liu", source: "wechat-group1", singleUse: true });
    const token = new URL(created.body.url).searchParams.get("invite");
    expect((await client(app).get(`/api/portal/invites/check?token=${token}`)).body.valid).toBe(true);
    const first = await apply(app, { invite: token });
    expect(first.res.status).toBe(201);
    expect((await PortalApplication.findOne({ email: first.body.email })).source).toBe("wechat-group1");
    const second = await apply(app, { invite: token });
    expect(second.res.body.error).toBe("invite_invalid");
    const sources = (await admin.get("/api/portal/admin/sources")).body.items;
    expect(sources).toEqual([{ source: "wechat-group1", applications: 1, approved: 0 }]);
  });

  it("refuses expired and revoked links", async () => {
    const admin = await adminClient(app);
    const expired = await admin.post("/api/portal/admin/invites").send({ label: "Old", source: "old", expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await apply(app, { invite: new URL(expired.body.url).searchParams.get("invite") })).res.status).toBe(400);
    const revoked = await admin.post("/api/portal/admin/invites").send({ label: "Rev", source: "rev" });
    await admin.post(`/api/portal/admin/invites/${revoked.body.invite._id}/revoke`);
    expect((await apply(app, { invite: new URL(revoked.body.url).searchParams.get("invite") })).res.status).toBe(400);
  });
});

describe("auth and security", () => {
  it("blocks state-changing requests without the CSRF header or from a foreign origin", async () => {
    const { default: request } = await import("supertest");
    expect((await request(app).post("/api/portal/auth/login").send({ email: "a@b.co", password: "x" })).status).toBe(403);
    const foreign = await request(app).post("/api/portal/auth/login").set("x-portal-request", "1").set("origin", "https://evil.example").send({ email: "a@b.co", password: "x" });
    expect(foreign.status).toBe(403);
  });

  it("forces admins to enrol in two-step login before any admin access", async () => {
    await PortalUser.create({ email: "new@admin.test", name: "New", role: "admin", passwordHash: await bcrypt.hash("pw-123456", 4) });
    const c = client(app);
    const login = await c.post("/api/portal/auth/login").send({ email: "new@admin.test", password: "pw-123456" });
    expect(login.body.user.stage).toBe("enroll");
    expect((await c.get("/api/portal/admin/overview")).status).toBe(401);
    const setup = await c.post("/api/portal/auth/totp/setup");
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    expect((await c.post("/api/portal/auth/totp/enable").send({ code: "000000" })).status).toBe(400);
    const ok = await c.post("/api/portal/auth/totp/enable").send({ code: totpCode(setup.body.secret, Math.floor(Date.now() / 30000)) });
    expect(ok.body.user.stage).toBe("full");
    expect((await c.get("/api/portal/admin/overview")).status).toBe(200);
  });

  it("resets a password by email link and ends old sessions", async () => {
    const { c, body } = await apply(app);
    const forgot = await client(app).post("/api/portal/auth/forgot-password").send({ email: body.email });
    expect(forgot.body.ok).toBe(true);
    expect((await client(app).post("/api/portal/auth/forgot-password").send({ email: "nobody@example.com" })).body.ok).toBe(true);
    const token = tokenFromOutbox(body.email, "/reset-password");
    expect((await client(app).post("/api/portal/auth/reset-password").send({ token, password: "a brand new password" })).status).toBe(200);
    expect((await c.get("/api/portal/auth/me")).status).toBe(401);
    expect((await client(app).post("/api/portal/auth/login").send({ email: body.email, password: body.password })).status).toBe(401);
    expect((await client(app).post("/api/portal/auth/login").send({ email: body.email, password: "a brand new password" })).status).toBe(200);
  });

  it("rate-limits the public verify lookup", async () => {
    const c = client(app);
    let last;
    for (let i = 0; i < 31; i++) last = await c.get("/api/portal/verify/LEM-CN-0001");
    expect(last.status).toBe(429);
  });
});

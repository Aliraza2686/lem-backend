import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { startDb, stopDb, clearDb, makeApp, client, apply, adminClient, uploadFake } from "./helpers.js";
import { outbox } from "../lib/mailer.js";
import { PortalApplication, PortalBuyer, PortalMessage, PortalAudit, PortalSettings } from "../models/index.js";
import { runJobs } from "../lib/jobs.js";
import { computeCommission, parseMoney, parseTonsToKg, parsePercentToBps } from "../lib/money.js";

const app = makeApp();
beforeAll(startDb, 120_000);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  outbox.length = 0;
});

const P = "/api/portal";
const makeAgent = async (admin, overrides = {}) => {
  const A = await apply(app, overrides);
  const appDoc = await PortalApplication.findOne({ email: A.body.email });
  await admin.post(`${P}/admin/applications/${appDoc._id}/status`).send({ status: "approved" });
  const agentId = (await PortalApplication.findById(appDoc._id)).agentId;
  return { c: A.c, email: A.body.email, password: A.body.password, agentId: String(agentId) };
};
const buyerBody = (o = {}) => ({ company: "Tianjin Chemical Co., Ltd.", country: "CN", city: "Tianjin", contactName: "Li", phone: "+86 22 5555 1234", email: "buy@tjchem.cn", website: "https://www.tjchem.cn", mineralsNeeded: ["celestite"], expectedQuantity: "500 t", ...o });
const approvedBuyer = async (admin, agent, o) => {
  const r = await agent.c.post(`${P}/agent/buyers`).send(buyerBody(o));
  await admin.post(`${P}/admin/buyers/${r.body.buyer.id}/status`).send({ status: "approved" });
  return r.body.buyer.id;
};

describe("money helpers (integers only)", () => {
  it("parses decimals without floating point and computes commission", () => {
    expect(parseMoney("1,234.56")).toBe(123456);
    expect(parseTonsToKg("500.5")).toBe(500500);
    expect(parsePercentToBps("2.5")).toBe(250);
    expect(() => parseMoney("12.345")).toThrow();
    expect(() => parsePercentToBps("101")).toThrow();
    expect(computeCommission({ rate: { type: "profit_share", rateBps: 2000 }, profitMinor: 100000 })).toBe(20000);
    expect(computeCommission({ rate: { type: "profit_share", rateBps: 333 }, profitMinor: 1 })).toBe(0);
    expect(computeCommission({ rate: { type: "profit_share", rateBps: 2000 }, profitMinor: null })).toBeNull();
    expect(computeCommission({ rate: { type: "fixed_per_ton", perTonMinor: 150 }, quantityKg: 500500 })).toBe(75075);
    // 0.1 + 0.2 style trap: 3 × 33.33% of $0.10
    expect(computeCommission({ rate: { type: "profit_share", rateBps: 3333 }, profitMinor: 30 })).toBe(10);
  });
});

describe("agent isolation", () => {
  it("Agent A gets 404 for Agent B's buyers, orders, chat files and order documents", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const B = await makeAgent(admin);
    const buyerB = await approvedBuyer(admin, B);
    const order = await admin.post(`${P}/admin/orders`).send({ buyerId: buyerB, product: "Celestite", quantityTons: "100", profitAmount: "1000.00", commission: { type: "profit_share", ratePercent: "20" } });
    expect(order.status).toBe(201);
    const orderId = order.body.order.id;

    // Order document shared with B, and a chat file sent to B.
    const doc = await uploadFake(admin, { kind: "order_document" });
    await admin.post(`${P}/admin/orders/${orderId}/documents`).send({ files: [doc], label: "Invoice", visibleToAgent: true });
    const chatFile = await uploadFake(admin, { kind: "chat" });
    await admin.post(`${P}/admin/chat/${B.agentId}/messages`).send({ body: "Here is the COA", files: [chatFile] });
    const bMsgs = (await B.c.get(`${P}/agent/chat/messages`)).body.messages;
    const fileId = bMsgs[0].files[0].id;
    const docId = (await B.c.get(`${P}/agent/orders/${orderId}`)).body.order.documents[0].fileId;

    // B can see everything that is theirs.
    expect((await B.c.get(`${P}/agent/buyers/${buyerB}`)).status).toBe(200);
    expect((await B.c.get(`${P}/files/${fileId}`)).status).toBe(302);
    expect((await B.c.get(`${P}/files/${docId}`)).status).toBe(302);

    // A gets 404 for all of it, and sees none of it in lists or chat.
    expect((await A.c.get(`${P}/agent/buyers/${buyerB}`)).status).toBe(404);
    expect((await A.c.post(`${P}/agent/buyers/${buyerB}/reply`).send({ message: "x" })).status).toBe(404);
    expect((await A.c.get(`${P}/agent/orders/${orderId}`)).status).toBe(404);
    expect((await A.c.get(`${P}/files/${fileId}`)).status).toBe(404);
    expect((await A.c.get(`${P}/files/${docId}`)).status).toBe(404);
    expect((await A.c.get(`${P}/agent/buyers`)).body.items).toHaveLength(0);
    expect((await A.c.get(`${P}/agent/orders`)).body.items).toHaveLength(0);
    expect((await A.c.get(`${P}/agent/chat/messages`)).body.messages).toHaveLength(0);
    expect((await A.c.get(`${P}/agent/commissions`)).body.items).toHaveLength(0);

    // Agents cannot reach admin routes; anonymous cannot reach agent routes.
    expect((await A.c.get(`${P}/admin/orders`)).status).toBe(403);
    expect((await client(app).get(`${P}/agent/dashboard`)).status).toBe(401);
  });

  it("never sends Lumina's profit, invoice value or internal notes to the agent", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const buyer = await approvedBuyer(admin, A);
    const o = await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Barite", quantityTons: "50", invoiceAmount: "9999.00", profitAmount: "1234.00", internalNote: "SECRET-NOTE", commission: { type: "profit_share", ratePercent: "10" } });
    const raw = JSON.stringify((await A.c.get(`${P}/agent/orders/${o.body.order.id}`)).body) + JSON.stringify((await A.c.get(`${P}/agent/orders`)).body) + JSON.stringify((await A.c.get(`${P}/agent/dashboard`)).body);
    expect(raw).not.toMatch(/profit|invoice|123400|999900|SECRET-NOTE/i);
  });
});

describe("buyers", () => {
  it("warns admin only about duplicates and enforces first-approved ownership", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const B = await makeAgent(admin);
    await approvedBuyer(admin, A);
    const dup = await B.c.post(`${P}/agent/buyers`).send(buyerBody({ company: "TIANJIN CHEMICAL LIMITED", phone: "0086-22-5555-1234", email: "" , website: ""}));
    expect(dup.status).toBe(201);
    // Agent sees only "pending" with no hint of the other agent.
    expect(JSON.stringify(dup.body)).not.toMatch(/duplicate|LEM-/i);
    const detail = await admin.get(`${P}/admin/buyers/${dup.body.buyer.id}`);
    expect(detail.body.duplicates[0].matchedOn).toEqual(expect.arrayContaining(["company", "phone"]));
    const blocked = await admin.post(`${P}/admin/buyers/${dup.body.buyer.id}/status`).send({ status: "approved" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe("duplicate_owned");
    const forced = await admin.post(`${P}/admin/buyers/${dup.body.buyer.id}/status`).send({ status: "approved", confirmDuplicate: true });
    expect(forced.status).toBe(200);
    expect(await PortalAudit.countDocuments({ action: "buyer.approved" })).toBe(2);
  });

  it("info request → agent reply → pending; validation needs a contact", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    expect((await A.c.post(`${P}/agent/buyers`).send({ company: "X Ltd", country: "CN" })).status).toBe(400);
    const r = await A.c.post(`${P}/agent/buyers`).send(buyerBody());
    await admin.post(`${P}/admin/buyers/${r.body.buyer.id}/status`).send({ status: "info_requested", message: "Website?" });
    const seen = await A.c.get(`${P}/agent/buyers/${r.body.buyer.id}`);
    expect(seen.body.buyer.messageToAgent).toBe("Website?");
    const rep = await A.c.post(`${P}/agent/buyers/${r.body.buyer.id}/reply`).send({ message: "tjchem.cn" });
    expect(rep.body.buyer.status).toBe("pending");
  });

  it("expires after the configured months without an order, with a warning first", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const id = await approvedBuyer(admin, A);
    const b = await PortalBuyer.findById(id);
    const now = Date.now();
    b.expiresAt = new Date(now + 10 * 86400000);
    await b.save();
    outbox.length = 0;
    expect((await runJobs()).warned).toBe(1);
    expect(outbox.some((m) => m.to === A.email)).toBe(true);
    expect((await runJobs()).warned).toBe(0); // only once
    expect((await runJobs(new Date(now + 11 * 86400000))).expired).toBe(1);
    expect((await PortalBuyer.findById(id)).status).toBe("expired");
  });
});

describe("orders and commission", () => {
  it("a test order goes from enquiry to paid with the correct commission", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const buyer = await approvedBuyer(admin, A);
    await admin.put(`${P}/admin/agents/${A.agentId}/commission`).send({ type: "profit_share", ratePercent: "20" });
    const created = await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Celestite 92% SrSO4", quantityTons: "500", profitAmount: "6000.00" });
    expect(created.status).toBe(201);
    const id = created.body.order.id;
    expect(created.body.order.commission.rate).toEqual({ type: "profit_share", rateBps: 2000, perTonMinor: null });
    expect(created.body.order.commission.amountMinor).toBe(120000);

    // Changing the agent's default later does NOT change this order.
    await admin.put(`${P}/admin/agents/${A.agentId}/commission`).send({ type: "profit_share", ratePercent: "50" });

    // Forward only; no skipping back.
    for (const s of ["quoted", "contract_signed", "advance_paid", "shipped"]) {
      expect((await admin.post(`${P}/admin/orders/${id}/status`).send({ status: s, note: `to ${s}` })).status).toBe(200);
    }
    expect((await admin.post(`${P}/admin/orders/${id}/status`).send({ status: "quoted" })).status).toBe(409);
    let ag = (await A.c.get(`${P}/agent/orders/${id}`)).body.order;
    expect(ag.commission).toMatchObject({ status: "pending", amountMinor: 120000 });
    expect(ag.events.map((e) => e.status)).toEqual(["enquiry", "quoted", "contract_signed", "advance_paid", "shipped"]);

    const paid = await admin.post(`${P}/admin/orders/${id}/status`).send({ status: "paid_in_full" });
    expect(paid.body.order.commission).toMatchObject({ status: "payable", amountMinor: 120000 });
    expect((await A.c.get(`${P}/agent/dashboard`)).body.commission.payableMinor).toBe(120000);

    // Payout with proof → paid; proof visible to the agent; double payout refused.
    const proof = await uploadFake(admin, { kind: "payout_proof" });
    const payout = await admin.post(`${P}/admin/payouts`).send({ agentId: A.agentId, orderIds: [id], reference: "TT-1", proof });
    expect(payout.status).toBe(201);
    expect(payout.body.payout.amountMinor).toBe(120000);
    const proof2 = await uploadFake(admin, { kind: "payout_proof" });
    expect((await admin.post(`${P}/admin/payouts`).send({ agentId: A.agentId, orderIds: [id], proof: proof2 })).status).toBe(409);
    ag = (await A.c.get(`${P}/agent/orders/${id}`)).body.order;
    expect(ag.commission.status).toBe("paid");
    const pays = (await A.c.get(`${P}/agent/payouts`)).body.items;
    expect(pays[0]).toMatchObject({ amountMinor: 120000, orderNumbers: [created.body.order.orderNumber] });
    expect((await A.c.get(`${P}/files/${pays[0].proofFileId}`)).status).toBe(302);
    expect((await admin.patch(`${P}/admin/orders/${id}`).send({ profitAmount: "1.00" })).status).toBe(409);

    // CSV for the agent has the row, without profit.
    const csv = await A.c.get(`${P}/agent/commissions.csv`);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text).toContain("1200.00");
    expect(csv.text).not.toMatch(/6000/);
  });

  it("commission waits for the profit figure, honours the repeat window and cancels with the order", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const buyer = await approvedBuyer(admin, A);
    // No rate anywhere: rate not set.
    const o1 = (await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Barite", quantityTons: "10" })).body.order;
    expect(o1.commission.rate).toBeNull();
    // Settings default applies to new orders; per-order override wins.
    await admin.put(`${P}/admin/settings`).send({ defaultCommission: { type: "fixed_per_ton", perTonAmount: "2.50" }, repeatWindowMonths: 12 });
    const o2 = (await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Barite", quantityTons: "10.5" })).body.order;
    expect(o2.commission).toMatchObject({ amountMinor: 2625, rate: { type: "fixed_per_ton", perTonMinor: 250 } });
    const o3 = (await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Barite", quantityTons: "1", commission: { type: "profit_share", ratePercent: "25" } })).body.order;
    expect(o3.commission.amountMinor).toBeNull(); // profit not entered yet
    await admin.post(`${P}/admin/orders/${o3.id}/status`).send({ status: "paid_in_full" });
    expect((await admin.get(`${P}/admin/orders/${o3.id}`)).body.order.commission.status).toBe("pending");
    const patched = await admin.patch(`${P}/admin/orders/${o3.id}`).send({ profitAmount: "400" });
    expect(patched.body.order.commission).toMatchObject({ status: "payable", amountMinor: 10000 });
    // Cancel.
    const c = await admin.post(`${P}/admin/orders/${o2.id}/status`).send({ status: "cancelled", note: "buyer withdrew" });
    expect(c.body.order.commission.status).toBe("cancelled");
    // Repeat window: first order 13 months ago → not eligible.
    await PortalBuyer.updateOne({ _id: buyer }, { $set: { firstOrderAt: new Date(Date.now() - 400 * 86400000) } });
    const late = (await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Barite", quantityTons: "1", profitAmount: "100" })).body.order;
    expect(late.commission).toMatchObject({ eligible: false, status: "not_eligible", amountMinor: null });
    const forced = (await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Barite", quantityTons: "1", profitAmount: "100", forceEligible: true })).body.order;
    expect(forced.commission.eligible).toBe(true);
    // Buyer must be approved.
    const pend = await A.c.post(`${P}/agent/buyers`).send(buyerBody({ company: "Other Co", phone: "+86 1", email: "o@o.cn", website: "" }));
    expect((await admin.post(`${P}/admin/orders`).send({ buyerId: pend.body.buyer.id, product: "x", quantityTons: "1" })).status).toBe(409);
    expect((await PortalSettings.findById("global")).repeatWindowMonths).toBe(12);
  });
});

describe("chat", () => {
  it("agent asks for a document and receives it in chat; read status and email alerts", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const ask = await A.c.post(`${P}/agent/chat/messages`).send({ kind: "document_request", body: "Please send the celestite SGS report", product: "Celestite" });
    expect(ask.status).toBe(201);
    const inbox = (await admin.get(`${P}/admin/chat`)).body.items;
    expect(inbox[0]).toMatchObject({ unread: 1, lastMessagePreview: "Please send the celestite SGS report" });
    await admin.post(`${P}/admin/chat/${A.agentId}/read`);
    const report = await uploadFake(admin, { kind: "chat" });
    await admin.post(`${P}/admin/chat/${A.agentId}/messages`).send({ body: "Attached", files: [report] });
    const msgs = (await A.c.get(`${P}/agent/chat/messages`)).body;
    expect(msgs.unread).toBe(1);
    expect(msgs.messages[0].readAt).not.toBeNull(); // agent's request was read by admin
    expect(msgs.messages[1].files).toHaveLength(1);
    expect((await A.c.get(`${P}/files/${msgs.messages[1].files[0].id}`)).status).toBe(302);
    // Polling with ?after returns only newer messages.
    expect((await A.c.get(`${P}/agent/chat/messages?after=${encodeURIComponent(msgs.messages[1].createdAt)}`)).body.messages).toHaveLength(0);
    // Unread alert email after the configured delay, once.
    outbox.length = 0;
    await PortalMessage.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 3600000) } });
    expect((await runJobs()).alerts).toBeGreaterThan(0);
    expect(outbox.some((m) => m.to === A.email)).toBe(true);
    outbox.length = 0;
    await runJobs();
    expect(outbox.some((m) => m.to === A.email)).toBe(false);
    await A.c.post(`${P}/agent/chat/read`);
    expect((await A.c.get(`${P}/agent/chat/messages`)).body.unread).toBe(0);
    // Validation: empty text refused; chat uploads need a login.
    expect((await A.c.post(`${P}/agent/chat/messages`).send({ body: "" })).status).toBe(400);
    expect((await client(app).post(`${P}/uploads/sign`).send({ kind: "chat" })).status).toBe(401);
    expect((await A.c.post(`${P}/uploads/sign`).send({ kind: "order_document" })).status).toBe(403);
  });
});

describe("profile", () => {
  it("bank details are encrypted, masked for the agent and audit-logged when admin reveals them", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const r = await A.c.put(`${P}/agent/profile/bank`).send({ accountName: "Wei Zhang", bankName: "Bank of China", accountNumber: "6222021234567890" });
    expect(r.body.bank.masked).toBe("Bank of China •••• 7890");
    expect(JSON.stringify((await A.c.get(`${P}/agent/profile`)).body)).not.toContain("6222021234567890");
    const reveal = await admin.get(`${P}/admin/agents/${A.agentId}/bank`);
    expect(reveal.body.bank.accountNumber).toBe("6222021234567890");
    expect(await PortalAudit.countDocuments({ action: "agent.bank_viewed" })).toBe(1);
  });

  it("change password needs the current one and ends other sessions", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const other = client(app);
    await other.post(`${P}/auth/login`).send({ email: A.email, password: A.password });
    expect((await other.get(`${P}/agent/dashboard`)).status).toBe(200);
    expect((await A.c.post(`${P}/auth/change-password`).send({ currentPassword: "wrong", newPassword: "new password 456" })).status).toBe(400);
    expect((await A.c.post(`${P}/auth/change-password`).send({ currentPassword: A.password, newPassword: "new password 456" })).status).toBe(200);
    expect((await other.get(`${P}/agent/dashboard`)).status).toBe(401);
    expect((await A.c.get(`${P}/agent/dashboard`)).status).toBe(200);
    expect((await A.c.patch(`${P}/auth/locale`).send({ locale: "ur" })).status).toBe(200);
  });

  it("accepts applications from the Urdu site (emails fall back to English)", async () => {
    const U = await apply(app, { locale: "ur" });
    expect(U.res.status).toBe(201);
    expect(outbox.some((m) => m.to === U.body.email && /confirm/i.test(m.subject))).toBe(true);
  });

  it("reports and overview include the new figures", async () => {
    const admin = await adminClient(app);
    const A = await makeAgent(admin);
    const buyer = await approvedBuyer(admin, A);
    await admin.post(`${P}/admin/orders`).send({ buyerId: buyer, product: "Barite", quantityTons: "1", profitAmount: "100", commission: { type: "profit_share", ratePercent: "10" } });
    const ov = (await admin.get(`${P}/admin/overview`)).body;
    expect(ov).toMatchObject({ openOrders: 1, buyersPending: 0 });
    const rep = (await admin.get(`${P}/admin/reports`)).body;
    expect(rep.months[0]).toMatchObject({ orders: 1, commissionMinor: 1000, profitMinor: 10000 });
    expect(rep.agents[0]).toMatchObject({ orders: 1, buyers: 1 });
    expect((await admin.get(`${P}/admin/reports?from=notadate`)).status).toBe(400);
  });
});

// Bilingual email templates. Chinese text needs native review (see portal/README.md).
import { sendEmail } from "./mailer.js";

const portalUrl = () => (process.env.PORTAL_URL || "https://agent.luminaearthminerals.com").replace(/\/$/, "");

const esc = (s = "") =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const layout = (locale, heading, bodyHtml, cta) => `<!doctype html>
<html lang="${locale === "zh" ? "zh-CN" : "en"}"><body style="margin:0;background:#F4F2EE;font-family:-apple-system,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;color:#20282D">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E4DED4">
<tr><td style="background:#101E2C;padding:20px 28px;color:#F4F2EE;font-size:13px;letter-spacing:.12em;text-transform:uppercase">Lumina Earth Minerals · ${locale === "zh" ? "代理计划" : "Agent Programme"}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#101E2C">${heading}</h1>
<div style="font-size:15px;line-height:${locale === "zh" ? "1.8" : "1.6"}">${bodyHtml}</div>
${cta ? `<p style="margin:28px 0 8px"><a href="${cta.href}" style="display:inline-block;background:#B77945;color:#ffffff;text-decoration:none;padding:12px 22px;font-weight:600">${cta.label}</a></p><p style="font-size:12px;color:#5B6670;word-break:break-all">${cta.href}</p>` : ""}
</td></tr>
<tr><td style="border-top:1px solid #E4DED4;padding:16px 28px;font-size:12px;color:#5B6670;line-height:1.6">
Lumina Earth Minerals LLP · www.luminaearthminerals.com · contact@luminaearthminerals.com<br>
${locale === "zh" ? "我们绝不向代理收取任何费用。" : "We never charge agents a fee."}
</td></tr></table></td></tr></table></body></html>`;

const T = {
  verify: {
    en: (name, url) => ({
      subject: "Confirm your email address",
      heading: `Hello ${esc(name)}, please confirm your email`,
      body: "<p>Click the button below to confirm this email address for your Lumina agent account. The link expires in 48 hours.</p>",
      cta: { href: url, label: "Confirm email" },
    }),
    zh: (name, url) => ({
      subject: "请确认您的邮箱地址",
      heading: `${esc(name)}，您好，请确认您的邮箱`,
      body: "<p>请点击下方按钮，确认此邮箱用于您的 Lumina 代理账户。链接 48 小时内有效。</p>",
      cta: { href: url, label: "确认邮箱" },
    }),
  },
  reset: {
    en: (name, url) => ({
      subject: "Reset your password",
      heading: "Reset your password",
      body: `<p>Hello ${esc(name)}, we received a request to reset the password for your Lumina agent account. The link expires in 1 hour. If you did not ask for this, you can ignore this email.</p>`,
      cta: { href: url, label: "Choose a new password" },
    }),
    zh: (name, url) => ({
      subject: "重置您的密码",
      heading: "重置密码",
      body: `<p>${esc(name)}，您好，我们收到了重置您 Lumina 代理账户密码的请求。链接 1 小时内有效。如非本人操作，请忽略此邮件。</p>`,
      cta: { href: url, label: "设置新密码" },
    }),
  },
  setPassword: {
    en: (name, url) => ({
      subject: "Set up your Lumina admin account",
      heading: `Hello ${esc(name)}`,
      body: "<p>An admin account has been created for you on the Lumina Agent Portal. Choose a password with the link below (valid for 1 hour). After that you will set up two-step login with an authenticator app.</p>",
      cta: { href: url, label: "Set password" },
    }),
    zh: (name, url) => ({
      subject: "设置您的 Lumina 管理员账户",
      heading: `${esc(name)}，您好`,
      body: "<p>已为您创建 Lumina 代理门户管理员账户。请通过下方链接设置密码（1 小时内有效），随后使用身份验证器应用设置两步登录。</p>",
      cta: { href: url, label: "设置密码" },
    }),
  },
  status: {
    en: (name, status, { message, agentNumber } = {}) => {
      const url = `${portalUrl()}/en/portal`;
      const map = {
        submitted: ["We received your application", "<p>Thank you for applying to become a Lumina agent. We review every application personally and will reply by email. You can check your status at any time in the portal.</p><p>Commission only. We never charge agents a fee.</p>"],
        under_review: ["Your application is under review", "<p>We have started reviewing your application. We will contact you if we need anything else.</p>"],
        info_requested: ["We need a little more information", `<p>To continue reviewing your application, please reply in the portal:</p><blockquote style="margin:12px 0;padding:12px 16px;background:#F4F2EE;border-left:3px solid #B77945">${esc(message || "")}</blockquote>`],
        approved: ["Welcome. Your application is approved", `<p>Your agent ID is <strong>${esc(agentNumber || "")}</strong>. Buyers can confirm it at ${portalUrl()}/en/verify.</p><p>Log in to the portal to see your agent ID card. Your commission terms are set out in your agreement with Lumina.</p>`],
        rejected: ["About your application", `<p>Thank you for your interest in working with Lumina. After careful review, we are not able to move forward with your application at this time.</p>${message ? `<p><strong>Reason:</strong> ${esc(message)}</p>` : ""}<p>We wish you every success.</p>`],
      };
      const [heading, body] = map[status];
      return { subject: `Lumina agent application: ${heading}`, heading: `${heading}`, body: `<p>Dear ${esc(name)},</p>${body}`, cta: status === "rejected" ? null : { href: url, label: "Open the agent portal" } };
    },
    zh: (name, status, { message, agentNumber } = {}) => {
      const url = `${portalUrl()}/zh/portal`;
      const map = {
        submitted: ["我们已收到您的申请", "<p>感谢您申请成为 Lumina 代理。我们会亲自审核每一份申请，并通过邮件回复您。您可以随时在门户中查看申请状态。</p><p>仅佣金制，我们绝不向代理收取任何费用。</p>"],
        under_review: ["您的申请正在审核中", "<p>我们已开始审核您的申请，如需补充信息会与您联系。</p>"],
        info_requested: ["需要您补充一些信息", `<p>为继续审核您的申请，请在门户中回复：</p><blockquote style="margin:12px 0;padding:12px 16px;background:#F4F2EE;border-left:3px solid #B77945">${esc(message || "")}</blockquote>`],
        approved: ["欢迎加入，您的申请已通过", `<p>您的代理编号是 <strong>${esc(agentNumber || "")}</strong>。买家可在 ${portalUrl()}/zh/verify 验证。</p><p>请登录门户查看您的代理身份卡。佣金条款以您与 Lumina 的协议为准。</p>`],
        rejected: ["关于您的申请", `<p>感谢您有意与 Lumina 合作。经过认真审核，我们目前无法推进您的申请。</p>${message ? `<p><strong>原因：</strong>${esc(message)}</p>` : ""}<p>祝您一切顺利。</p>`],
      };
      const [heading, body] = map[status];
      return { subject: `Lumina 代理申请：${heading}`, heading, body: `<p>${esc(name)}，您好：</p>${body}`, cta: status === "rejected" ? null : { href: url, label: "打开代理门户" } };
    },
  },
};

const send = (to, locale, t) => sendEmail({ to, subject: t.subject, html: layout(locale, t.heading, t.body, t.cta) });

const loc = (l) => (l === "zh" ? "zh" : "en");

export const emailVerify = (user, token) =>
  send(user.email, loc(user.locale), T.verify[loc(user.locale)](user.name, `${portalUrl()}/${loc(user.locale)}/verify-email?token=${token}`));

export const emailReset = (user, token) =>
  send(user.email, loc(user.locale), T.reset[loc(user.locale)](user.name, `${portalUrl()}/${loc(user.locale)}/reset-password?token=${token}`));

export const emailSetPassword = (user, token) =>
  send(user.email, "en", T.setPassword.en(user.name, `${portalUrl()}/en/reset-password?token=${token}`));

export const emailStatus = (application, status, extra) =>
  send(application.email, loc(application.locale), T.status[loc(application.locale)](application.fullName, status, extra));

export const emailAdminNewApplication = (application) => {
  const to = process.env.PORTAL_ADMIN_NOTIFY || process.env.TO_EMAIL;
  if (!to) return Promise.resolve({ ok: false });
  const url = `${portalUrl()}/admin/applications/${application._id}`;
  return sendEmail({
    to,
    subject: `New agent application: ${application.fullName} (${application.country})`,
    html: layout("en", "New agent application", `<p><strong>${esc(application.fullName)}</strong>, ${esc(application.city || "")} ${esc(application.country)}<br>Source: ${esc(application.source)}</p>`, { href: url, label: "Review application" }),
  });
};

// ---------- Phases 2–3: buyers, orders, payouts, chat ----------
// Urdu users get English emails until Urdu templates are reviewed (see README).
const L = (l) => (l === "zh" ? "zh" : "en");
const P = {
  buyer: {
    en: (company, status, message) => ({
      approved: ["Buyer approved", `<p>Your buyer <strong>${esc(company)}</strong> is approved and registered to you.</p>`],
      rejected: ["Buyer not approved", `<p>We could not approve the buyer <strong>${esc(company)}</strong>.</p>${message ? `<p>${esc(message)}</p>` : ""}`],
      info_requested: ["More information needed about a buyer", `<p>About <strong>${esc(company)}</strong>, please reply in the portal:</p><blockquote style="margin:12px 0;padding:12px 16px;background:#F4F2EE;border-left:3px solid #B77945">${esc(message || "")}</blockquote>`],
      expiry_warning: ["A buyer registration will expire soon", `<p>Your registration of <strong>${esc(company)}</strong> expires on ${esc(message)} unless an order is placed. Contact us if an order is in progress.</p>`],
      expired: ["A buyer registration has expired", `<p>Your registration of <strong>${esc(company)}</strong> has expired because no order was placed in time.</p>`],
    })[status],
    zh: (company, status, message) => ({
      approved: ["买家已通过审核", `<p>您登记的买家 <strong>${esc(company)}</strong> 已通过审核，并登记在您名下。</p>`],
      rejected: ["买家未通过审核", `<p>很抱歉，买家 <strong>${esc(company)}</strong> 未能通过审核。</p>${message ? `<p>${esc(message)}</p>` : ""}`],
      info_requested: ["需要补充买家信息", `<p>关于 <strong>${esc(company)}</strong>，请在门户中回复：</p><blockquote style="margin:12px 0;padding:12px 16px;background:#F4F2EE;border-left:3px solid #B77945">${esc(message || "")}</blockquote>`],
      expiry_warning: ["买家登记即将到期", `<p>如在 ${esc(message)} 前没有下单，您对 <strong>${esc(company)}</strong> 的登记将到期。如有订单正在进行，请与我们联系。</p>`],
      expired: ["买家登记已到期", `<p>由于未在期限内下单，您对 <strong>${esc(company)}</strong> 的登记已到期。</p>`],
    })[status],
  },
  orderStatus: {
    en: { quoted: "Quoted", contract_signed: "Contract signed", advance_paid: "Advance paid", shipped: "Shipped", paid_in_full: "Paid in full", cancelled: "Cancelled" },
    zh: { quoted: "已报价", contract_signed: "已签合同", advance_paid: "已付预付款", shipped: "已发货", paid_in_full: "已全额付款", cancelled: "已取消" },
  },
};

export const emailBuyerStatus = (user, company, status, message) => {
  const l = L(user.locale);
  const [heading, body] = P.buyer[l](company, status, message);
  return send(user.email, l, { subject: `Lumina: ${heading}`, heading, body, cta: { href: `${portalUrl()}/${l}/portal/buyers`, label: l === "zh" ? "查看买家" : "View buyers" } });
};

export const emailOrderStatus = (user, order, status) => {
  const l = L(user.locale);
  const label = P.orderStatus[l][status] || status;
  const heading = l === "zh" ? `订单 ${order.orderNumber}：${label}` : `Order ${order.orderNumber}: ${label}`;
  const body =
    l === "zh"
      ? `<p>订单 <strong>${esc(order.orderNumber)}</strong>（${esc(order.product)}）状态已更新为：<strong>${label}</strong>。</p>${status === "paid_in_full" ? "<p>买家已全额付款，您的佣金现在可以支付。</p>" : ""}`
      : `<p>Order <strong>${esc(order.orderNumber)}</strong> (${esc(order.product)}) is now: <strong>${label}</strong>.</p>${status === "paid_in_full" ? "<p>The buyer has paid in full, so your commission is now payable.</p>" : ""}`;
  return send(user.email, l, { subject: `Lumina: ${heading}`, heading, body, cta: { href: `${portalUrl()}/${l}/portal/orders/${order._id}`, label: l === "zh" ? "查看订单" : "View order" } });
};

export const emailPayout = (user, amountText) => {
  const l = L(user.locale);
  const heading = l === "zh" ? "佣金已支付" : "Commission paid";
  const body = l === "zh" ? `<p>我们已向您支付佣金 <strong>${esc(amountText)}</strong>。付款凭证可在门户中查看。</p>` : `<p>We have paid you <strong>${esc(amountText)}</strong> in commission. The payment proof is in the portal.</p>`;
  return send(user.email, l, { subject: `Lumina: ${heading}`, heading, body, cta: { href: `${portalUrl()}/${l}/portal/commission`, label: l === "zh" ? "查看佣金" : "View commission" } });
};

export const emailUnreadToAgent = (user, count) => {
  const l = L(user.locale);
  const heading = l === "zh" ? `您有 ${count} 条来自 Lumina 的未读消息` : `You have ${count} unread message${count === 1 ? "" : "s"} from Lumina`;
  return send(user.email, l, { subject: heading, heading, body: l === "zh" ? "<p>请登录门户查看并回复。</p>" : "<p>Log in to the portal to read and reply.</p>", cta: { href: `${portalUrl()}/${l}/portal/chat`, label: l === "zh" ? "打开聊天" : "Open chat" } });
};

export const emailUnreadToAdmin = (rows) => {
  const to = process.env.PORTAL_ADMIN_NOTIFY || process.env.TO_EMAIL;
  if (!to) return Promise.resolve({ ok: false });
  const list = rows.map((r) => `<li>${esc(r.agentNumber)} (${esc(r.firstName)}): ${r.count} unread</li>`).join("");
  return sendEmail({ to, subject: "Unread agent messages", html: layout("en", "Unread agent messages", `<ul>${list}</ul>`, { href: `${portalUrl()}/admin/chat`, label: "Open chat inbox" }) });
};

export const emailAdminNewBuyer = (agentNumber, company) => {
  const to = process.env.PORTAL_ADMIN_NOTIFY || process.env.TO_EMAIL;
  if (!to) return Promise.resolve({ ok: false });
  return sendEmail({ to, subject: `New buyer registration from ${agentNumber}`, html: layout("en", "New buyer registration", `<p><strong>${esc(company)}</strong> registered by ${esc(agentNumber)}.</p>`, { href: `${portalUrl()}/admin/buyers`, label: "Review buyers" }) });
};

import { Resend } from "resend";

// Email transport. Kept separate from the templates so another channel (e.g. WeChat
// notifications later) can be added beside it without touching callers.
// In development/tests (PORTAL_EMAIL_MODE=log, or no RESEND_API_KEY) emails are written to an
// in-memory outbox instead of being sent.

export const outbox = [];

const FROM = () => process.env.PORTAL_EMAIL_FROM || "Lumina Earth Minerals <info@luminaearthminerals.com>";

export const sendEmail = async ({ to, subject, html, text, replyTo }) => {
  const mode = process.env.PORTAL_EMAIL_MODE || (process.env.RESEND_API_KEY ? "send" : "log");
  if (mode !== "send") {
    outbox.push({ to, subject, html, text, at: new Date() });
    if (outbox.length > 200) outbox.shift();
    if (process.env.NODE_ENV !== "test") console.log(`[portal email:${mode}] to=${to} subject="${subject}"`);
    return { ok: true, logged: true };
  }
  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error } = await resend.emails.send({
      from: FROM(),
      to,
      subject,
      html,
      text,
      replyTo: replyTo || process.env.PORTAL_REPLY_TO || "contact@luminaearthminerals.com",
    });
    if (error) {
      console.error("[portal email] send failed:", error.name || error.message);
      return { ok: false };
    }
    return { ok: true };
  } catch (err) {
    console.error("[portal email] send failed:", err.message);
    return { ok: false };
  }
};

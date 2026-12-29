// Creates (or re-invites) a portal admin. No password is ever printed or passed on the
// command line: the admin receives a one-hour "set password" link by email, then must set
// up two-step login (authenticator app) on first sign-in.
//
//   node portal/scripts/seedAdmin.js owner@example.com "Owner Name"
import dotenv from "dotenv";
import mongoose from "mongoose";
import { PortalUser, PortalToken } from "../models/index.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { emailSetPassword } from "../lib/emails.js";

dotenv.config();

const [email, ...nameParts] = process.argv.slice(2);
const name = nameParts.join(" ").trim();
if (!email || !name) {
  console.error('Usage: node portal/scripts/seedAdmin.js <email> "<full name>"');
  process.exit(1);
}

await mongoose.connect(process.env.MONGO_URI);
let user = await PortalUser.findOne({ email: email.toLowerCase() });
if (user && user.role !== "admin") {
  console.error("That email belongs to an applicant/agent account. Use a different email for admin.");
  process.exit(1);
}
if (!user) user = await PortalUser.create({ email, name, role: "admin", passwordHash: null });

const token = randomToken(32);
await PortalToken.create({ tokenHash: sha256(token), userId: user._id, purpose: "reset_password", expiresAt: new Date(Date.now() + 3600 * 1000) });
const result = await emailSetPassword(user, token);
console.log(result.ok && !result.logged ? `Set-password email sent to ${user.email}.` : "Email was NOT sent (check RESEND_API_KEY / PORTAL_EMAIL_MODE).");
await mongoose.disconnect();

# Portal API — Phases 2–4 contract

All paths are under `/api/portal`. JSON in/out. Every state-changing request needs the
`x-portal-request: 1` header (the frontend `api()` helper adds it). Errors: `{ error, message, fields? }`
with 400 validation_error, 401 unauthorized, 403 forbidden, 404 not_found, 409 conflict codes.

Conventions
- Money: integer minor units (`*Minor`, US cents) + `currency` (default "USD"). Never floats.
  Admin forms send money as a decimal **string** (`"1234.56"`) in fields named `*Amount`; the server parses it.
- Quantity: `quantityKg` integer. Admin sends `quantityTons` as a decimal string (`"500.5"`).
- Rates: `rateBps` integer basis points (2000 = 20%). Admin sends `ratePercent` as a string (`"20"`, `"2.5"`).
  `perTonMinor` for fixed-per-tonne; admin sends `perTonAmount` string.
- Commission rate object: `{ type: "profit_share" | "fixed_per_ton", rateBps: number|null, perTonMinor: number|null }`.
- Dates: ISO strings.
- File uploads: `POST /uploads/sign` with `{ kind, name }`, kinds: `id_document | business_licence | other |
  order_document | payout_proof | chat | lab_report`. Then `uploadFile()` in `src/lib/api.ts` (extend it to accept
  the new kinds). It returns `{ publicId, claimToken, ... }`; send `{ publicId, claimToken }` as a file claim.
- Opening a file: `GET /files/:id` (302 to a 5-minute link). Works for the owner, users it is shared with, and admins.

Agents NEVER receive: `profitMinor`, `invoiceMinor`, `internalNote`, duplicate info, other agents' data.

---------------------------------------------------------------------------------------------------
## Agent routes (`/agent/*`, logged-in active agent only; everything scoped to the agent on the server)

GET  /agent/dashboard →
  { counts: { buyers: {pending, approved, info_requested, rejected, expired}, activeOrders },
    commission: { currency, pendingMinor, payableMinor, paidMinor },
    unreadMessages, updates: [{ type: "order"|"buyer"|"payout", at, title, refId, status }] }   (latest 10)

GET  /agent/buyers?status= → { items: Buyer[] }
POST /agent/buyers  body { company*, country* (ISO2), city, contactName, phone, wechatId, email, website,
     mineralsNeeded: string[], expectedQuantity, notes } → 201 { buyer }
     (needs company and at least one of phone/wechatId/email)
GET  /agent/buyers/:id → { buyer, orders: OrderSummary[] }    (404 if not this agent's)
POST /agent/buyers/:id/reply body { message* } → { buyer }    (only when status info_requested → pending)

Buyer (agent view) = { id, company, country, city, contactName, phone, wechatId, email, website, mineralsNeeded,
  expectedQuantity, notes, status: pending|approved|rejected|info_requested|expired,
  messageToAgent (info request / rejection reason or null), expiresAt, createdAt, approvedAt }
  NOTE: duplicates are never mentioned; a pending buyer shows "Under review".

GET  /agent/orders?status= → { items: OrderSummary[] }
GET  /agent/orders/:id → { order: OrderDetail }               (404 if not this agent's)
OrderSummary = { id, orderNumber, buyer: { id, company }, product, quantityKg, status, createdAt, updatedAt,
  commission: { status, amountMinor|null, currency, eligible } }
OrderDetail = OrderSummary + { events: [{status, at, note}], noteToAgent,
  documents: [{ fileId, label, name, format, addedAt }] (only visibleToAgent),
  steps: ["enquiry","quoted","contract_signed","advance_paid","shipped","paid_in_full"] }

GET  /agent/commissions?status=&from=&to= → { items: [{ orderId, orderNumber, buyer, product, quantityKg,
  status, amountMinor, currency, payableAt, paidAt, payoutId }], totals: { pendingMinor, payableMinor, paidMinor, currency } }
GET  /agent/commissions.csv?status=&from=&to= → text/csv download
GET  /agent/payouts → { items: [{ id, amountMinor, currency, paidAt, reference, proofFileId, orderNumbers }] }

GET  /agent/chat/messages?after=<ISO> → { messages: Message[], unread }   (poll every 5 s while open)
POST /agent/chat/messages body { kind: text|price_request|document_request|sample_request, body, product?,
     files?: FileClaim[] } → 201 { message }      (body required for text; files up to 4)
POST /agent/chat/read → { ok }   (marks admin messages read)
Message = { id, senderRole: "agent"|"admin", kind, body, product, files: [{id,name,format,bytes}], readAt, createdAt }

GET  /agent/profile → { agent: { agentNumber, firstName, country, status, approvedAt }, user: { name, email, locale },
     application: { fullName, whatsapp, phone, wechatId, city, entityType, companyName },
     bank: { masked|null, updatedAt|null }, commission: { type, rateBps, perTonMinor } | null }
PUT  /agent/profile/bank body { accountName*, bankName*, accountNumber*, swift, iban, bankAddress, notes } → { bank: {masked, updatedAt} }

Products for the portal: reuse public `GET /products` (already exists). "Request price" = POST chat message
  kind price_request with `product` = mineral name.

## Auth additions
POST /auth/change-password body { currentPassword, newPassword } → { ok }   (ends other sessions)
PATCH /auth/locale now accepts "en" | "zh" | "ur".
GET  /auth/session → { user|null } (exists)

---------------------------------------------------------------------------------------------------
## Admin routes (`/admin/*`, admin with TOTP)

GET  /admin/overview → existing fields + { buyersPending, unreadChats, openOrders, commissionPayable: {count, amountMinor, currency} }

Agents
GET  /admin/agents/:id → { agent (incl. commission), application, user: {email, locale, lastLoginAt},
     bank: { masked, updatedAt }, stats: { buyers, orders, commission: {pendingMinor,payableMinor,paidMinor} } }
PUT  /admin/agents/:id/commission body { type, ratePercent?, perTonAmount? } | { clear: true } → { agent }
GET  /admin/agents/:id/bank → { bank: { accountName, bankName, accountNumber, swift, iban, bankAddress, notes } }  (audit-logged)

Buyers
GET  /admin/buyers?status=&q=&agentId= → { items: [Buyer + { agent: {id, agentNumber, firstName}, duplicateCount }], total }
GET  /admin/buyers/:id → { buyer (full), agent, duplicates: [{ id, company, status, agent: {agentNumber}, matchedOn: ["company","phone",...] }], orders }
POST /admin/buyers/:id/status body { status: approved|rejected|info_requested, message?, confirmDuplicate? }
     → { buyer }   409 code "duplicate_owned" if an approved, unexpired buyer of ANOTHER agent matches and
     confirmDuplicate is not true. info_requested needs message.

Orders
GET  /admin/orders?status=&agentId=&q= → { items: [OrderAdmin], total }
POST /admin/orders body { buyerId*, product*, quantityTons*, currency?, invoiceAmount?, profitAmount?,
     noteToAgent?, internalNote?, commission?: { type, ratePercent?, perTonAmount? }, forceEligible? } → 201 { order }
     Buyer must be approved. Rate copied: body.commission > agent default > settings default > null ("rate not set").
     Eligibility: first order of the buyer, or within repeatWindowMonths of the buyer's first order (forceEligible overrides).
GET  /admin/orders/:id → { order: OrderAdmin (all fields, events with byUserId names, documents with names) }
PATCH /admin/orders/:id body any of { product, quantityTons, invoiceAmount, profitAmount, noteToAgent, internalNote,
     commission: {type, ratePercent?, perTonAmount?}, eligible } → { order }   (not allowed once commission paid)
POST /admin/orders/:id/status body { status, note? } → { order }   forward moves only (any later step) or cancelled.
     paid_in_full → commission payable (if amount known; else stays pending with amountMinor null).
     cancelled → commission cancelled (unless paid).
POST /admin/orders/:id/documents body { files: FileClaim[], label?, visibleToAgent } → { order }
PATCH /admin/orders/:id/documents/:fileId body { visibleToAgent?, label? } → { order }
OrderAdmin = OrderDetail + { agent: {id, agentNumber, firstName}, invoiceMinor, profitMinor, internalNote,
     documents: [{ fileId, label, name, format, visibleToAgent, addedAt }], commission: { eligible, rate, amountMinor, status, payableAt, paidAt, payoutId } }

Commission & payouts
GET  /admin/commissions?status=&agentId= → { items: [{ orderId, orderNumber, agent, buyer, product, status, amountMinor, currency, payableAt, paidAt }], totals }
GET  /admin/commissions.csv?status=&agentId= → CSV
POST /admin/payouts body { agentId*, orderIds*: string[], paidAt?, reference?, note?, proof*: FileClaim } → 201 { payout }
     every order must be this agent's and "payable"; marks them paid; proof file shared with the agent.
GET  /admin/payouts?agentId= → { items }

Chat
GET  /admin/chat → { items: [{ agent: {id, agentNumber, firstName}, lastMessageAt, lastMessagePreview, unread }] }
GET  /admin/chat/:agentId/messages?after= → { messages, agent }
POST /admin/chat/:agentId/messages body { body, files?: FileClaim[] } → 201 { message }  (files shared with the agent)
POST /admin/chat/:agentId/read → { ok }

Settings & reports
GET  /admin/settings → { settings: { buyerExpiryMonths, buyerWarningDays, repeatWindowMonths, currency, defaultCommission, chatAlertMinutes } }
PUT  /admin/settings body { buyerExpiryMonths?, buyerWarningDays?, repeatWindowMonths?, currency?, chatAlertMinutes?,
     defaultCommission?: { type, ratePercent?, perTonAmount? } | null } → { settings }
GET  /admin/reports?from=&to= → { months: [{ month: "2026-12", orders, paidInFull, commissionMinor, profitMinor }],
     agents: [{ agentNumber, firstName, buyers, orders, commissionMinor }],
     sources: [{ source, applications, approved }], currency }
POST /admin/jobs/run → { ok, expired, warned, alerts }   (runs buyer expiry + unread-chat email jobs now)

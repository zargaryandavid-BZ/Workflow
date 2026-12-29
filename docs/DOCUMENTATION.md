# Documentation

**Last updated: September 30, 2026**

Complete project reference for developers and AI agents.

## Table of contents

### Start here

- [Project overview](#project-overview)
- [Tech stack](#tech-stack)
- [External services](#external-services)
- [Environment variables](#environment-variables)
- [Run locally](#run-locally)
- [Repository layout](#repository-layout)
- [Database overview](#database-overview-actual-table-names)
- [Naming glossary](#naming-glossary)
- [Multi-tenant architecture](#multi-tenant-architecture)
- [Key architectural decisions](#key-architectural-decisions)
- [Limitations](#whats-not-done--limitations)
- [Rules for AI agents](#rules-for-ai-agents-extending-this-codebase)

### Reference

1. [Architecture](#architecture)
2. [Database](#database)
3. [API routes](#api-routes)
4. [Components](#components)
5. [Workflows](#workflows)
6. [Deployment](#deployment)
7. [Known issues](#known-issues)

---

## Project overview

## What this project is

**Print Production Manager** (package name: `print-production-manager`) is a multi-tenant Kanban web app for print houses. Staff manage **orders** (print jobs) on a drag-and-drop board, attach artwork, notify customers for missing info or proof approval, and move cards through a production pipeline. Customers interact via tokenized public links (`/respond/[token]`) without logging in.

## Tech stack

| Layer | Technology |
| --- | --- |
| Framework | **Next.js 16** (App Router), **React 19**, **TypeScript** |
| Styling | **Tailwind CSS v4** |
| Database / Auth / Storage / Realtime | **Supabase** (Postgres + RLS) |
| Drag-and-drop | **@dnd-kit** (`core`, `sortable`, `utilities`) |
| Data fetching (client) | **@tanstack/react-query** (limited use) |
| Icons | **lucide-react** |
| Hosting (intended) | **Vercel** |

> The user prompt mentioned Next.js 14; the repo currently uses **Next.js 16.2.7**.

## External services

| Service | Purpose | Env vars |
| --- | --- | --- |
| **Supabase** | Postgres, Auth, Storage, Realtime | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` |
| **Gmail API** | Customer notification emails, team invite emails | `GMAIL_FROM_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_JSON` or `GMAIL_REFRESH_TOKEN` |
| **Instantly** | Fallback if Gmail is not configured | `INSTANTLY_API_KEY`, `INSTANTLY_FROM_EMAIL` |
| **Twilio** | Customer SMS notifications | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` |

If Gmail/Twilio are unset, Instantly may still send (if configured); otherwise links are **logged to the server console**.

## Environment variables

Copy `.env.local.example` → `.env.local`.

| Variable | Required | Description |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Public anon key (browser + server with cookies) |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Service role key — **server only**; bypasses RLS for token routes and invites |
| `NEXT_PUBLIC_APP_URL` | Yes | Public app base URL for customer links (e.g. `http://localhost:3000`) |
| `GMAIL_FROM_EMAIL` | No | From address for customer emails (default `noreply@bazaarprinting.com`) |
| `GMAIL_FROM_NAME` | No | From display name (default `Bazaar Printing`) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | No | Workspace service account JSON (or base64) with Gmail domain-wide send |
| `GMAIL_REFRESH_TOKEN` | No | Alternate OAuth refresh token for the noreply mailbox |
| `INSTANTLY_API_KEY` | No | Instantly API v2 key (fallback if Gmail is not set) |
| `INSTANTLY_FROM_EMAIL` | No | Connected Instantly sender (`eaccount`) |
| `TWILIO_ACCOUNT_SID` | No | Twilio account SID |
| `TWILIO_AUTH_TOKEN` | No | Twilio auth token |
| `TWILIO_PHONE_NUMBER` | No | Twilio sending number (E.164) |

`npm run dev` unsets Twilio env vars in the dev script to avoid accidental SMS in local dev.

## Run locally

```bash
npm install
cp .env.local.example .env.local   # fill in Supabase keys + APP_URL
supabase link --project-ref <ref>  # optional
supabase db push                   # apply migrations (see Database section below)
npm run dev
```

Open `http://localhost:3000` → sign up → create a tenant (onboarding) → board loads with seeded columns.

Other scripts: `npm run build`, `npm run start`, `npm run lint`, `npm run typecheck`.

## Repository layout

```
app/
  (auth)/login, signup          Auth UI
  onboarding/                   Create / join tenant
  (app)/board, customers, settings/   Authenticated app shell
  respond/[token]/              Public customer notification page
  approve/[token]/              Legacy public approval page
  api/                          Server route handlers (mutations)
components/board/               Kanban UI
components/notify/              Missing info + approval send popups
lib/                            Business logic, Supabase clients, email/SMS
supabase/migrations/            SQL migrations (0001–0028; no 0010)
proxy.ts                        Session middleware helper [see Known issues](#known-issues)
```

## Database overview (actual table names)

| Table | Stores |
| --- | --- |
| `tenants` | Print house workspaces |
| `profiles` | User display names (mirrors `auth.users`) |
| `memberships` | User ↔ tenant + `role` |
| `board_columns` | Kanban columns (pipeline stages) |
| `orders` | Print jobs / cards (**not** named `jobs`) |
| `customers` | Customer directory (auto-linked from orders) |
| `customer_contacts` | Extra company members for review/approval notify |
| `custom_fields` | Field definitions per tenant |
| `custom_field_values` | Per-order custom field values |
| `assets` | File metadata (bytes in Storage) |
| `job_notifications` | Customer missing-info / approval notifications. `approval_lock` (migration `20261228000000`) keeps the specs, SKUs and proof pictures exactly as decided; decided `/respond` pages read it instead of the live card, and the card warns when print specs change after approval (`lib/approval-lock.ts`) |
| `approvals` | Legacy customer approval records |
| `automation_rules` | Column-move and notification automations |
| `activity_log` | Audit trail per order |
| `user_notifications` | In-app staff inbox (designer notes, Hold watchers, `@` mention notes) |
| `die_manufacturers` | Die shop contacts (Settings) |
| `die_requests` | Die quote/order requests (`sent` → `quoted` → `ordered`) |
| `webhook_order_ingest_locks` | Short-lived lock so a double CRM POST cannot create duplicate cards |

**Storage buckets:** `order-assets` (private), `column-images` (public).

See the [Database](#database) section below for full schema.

## Naming glossary (avoid confusion)

| Colloquial / prompt term | Actual in code/DB |
| --- | --- |
| Job | `orders` row, UI "order" |
| Board | `board_columns` (no `boards` table) |
| Notification | `job_notifications` |
| Members | `memberships` + `profiles` |
| job_history | `activity_log` |
| attachments | `assets` |
| comments | [not implemented as a table] |
| automation_settings | Stored in `automation_rules.config` |

## Multi-tenant architecture

- Every business row has `tenant_id`.
- Users join tenants via `memberships` with a `role` (`admin`, `preprod_owner`, `designer`, `account_manager`, `member` — extended roles may require `setup.sql`; see [Known issues](#known-issues)).
- **Designers** see only cards assigned to them (`specs.designer_id`, enforced in `GET /api/board/column-orders` and `GET /api/board/search-orders` plus the board's `displayOrders`). Exception: a board search that is an **order number** (`isOrderNumberQuery`, e.g. `15622`, `15622-1`, `W510`, `#509`) returns that order whatever designer it is assigned to, so designers can look up each other's jobs. Name / customer searches stay limited to their own. Columns hidden from the designer (Settings → Columns) still don't show.
- **Pre-press** (`prepress`, migration `20261111100000_prepress_member_role.sql`): assignable in Settings → Team. Runs the Pre-press timer (not the Designer timer), sees and reorders the Pre-press Queue, opens Die Order (and purchase orders, same gate), and edits orders like a Designer. No tag / priority score and no priority-list reorder. Sees Pre-press timers on the board like a Pre-Production Owner. Column visibility and ↓/↑ move rights are set per column in Settings → Columns (abbr **Pp**); it is also a chip in fast-action button visibility. Time page lists Pre-press people under the Prepress report.
- **RLS** on all tables uses `is_tenant_member(tenant_id)` / `is_tenant_admin(tenant_id)`.
- Active tenant selected by cookie **`ppm_tenant`** (`lib/constants.ts` → `TENANT_COOKIE`).
- `getTenantContext()` (`lib/auth.ts`) resolves session user + active membership; used by API routes and app layout.
- Storage paths start with `{tenant_id}/` and policies check the first path segment.

## Key architectural decisions

1. **API routes for mutations** — Order moves, notifications, asset uploads, and automations go through `app/api/*` so server code can log activity and run rules atomically.
2. **Direct Supabase reads** — Board page loads data server-side; Realtime on `orders` triggers `router.refresh()`.
3. **Deferred file uploads on order edit** — Artwork and assets in the edit modal stay local until "Save changes" (see `card-detail-modal.tsx`).
4. **Customer-facing flow** — Primary path is `job_notifications` + `/respond/[token]`; legacy `approvals` + `/approve/[token]` still exists.
5. **Customers are derived** — No manual customer CRUD; customers upsert from order custom fields (`lib/customers.ts`).
6. **Service role for public tokens** — `createAdminClient()` validates notification/approval tokens and serves gated asset downloads.

## What's NOT done / limitations

- No `comments` table or in-app commenting.
- Realtime only subscribes to **`orders`**, not `job_notifications` (board refreshes on order changes).
- `createApprovalForOrder()` (legacy `approvals` table) is **defined but unused** by the main board flow.
- Customer API routes (`/api/customers/*`) intentionally return 403.
- Migration `0010` is missing (jumps 0009 → 0011); some schema only in `setup.sql` may not apply via `db push` alone.
- `proxy.ts` at repo root handles session refresh via `updateSession()` (Next.js 16 convention); auth also enforced in layouts/pages as a fallback.
- Email/SMS require external accounts; without them, operators must copy links from logs or the UI.

## Rules for AI agents extending this codebase

- Match existing patterns in `components/board/` and `lib/`.
- Never expose `SUPABASE_SERVICE_ROLE_KEY` to the client.
- Respect RLS: use server `createClient()` for tenant-scoped data; `createAdminClient()` only after token or membership checks.
- Order terminology: DB table is `orders`; notification table is `job_notifications`.
- Run `npm run typecheck` after substantive changes.
- Do not invent tables or routes — verify in `supabase/migrations/` and `app/api/`.
- When fixing a shared helper or dependency, update **every** call site (browser `/respond` vs Node send/resend rasterize vs job-ticket JPEG vs `/api/pdfjs-assets` / `/api/pdf-worker`). Node pdf.js CMaps/fonts go through `lib/pdfjs-node-assets.ts` (`process.cwd()`), never `require.resolve`.

---

## Architecture

**Last updated: June 23, 2026**

## High-level diagram

```
┌─────────────┐     ┌──────────────────┐     ┌─────────────────┐
│ Staff UI    │────▶│ Next.js API      │────▶│ Supabase        │
│ (board,     │     │ routes + Server  │     │ Postgres + RLS  │
│  settings)  │◀────│ Components       │◀────│ Storage         │
└─────────────┘     └──────────────────┘     └─────────────────┘
       │                      │                        │
       │ Realtime             │ Instantly / Twilio     │
       │ (orders)             ▼                        │
       │               ┌──────────────┐                │
       └──────────────▶│ Customer     │◀───────────────┘
                       │ /respond/    │  token RPCs +
                       │ [token]      │  asset download
                       └──────────────┘
```

## Production pipeline (default columns)

Columns are tenant-configurable (`board_columns`). Default seed (`0001_init.sql`):

| Order (typical) | Column name | `kind` | Role |
| --- | --- | --- | --- |
| 1 | In Progress | `normal` | Active production |
| 2 | Missing Info | `missing_info` | Triggers missing-info notification popup on drop |
| 3 | Returning Tickets | `exception` | Rejection destination (approval flow) |
| 4 | Customer Approval | `approval` | Triggers approval notification popup |
| 5 | Done | `normal` | Completed |

**Flow:**

```
Order Created (In Progress)
    │
    ├─▶ drag to Missing Info
    │       └─▶ NotifyPopup → Email/SMS/Manual → customer /respond/[token]
    │               └─▶ customer submits → moves per automation rule or "Customer Replied" column*
    │
    ├─▶ drag to Customer Approval Request
    │       └─▶ ApprovalPopup → customer approves/rejects on /respond/[token]
    │               ├─▶ Approved → column from automation rule (often Done)
    │               └─▶ Not approved → stays; rejection logged in activity
    │
    └─▶ drag to Done
```

Column `kind` drives popup behavior in `components/board/board.tsx` (`onDragEnd`).

## Notification system

### Trigger

1. User drags an order into a column with `kind = missing_info` or `kind = customer_approval`.
2. `Board` opens `MissingInfoPopup` or `ApprovalPopup` (does not complete the move until send or cancel).
3. Operator picks channel: **email**, **sms**, or **manual** (link only).

### Send path

`POST /api/notifications/send` (`lib/notifications.ts` → `sendNotification`):

1. Creates `job_notifications` row with unique `token`, optional `token_expires_at`.
2. Builds customer URL: `{NEXT_PUBLIC_APP_URL}/respond/{token}`.
3. Sends via Instantly (`lib/email.ts`) or Twilio (`lib/sms.ts`), or logs URL if unconfigured.
4. Logs `activity_log` entry (`customer_notified`).
5. Stops any open work timer on that card immediately (`Finished — …` in history). Dropping into Waiting Approval / Missing Info / Hold does the same; a later Stop click cannot extend the time.
   **Forgotten timers auto-stop** (cron `GET /api/cron/timer-auto-stop`, every 15 min, `lib/timer-auto-stop.ts` + `.server.ts`): any open designer or Prepress timer is ended at closing time of the day it started (shop time: designer Mon–Sat 5:30pm, Prepress Mon–Fri 4:00pm), or 3 h after a start after closing / on a closed day, once 30 min past that deadline. A paused timer ends at its pause moment if earlier. The entry note becomes `Auto-stopped (timer left running)` (only when it had no note) and card history shows `Timer auto-stopped at closing — h:mm:ss` (`timer_stopped`, `metadata.auto`). Someone working late after an auto-stop starts a new timer.
6. Order **stays** in the trigger column until the customer responds (move happens in `respondToNotification`).

### Customer response

1. Customer opens `/respond/[token]` — server calls RPC `get_notification_by_token` (no auth).
2. Page shows order summary (`OrderReview`) and form (`RespondForm`).
3. Customer can attach files (uploaded to `order-assets`, linked via `assets.notification_id`).
4. `POST /api/notifications/respond` → `respondToNotification`:
   - Validates token, expiry, duplicate response.
   - **Missing info:** moves order to rule target column (or column named "Customer Replied" if it exists).

\* Default `create_tenant` seed does **not** include a "Customer Replied" column — configure a notify rule target in Automations or add/rename a column. See [Known issues](#known-issues).
   - **Approval:** `approved` and `changes_requested` both call `onApprovalResult` (move per Automations: approve column / requests-changes column).
   - Marks notification `status = responded`.

### Board update

`components/board/board.tsx` subscribes to Supabase Realtime on `orders` filtered by `tenant_id`. On any change → `router.refresh()` reloads server-rendered board data.

`job_notifications` is **not** subscribed; staff see notification state in the order detail modal tabs.

### Client SMS status check ("START" / "CHECK")

A client texts **START** or **CHECK** (any capitals) to the shop's Twilio number (`POST /api/webhooks/twilio/sms`) and gets an automatic reply:

1. Menu: *Reply 1 to get the orders under this phone number. Reply 2 to check by job ticket number. Reply 3 for tracking numbers. Reply 4 to get your proof approval link.*
2. **1** → up to 5 newest **open** orders (not Shipped / Finished) for customers whose phone matches, plus orders we texted that phone about: `#15683-2 — In production`. None → a "could not find" line and the menu stays open.
3. **2** → *Please send us your job ticket number.* The client sends e.g. `15683` (all parts 15683-1, -2…), `15683-2`, `BZ-623`, or the CRM number. **Any phone** may look up a job number (owner's choice). Not found → *We do not have any jobs with this number. Please send us another code.* and the client can send another one.

4. **3** → FedEx tracking (`shipping_requests.fedex_tracking_number`) for orders under this phone: `#15623-1 — FedEx 385341627822` + FedEx link, up to 3. **Phone on file only** (tracking pages show the address). None → "We have no tracking numbers… Reply 1 or 2…" and the menu stays open.
5. **4** → open proof-approval links (`job_notifications` type `customer_approval`, status sent/pending, not expired) for orders under this phone, same link as the original proof text (group approval page for multi-item jobs), up to 3. **Phone on file only** (the link approves the proof). None → "There are no proofs waiting for your approval…" and the menu stays open.

While the menu is open, anything other than 1 / 2 / 3 / 4 gets *Command not found. Text START or CHECK for the order status menu.*; the menu closes and the text is still handled as a normal client reply (saved on the card). Texts outside the menu are never answered automatically. **START** is also Twilio's reserved re-subscribe keyword, so Twilio may send its own re-subscribe text as well.

Shortcuts: `CHECK 1`, `CHECK 2 15683`, `CHECK 15683`, `CHECK 3`, `CHECK 4` (same with `START`). Statuses are client-friendly, never internal column names (`clientStatusForColumn` in `lib/sms-status-check.ts`): In design · Waiting for information from you · Waiting for your approval · Preparing for production · In production · Ready to ship · Ready for pickup · Shipped · Completed.

The step (menu / waiting for job number) is kept in a Twilio SMS cookie `pp_sms_check` (15 min), so there is no table. A bare `1`/`2` without an open menu is still handled as a normal reply (warehouse combo-stock replies 1/2/3 are unchanged). CHECK messages are not logged on cards as customer replies. Job lookups use the tenant of the texting customer, else `SMS_CHECK_TENANT_ID`, else the tenant that most recently sent SMS. Code: `lib/sms-status-check.ts` (pure, tested), `lib/sms-status-check.server.ts` (lookups).

**Twilio setup:** the number sits in Messaging Service "Low Volume Mixed A2P", which must be set to **Defer to sender's webhook** (Integration → Incoming Messages). Otherwise Twilio drops every incoming text before it reaches `/api/webhooks/twilio/sms` (fixed 2026-11-24).

### Staff inbox (`user_notifications`)

The top-bar bell lists in-app rows for the current tenant (`designer_note`, `order_hold`, `note_mention`). Admins can see everyone’s inbox. Clicking a row opens `/board?order=…`.

`@Name` in newly saved **staff** notes (For Production, Internal, Designer) inserts `note_mention` for that teammate. Matching uses `profiles.full_name` (longest name first; a unique first name also matches). The note picker (`NoteMentionTextarea`) ranks **token prefixes** first so `@Gar` defaults to Gary, not a name that only contains those letters (e.g. Zargaryan). The **mentioned person** (not the author) gets a centered live popup (`MentionNotificationPopup`) with the comment and a clickable job number. No email/SMS.

## Supabase Realtime

| Table | Subscribed? | Events | Handler |
| --- | --- | --- | --- |
| `orders` | Yes | `*` | `router.refresh()` in `Board` |
| `user_notifications` | Yes | `*` / `INSERT` | Top-bar inbox; mention popup |

Enable Realtime for `orders` and `user_notifications` in Supabase Dashboard → Database → Replication.

## Authentication

### Supabase Auth

- Email/password sign-up and login (`app/(auth)/login`, `signup`).
- Session stored in cookies via `@supabase/ssr` (`lib/supabase/server.ts`, `client.ts`).

### Session refresh

`lib/supabase/middleware.ts` exports `updateSession()` — refreshes auth cookies and redirects unauthenticated users away from protected paths.

`proxy.ts` at repo root calls `updateSession()` and exports `config` with the Next.js matcher (Next.js 16 convention — not `middleware.ts`). Auth is also enforced in:

- `app/(app)/layout.tsx` → `getTenantContext()` or redirect `/onboarding`
- `app/page.tsx` → redirect `/login` or `/board`
- Each API route → `getTenantContext()` → 401 if missing

### Team invites

1. Admin: `POST /api/team/invite` with email + role.
2. `supabase.auth.admin.generateLink({ type: "invite" })` + Instantly email.
3. Invitee sets password, logs in, joins tenant via `memberships` insert on accept flow.

### Roles

Defined in `lib/types.ts` → `MemberRole`. Permissions enforced in API routes (e.g. only `admin` can invite, delete orders, manage automations).

## Multi-tenancy

### Data isolation

- `tenant_id` on all tenant-scoped tables.
- RLS policies call `is_tenant_member(tenant_id)` for SELECT/INSERT/UPDATE/DELETE.
- Admin-only operations use `is_tenant_admin(tenant_id)`.

### Tenant selection

- Cookie `ppm_tenant` holds active tenant UUID.
- `getTenantContext()` reads cookie, validates membership, returns `{ tenant, role, memberships, email }`.
- `POST /api/tenant/switch` updates cookie when user has multiple tenants.

### Public (unauthenticated) access

- `/respond/[token]`, `/approve/[token]` — RPC functions with `security definer` validate token.
- `/die/[token]` — die manufacturer quote/order portal; `/api/die/[token]/quote` and `/api/die/[token]/file`.
- `/api/notifications/respond`, `/api/notifications/asset` — service role after token check.

## Storage

| Bucket | Public? | Path pattern | Purpose |
| --- | --- | --- | --- |
| `order-assets` | No | `{tenant_id}/{order_id}/...` or `.../sku-{skuKey}/...` | Artwork, customer reply uploads |
| `column-images` | Yes | `{tenant_id}/{column_id}/...` | Column header images |

Signed URLs generated server-side for staff and token-gated download for customers (`/api/notifications/asset`).

## API routes (summary)

Full reference: [API routes](#api-routes).

| Area | Routes |
| --- | --- |
| Orders | `GET/POST /api/orders`, `PATCH/DELETE /api/orders/[id]`, `POST .../move` |
| Assets | `POST /api/assets`, `DELETE /api/assets/[id]` |
| Notifications | `POST /api/notifications/send`, `respond`, `asset`, `comment` |
| Customers | `GET /api/customers` (403), `POST .../link` |
| Automations | `GET/POST /api/automations`, `PATCH/DELETE .../[id]` |
| Notification rules | `GET/POST /api/notification-rules`, `PATCH/DELETE .../[id]` |
| Button automations | `GET/POST /api/button-automations`, `PATCH/DELETE .../[id]`, `POST .../reorder` |
| Fast action buttons | `GET/POST /api/fast-action-buttons`, `PATCH/DELETE .../[id]`, `POST .../[id]/trigger` |
| Columns | `GET/POST /api/columns`, `PATCH/DELETE .../[id]`, `POST .../reorder` |
| Custom fields | `GET/POST /api/fields`, `PATCH/DELETE .../[id]` |
| Analytics | `GET /api/analytics` |
| Time reports | `GET /api/time-entries/report?kind=designer\|prepress\|production` — Designer hours; Pre-press hours + Prepress→Production handoff; Production job counts/dwell |
| Payroll rates | `GET/PATCH /api/settings/payroll-rates` (admin) — `tenants.payroll_rates` JSON map `{ [userId]: ratePerHour }` |
| Team | `GET /api/team`, `POST .../invite`, `PATCH/DELETE .../[id]` |
| Tenant | `POST /api/tenant/switch`, `POST /api/onboarding` |
| Auth | `POST /api/auth/signout` |
| Die library | **+ Add Die** popup on `/die-order` (`components/die/die-form-modal.tsx`) opens with the next Template ID and its QR code already shown at the top (`GET /api/dies/next-code`; if someone saves a die first, this one gets the following number). Die type buttons have icons, Shape is a dropdown with an icon per option, Rounded corner / Perforation are checkboxes. The popup also takes a **Die PDF** (PDF only, 50 MB; `POST /api/dies/[id]/file`, opened with `GET …/file`, stored at `order-assets/<tenant>/dies/<die>/`), a **Die manufacturer** and a **Required date**. **Save draft** saves the die only (table shows a "Draft" tag until a request is sent); **Send** saves it, uploads the PDF and creates the quote request (`POST /api/die-requests` with `dieId`), which always carries the die PDF. Migration `0095_die_pdf_manufacturer.sql` adds `pdf_path / pdf_name / pdf_size / manufacturer_id` on `dies`. It saves to `public.dies` (migration `0093_dies.sql`): Die name, Die type (Label / Paper / Box / Other), Order (optional, typed like the board number; fills blank name and L/W/H from the card), Pacdora template name, Pacdora link (http/https only), **Template ID** made by the app per shop (`DIE-00001`, never reused, retried on a clash) with a QR code (`GET /api/dies/[id]/qr`, `?download=1` for the PNG), L × W × H (in), Shape (Square / Round / Custom), Rounded corner and Perforation (yes/no). `GET/POST /api/dies`, `PATCH /api/dies/[id]` (Template ID never changes), `DELETE /api/dies/[id]` ("Delete die" in the edit popup, with a confirm step). Delete hides the die (`deleted_at`, migration `0094_dies_deleted_at.sql`) so its Template ID / printed QR is never given to a new die; quote requests sent for it are kept. Before 0094 the row is removed instead, which can free the newest code for reuse. The table on the page lists every die with search; **Request quote** on a row opens the manufacturer request popup (`die-request-modal.tsx`) pre-filled from the die (L→Width X, W→Height Y, H→Depth Z) and saves `die_requests.die_id`, so request cards show the die's Template ID. Until 0093 is applied the page shows a migration note and requests still send without the die link. |
| Die reorder | **Reorder** (↻ in the Dies table, button on the die page) opens a popup (`components/die/die-request-modal.tsx`): order *, required date *, manufacturer (the die's own by default), size, own date, comment, files. **Review reorder** shows a "Send this reorder?" summary; **Yes, send reorder** emails + texts the manufacturer (`POST /api/die-requests` with `dieId`, die PDF attached), stamps the die's Ordered date and logs "Reordered". The die stays on the Dies tab; the request is on Requests (cancel there until confirmed). A past order due date is never auto-filled. |
| Die manufacturer reminders | A request still **Waiting** (manufacturer hasn't priced it) gets an automatic email + text nudge with the same quote link: first after **2 days**, then every 2 days, **3 at most** (`DIE_REMINDER` / `dieReminderDue` in `lib/die-request.ts`). Cron `GET /api/cron/die-request-reminders` (Bearer `CRON_SECRET`), weekdays 16:00 UTC in `vercel.json`. **Remind now** on a Waiting request card sends one immediately (`POST /api/die-requests/[id]/remind`). Both go through `sendDieReminder` (`lib/die-request-send.server.ts`), which claims the reminder first so they can't double-send; subject / SMS start with "Reminder:". Cards show "Reminded 2× · last Nov 7"; die history shows "Reminder sent to <manufacturer>". Migration `0098_die_request_reminders.sql` (`reminder_count`, `last_reminder_at`, `reminded` event kind). |
| Die safeguards | **Deleted dies** (`deleted_at`) are read-only: the die page (e.g. an old QR label) shows a red "deleted" banner with no Use / Status / Reorder / Edit, and the server refuses use, edits, status, PDF and new requests for them. **Confirm** (`/api/die-requests/[id]/confirm`) only moves `quoted → ordered` once (double clicks / two people get "Final request was already sent.") and refuses if the manufacturer re-quoted after the staff member looked (client sends the `quoted_at` it showed). **Manufacturer quote** only saves while the request is `sent` / `quoted`. **Cancel request** (`POST /api/die-requests/[id]/cancel`, Waiting / Quoted only) removes the request; a new die that was only on order is deleted with it, a library die gets a history note. **Moving a request to another manufacturer** gives it a new link, clears the old quote and emails / texts the new manufacturer (`lib/die-request-send.server.ts`). **Send order failing** keeps the popup open with the die saved; Send again retries the order on the same die (no duplicate Template ID). QR image and die PDF open for any signed-in staff member. Migrations `0096` and `20261105225910_die_shop_status.sql` now work in either order. |
| Die table columns | Dies table: Die (code, type, name) · Status · **Customer** (from the die's order) · **Manufacturer** (`dies.manufacturer_id` → `die_manufacturers.full_name`) · **Location** (shelf / bin, `dies.location`, migration `0097_die_location.sql`, set in the Add / Edit die popup; before 0097 the rest saves without it) · Order · Size & shape · Files · Ordered · Uses · Last used / with. A column with no data in any row is hidden, empty cells stay blank, and narrow screens hide less-used columns. Search also matches manufacturer and location; the die page shows Location in Details and "On the shelf · <location>". |
| Die manufacturers | Moved from Settings to the **Manufacturers** tab on `/die-order` (`components/die/die-manufacturers-manager.tsx`); `/settings/die-manufacturers` redirects to `/die-order?tab=manufacturers` and the Settings menu entry is gone. Admins, account managers and pre-production can add / edit / remove them (`/api/settings/die-manufacturers`, was admin-only). Fields: company, contact, email, phone, plus an optional **second contact** (name / email / phone, migration `0088_die_manufacturer_contact_2.sql`; until it runs the rest saves and a note says so), and a free-text **Comment** (internal notes, shown under the contacts, never sent to the manufacturer; migration `0104_die_manufacturer_comment.sql`, same save-the-rest fallback). Every contact gets the die order email and text. The page search also filters manufacturers. |
| Die usage & history | Migration `0096_die_usage_history.sql`. **+ Add Die** first asks **Add a die** (we have it → Dies tab, with **Max uses**) or **Order a new die** (manufacturer, required date, own date → **Send order**; the die gets `on_order = true` and stays on the Requests tab until its request is marked **Die received**, then joins Dies). Status is **Working / Out of order** (old "problem" rows become out_of_order); any signed-in staff member can change it, Reorder/edit stay with Die Order roles. **Use die** opens a popup: pick the **order number** (its **total qty** fills in, same rule as the scan page; `totalQty` from `GET /api/die-requests/orders`, which any signed-in staff member can search) and **Uses to add** (− / + or type, default 1); it shows "Uses: 12 → 15 of 500" and turns into **Use anyway** past the max. History records the order number, qty and uses added. **Return die** is instant. API: `POST /api/dies/[id]/use` `{ action, uses, order_id, qty }` (any signed-in staff): Use needs a Working die nobody has, adds one use (`use_count`, `last_used_at`, `checked_out_by/_name/_at`), warns at 90% of `max_uses` and asks to confirm past it; Return clears who has it. Each die has a page **/dies/DIE-00001** (`app/(app)/dies/[code]`): usage, Use/Return, printable QR label, details, and **History** (All / Usage / Orders) from `die_events` (added, ordered, received, used, returned, status, reorder, edited, deleted; who + when) plus each quote request's sent / priced / confirmed / received dates. Die QR codes now encode that page's URL; scanning or typing a die code in the Die Order search + Enter opens it. |
| Die dates | Required dates (new request, edited request, Add Die "Send") and the manufacturer's confirmed due date must be **today or later** in shop time (`dieTodayYmd` / `isDieDatePast` in `lib/die-request.ts`, America/Los_Angeles). Calendars grey out earlier days (`RequiredDatePicker` `minDate`); the API refuses past dates with "Pick today or a later date." Editing an older request without changing its date is still allowed. If a request without "own date" already has a past required date, the manufacturer is told to contact the shop. |
| Die orders | `POST /api/die-requests`, `PATCH /api/die-requests/[id]`, `POST /api/die-requests/[id]/confirm`, `GET /api/die-requests/quoted-count`, public `POST /api/die/[token]/quote` (**price must be > 0**). The public manufacturer page starts with a complete **Requested die information** table: order, product, die name/type, Template ID, X/Y/Z size, shape, rounded corner, perforation, Pacdora details, required-date rule, comment, and downloadable PDF/files. Linked die PDFs are included for older requests when available. Board cards show Die requested / Die manuf. waiting / Die ordered - DD.MM / Die received - DD.MM. **Die received**: on an ordered request, "Mark die received" (`POST /api/die-requests/[id]/received`, body `{ undo?: true }`, nothing is sent) sets status `received` + `received_at` / `received_by` (migration `0092_die_request_received.sql`). A received die never shows the overdue / due-soon alarms, can no longer be edited or re-quoted, and the manufacturer link shows "Die received". With several dies on one order the board shows the one still in progress; "Die received" only once all arrived. Undo puts it back to ordered. Die Order form clears required date after send and attached files when switching orders. Branded emails (`buildBrandedEmailLayout`) use one centered table so Yahoo Mail does not add a large gap under the header. |
| CRM export | `GET /api/export/board-columns` (webhook secret) |

## Legacy approval system

Parallel to `job_notifications`:

- Table `approvals` with `/approve/[token]` page.
- `createApprovalForOrder()` in `lib/automation.ts` sends legacy approval emails.
- **Current board flow uses `job_notifications` only**; legacy path remains for older data / RPC `get_approval_by_token`.

## Key source files

| Concern | File |
| --- | --- |
| Tenant context | `lib/auth.ts` |
| Order CRUD + move | `lib/orders.ts`, `app/api/orders/*` |
| Notifications | `lib/notifications.ts` |
| Automations | `lib/automation.ts` |
| Notification rules (auto email/SMS on move) | `lib/notification-rules.ts`, `lib/fire-notification-rules.ts` |
| Button automations | `lib/button-automations.ts`, `lib/button-automations.server.ts` |
| Fast action buttons | `lib/fast-action-buttons.ts`, `lib/fast-action-buttons.server.ts` |
| Drop permissions | `lib/permissions.ts`, `lib/columns.ts` |
| Column visibility | `lib/check-visibility.ts` |
| Email / SMS | `lib/email.ts`, `lib/sms.ts` |
| Board + DnD | `components/board/board.tsx` |
| Types | `lib/types.ts` |

---

## Database

**Last updated: June 23, 2026**

Source of truth: `supabase/migrations/` (applied via `supabase db push`) and `supabase/setup.sql` (full manual bootstrap). Some columns exist only in `setup.sql` — see [Known schema drift](#known-schema-drift).

## Enums

| Enum | Values |
| --- | --- |
| `member_role` | `admin`, `member` (+ extended roles in app types; may need manual SQL — see KNOWN_ISSUES) |
| `column_kind` | `normal`, `exception`, `approval`, `done` |
| `order_priority` | `low`, `normal`, `high`, `urgent` |
| `custom_field_type` | `text`, `number`, `select`, `date`, `checkbox` |
| `approval_status` | `pending`, `approved`, `rejected` |
| `automation_trigger` | `on_enter_column`, `on_approval_result` |
| `notification_type` | `missing_info`, `customer_approval` |
| `notification_channel` | `email`, `sms`, `none`, `manual` |
| `notification_status` | `pending`, `sent`, `responded`, `expired` |

## Tables

### `tenants`

**Purpose:** One row per print house / workspace.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Tenant ID |
| `name` | `text` | Display name |
| `slug` | `text` UNIQUE | URL-safe identifier |
| `created_at` | `timestamptz` | Created timestamp |

**FKs:** None (root entity).

**RLS:** Members can SELECT; admins can UPDATE.

**Example:**

```json
{
  "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "name": "Bazaar Printing",
  "slug": "bazaar-printing",
  "created_at": "2026-01-15T10:00:00Z"
}
```

---

### `profiles`

**Purpose:** App profile for each `auth.users` row (display name, avatar).

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Same as `auth.users.id` |
| `full_name` | `text` | Display name |
| `avatar_url` | `text` | Optional avatar URL |
| `created_at` | `timestamptz` | Created timestamp |

**FKs:** `id` → `auth.users(id)` ON DELETE CASCADE.

**RLS:** SELECT self or teammates; UPDATE/INSERT self only.

---

### `memberships`

**Purpose:** Links users to tenants with a role. *(Prompt alias: team membership table.)*

| Column | Type | Description |
| --- | --- | --- |
| `user_id` | `uuid` PK (composite) | User |
| `tenant_id` | `uuid` PK (composite) | Tenant |
| `role` | `member_role` | `admin` or `member` (app may use extended roles) |
| `outsourced` | `boolean` | External / outsourced teammate (migration `0102`) |
| `created_at` | `timestamptz` | Joined at |

**FKs:** `user_id` → `auth.users`; `tenant_id` → `tenants`.

**RLS:** Members SELECT; admins ALL.

**Example:**

```json
{
  "user_id": "user-uuid",
  "tenant_id": "tenant-uuid",
  "role": "admin",
  "created_at": "2026-01-15T10:01:00Z"
}
```

---

### `board_columns`

**Purpose:** Kanban pipeline stages. *(No separate `boards` table — one board per tenant.)*

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Column ID |
| `tenant_id` | `uuid` | Owning tenant |
| `name` | `text` | Column label |
| `position` | `int` | Sort order (left → right) |
| `kind` | `column_kind` | `exception` → missing-info popup; `approval` → approval popup |
| `color` | `text` | Optional hex color (migration `0004`) |
| `image_url` | `text` | Optional header image URL |
| `drop_in_roles` | `member_role[]` | Who may drop cards **into** column (`setup.sql` only) |
| `drop_out_roles` | `member_role[]` | Who may drag cards **out** (`setup.sql` only) |
| `created_at` | `timestamptz` | Created timestamp |

**FKs:** `tenant_id` → `tenants`.

**RLS:** Members SELECT; admins ALL.

**Example:**

```json
{
  "id": "col-uuid",
  "tenant_id": "tenant-uuid",
  "name": "Missing Info",
  "position": 2,
  "kind": "exception",
  "color": "#f59e0b",
  "image_url": null
}
```

---

### `orders`

**Purpose:** Print jobs / Kanban cards. *(Prompt alias: `jobs`.)*

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Order ID |
| `tenant_id` | `uuid` | Tenant |
| `column_id` | `uuid` | Current column |
| `customer_id` | `uuid` | Linked customer (nullable) |
| `title` | `text` | Order title / number |
| `description` | `text` | Free text |
| `specs` | `jsonb` | Structured data (SKUs in `specs.skus[]`; re-sync bookkeeping `skus_inbound_fingerprint`, `skus_staff_edited_at`, `skus_staff_edited_by` — see `lib/sku-resync.ts`: CRM/website re-fires keep staff SKU edits unless the source changed its own SKU list; raw free-form SKU list text in `skus_text` — parser `lib/sku-paste.ts`, same rule as CRM/portal; Labels per roll in `spec_selections` QTY_PER_ROLL / QTY_PER_ROLL_MODE / MIN_LABELS_PER_ROLL / MAX_LABELS_PER_ROLL + matching `spec_display` rows, re-sync bookkeeping `roll_inbound_fingerprint`, `roll_staff_edited_at`, `roll_staff_edited_by` — see `lib/roll-options.ts`, same staff-edit-wins-until-source-changes rule; due-date re-sync bookkeeping `due_staff_edited_at`, `due_staff_edited_by` — see `lib/due-resync.ts`: a CRM/website/portal re-fire never clears an existing `due_date` and never replaces a staff-set one; due-date changes a re-fire does make are logged to activity) |
| `priority` | `order_priority` | Priority badge |
| `due_date` | `date` | Absolute due date (nullable until CRM materializes after-approval dues) |
| `position` | `double precision` | Sort within column |
| `created_by` | `uuid` | Creator user |
| `created_at` | `timestamptz` | Created |
| `updated_at` | `timestamptz` | Auto-updated on change |

**Due-date specs (CRM webhook):** relative / mode metadata is stored on `orders.specs` (not separate columns):

| Spec key | Meaning |
| --- | --- |
| `due_date_mode` | `"fixed"` \| `"after_approval"` |
| `due_processing_days` | Working days (Mon–Fri) when after approval |
| `due_anchor_at` | When CRM computed the calendar due |
| `due_date_label` | Human label for board/PDF |
| `due_date_status` | `"set"` \| `"pending_approval"` \| `"none"` |

**Mapping:** if `due_date` is set → use it for display; else if mode is `after_approval` → show “N working days after approval”. **Late / due-soon wait until approval** when mode is after-approval (kanban chip, list “Nd late”, Board health Late, Emergency past-due, and Late/Due-today filters), including a preview calendar date on a Waiting Approval card. On customer/staff approval, Workflow materializes `due_date = local_approval_day + N weekdays` (Mon–Fri), replacing a preview date that was never anchored. A later CRM webhook with a concrete `due_date` still overwrites. See `lib/due-date.ts` and [WEBHOOK.md](WEBHOOK.md).

**Website checkouts:** inbound `source: "website"` (or `web` / `webform`) cards use a **W** prefix on the board number (`W15082`, `W15082-1`). CRM `ORD-YYYY-####` cards stay numeric (`15082`). Search still matches `15082` and `W15082`.

**UI:** Create/edit order due control supports **Fixed date** or **Working days after approval** (default 5).

**CRM still required:** CRM should send `due_date_mode`, `due_processing_days`, `due_anchor_at`, `due_date_label`, `due_date_status`, and re-fire the webhook when an after-approval due materializes.

**FKs:** `tenant_id` → `tenants`; `column_id` → `board_columns`; `customer_id` → `customers`; `created_by` → `auth.users`.

**RLS:** Tenant members ALL.

**Example:**

```json
{
  "id": "order-uuid",
  "tenant_id": "tenant-uuid",
  "column_id": "col-uuid",
  "customer_id": "customer-uuid",
  "title": "PO-1042",
  "description": "Business cards",
  "specs": {
    "skus": [{ "id": "sku-1", "name": "4x6", "qty": 500 }],
    "due_date_mode": "after_approval",
    "due_processing_days": 5,
    "due_date_status": "pending_approval",
    "due_date_label": "5 working days after approval"
  },
  "priority": "normal",
  "due_date": null,
  "position": 2000,
  "created_by": "user-uuid",
  "created_at": "2026-06-01T09:00:00Z",
  "updated_at": "2026-06-01T09:00:00Z"
}
```

---

### `customers`

**Purpose:** Customer directory; auto-upserted from order custom fields.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Customer ID |
| `tenant_id` | `uuid` | Tenant |
| `name` | `text` | Customer name |
| `email` | `text` | Email (unique per tenant when set) |
| `phone` | `text` | Phone (unique per tenant when set) |
| `company` | `text` | Company name |
| `preferred_channel` | `text` | Default notify channel for every customer notification (`sms` / `email` / `both`; `both` needs migration `20261020000000_customer_preferred_channel_both.sql`). All send panels/popups pre-select it; saved only via explicit "Save … as default" (card customer dropdown, send panels, the Customers page in the left menu). There is no tenant-wide default setting — a customer who never chose gets SMS (DB default). Batch re-request of stale requests also uses the saved default. |
| `preferred_channel_set_at` | `timestamptz` | When staff last saved the default on purpose (NULL = DB default, never chosen). Automatic shipped / picked-up / stage-rule messages honor the default only when it was chosen (or is email/both). |
| `default_priority_score` | `int` | Default board priority 1–5 |
| `crm_customer_id` | `text` | Bazaar CRM customer id (migration `0101`); stamped from webhooks |
| `created_at` | `timestamptz` | Created |
| `updated_at` | `timestamptz` | Auto-updated (migration `0012`) |

**FKs:** `tenant_id` → `tenants`.

**RLS:** Tenant members ALL.

---

### `customer_contacts`

**Purpose:** Additional people at the same company who can receive missing-info and approval requests. The `customers` row stays the primary contact.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Contact ID |
| `tenant_id` | `uuid` | Tenant |
| `customer_id` | `uuid` | Parent customer (company) |
| `name` | `text` | Display name |
| `email` | `text` | Optional email |
| `phone` | `text` | Optional mobile |
| `created_at` | `timestamptz` | Created |
| `updated_at` | `timestamptz` | Auto-updated |

**FKs:** `tenant_id` → `tenants`; `customer_id` → `customers` (cascade).

**RLS:** Tenant members ALL.

---

### `custom_fields`

**Purpose:** Tenant-defined field definitions for orders.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Field ID |
| `tenant_id` | `uuid` | Tenant |
| `name` | `text` | Label (e.g. "Customer Contact") |
| `field_type` | `custom_field_type` | Input type |
| `options` | `jsonb` | Select options array |
| `position` | `int` | Form order |
| `required` | `boolean` | Required on create (migration `0005`) |
| `created_at` | `timestamptz` | Created |

**FKs:** `tenant_id` → `tenants`.

**RLS:** Members SELECT; admins ALL.

---

### `custom_field_values`

**Purpose:** Per-order values for custom fields.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Row ID |
| `order_id` | `uuid` | Order |
| `custom_field_id` | `uuid` | Field definition |
| `value` | `jsonb` | Stored value |

**FKs:** `order_id` → `orders`; `custom_field_id` → `custom_fields`. UNIQUE (`order_id`, `custom_field_id`).

**RLS:** Members of the order's tenant ALL.

---

### `assets`

**Purpose:** File metadata for order artwork and customer uploads. *(Prompt alias: `attachments`.)*

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Asset ID |
| `tenant_id` | `uuid` | Tenant |
| `order_id` | `uuid` | Parent order |
| `sku_key` | `text` | Links to `specs.skus[].id` (`setup.sql` only — not in migrations) |
| `notification_id` | `uuid` | Customer reply upload link (nullable) |
| `file_name` | `text` | Original filename |
| `storage_path` | `text` | Path in `order-assets` bucket |
| `mime_type` | `text` | MIME type |
| `size` | `bigint` | Bytes |
| `uploaded_by` | `uuid` | Uploader (null for customer) |
| `created_at` | `timestamptz` | Uploaded at |

**FKs:** `tenant_id` → `tenants`; `order_id` → `orders`; `notification_id` → `job_notifications`.

**RLS:** Tenant members ALL.

**Storage path:** `{tenant_id}/{order_id}/{filename}` or `{tenant_id}/{order_id}/sku-{skuKey}/{filename}`.

---

### `job_notifications`

**Purpose:** Customer missing-info and approval notifications with tokenized links.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Notification ID |
| `tenant_id` | `uuid` | Tenant |
| `order_id` | `uuid` | Order |
| `type` | `notification_type` | `missing_info` or `customer_approval` |
| `channel` | `notification_channel` | How it was sent |
| `token` | `uuid` UNIQUE | Public URL token |
| `token_expires_at` | `timestamptz` | Optional expiry |
| `status` | `notification_status` | Lifecycle state |
| `staff_note` | `text` | Note from operator when sending |
| `customer_response` | `text` | `approved`, `changes_requested`, `info_submitted` |
| `customer_note` | `text` | Customer free text |
| `responded_at` | `timestamptz` | When customer responded |
| `created_by` | `uuid` | Staff sender |
| `created_at` | `timestamptz` | Created |

**FKs:** `tenant_id` → `tenants`; `order_id` → `orders`.

**RLS:** Tenant members ALL. Public read via RPC `get_notification_by_token`.

---

### `approvals` (legacy)

**Purpose:** Older customer approval flow (`/approve/[token]`). Main board uses `job_notifications`.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Approval ID |
| `tenant_id` | `uuid` | Tenant |
| `order_id` | `uuid` | Order |
| `status` | `approval_status` | `pending`, `approved`, `rejected` |
| `token` | `uuid` UNIQUE | Public token |
| `customer_email` | `text` | Email used |
| `comment` | `text` | Customer comment |
| `decided_at` | `timestamptz` | Decision time |
| `created_at` | `timestamptz` | Created |

**RLS:** Tenant members ALL. Public via `get_approval_by_token` RPC.

---

### `automation_rules`

**Purpose:** Column moves and notification triggers. *(No separate `automation_settings` table — config in `config` jsonb.)*

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Rule ID |
| `tenant_id` | `uuid` | Tenant |
| `trigger` | `automation_trigger` | When rule runs |
| `from_column` | `uuid` | Source column (nullable) |
| `to_column` | `uuid` | Target column (nullable) |
| `config` | `jsonb` | e.g. `{ "action": "notify", "notify_type": "missing_info" }` or `{ "result": "approved" }` |
| `enabled` | `boolean` | Active flag |
| `created_at` | `timestamptz` | Created |

**FKs:** `tenant_id` → `tenants`; column FKs → `board_columns`.

**RLS:** Members SELECT; admins ALL.

---

### `activity_log`

**Purpose:** Audit trail per order. *(Prompt alias: `job_history`.)*

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Log entry ID |
| `tenant_id` | `uuid` | Tenant |
| `order_id` | `uuid` | Order (nullable) |
| `actor` | `uuid` | User who acted (null = customer/system) |
| `action` | `text` | e.g. `moved`, `notification_sent`, `rejected` |
| `metadata` | `jsonb` | Extra context |
| `created_at` | `timestamptz` | When |

**FKs:** `tenant_id` → `tenants`; `order_id` → `orders`; `actor` → `auth.users`.

**RLS:** Tenant members SELECT; members INSERT; admins DELETE.

---

### `notification_rules`

**Purpose:** Automated email/SMS messages fired whenever an order card moves into a configured column. Set up in Settings → Button Automation → Notification Rules.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Rule ID |
| `tenant_id` | `uuid` | Tenant |
| `name` | `text` | Human-readable rule name |
| `trigger` | `text` | `on_enter_column` or `on_job_created` |
| `column_id` | `uuid` nullable | Target column (null = fire on any column entry) |
| `send_email` | `boolean` | Send email? |
| `send_sms` | `boolean` | Send SMS? |
| `recipient` | `text` | `customer`, `staff`, or `both` |
| `email_subject` | `text` | Handlebars template for subject |
| `email_body` | `text` | Handlebars template for body |
| `sms_body` | `text` | Handlebars template for SMS |
| `sms_to_phone` | `text` | Fixed phone number override (empty = use customer/staff phone from order) |
| `enabled` | `boolean` | Active flag |
| `position` | `integer` | Display/execution order |
| `created_at` | `timestamptz` | Created |

**Template variables:** `{{order_number}}`, `{{customer_name}}`, `{{column_name}}`, `{{due_date}}`, `{{product}}`, `{{tenant_name}}`.

**FKs:** `tenant_id` → `tenants`; `column_id` → `board_columns`.

**RLS:** Members SELECT; admins ALL.

**Fire path:** `POST /api/orders/move` → `fireNotificationRules()` in `lib/fire-notification-rules.ts` (async, non-blocking).

---

### `button_automations`

**Purpose:** Fast-action buttons visible on job cards, triggering PDF generation, column moves, notifications, or custom webhooks.

| Column | Type | Description |
| --- | --- | --- |
| `id` | `uuid` PK | Button ID |
| `tenant_id` | `uuid` | Tenant |
| `name` | `text` | Button label |
| `action_type` | `text` | e.g. `pdf`, `move`, `notify`, `webhook` |
| `config` | `jsonb` | Action-specific config |
| `enabled` | `boolean` | Active flag |
| `position` | `integer` | Display order |
| `created_at` | `timestamptz` | Created |

**FKs:** `tenant_id` → `tenants`.

**RLS:** Members SELECT; admins ALL.

**Fire path:** `POST /api/fast-action-buttons/[id]/trigger` → server action.

---

## Tables NOT in this project

| Prompt name | Status |
| --- | --- |
| `boards` | Not used — columns are tenant-scoped |
| `jobs` | Use `orders` |
| `attachments` | Use `assets` |
| `job_history` | Use `activity_log` |
| `comments` | Not implemented |
| `automation_settings` | Stored in `automation_rules.config` |

## SQL helper functions

| Function | Purpose |
| --- | --- |
| `is_tenant_member(uuid)` | RLS membership check |
| `is_tenant_admin(uuid)` | Admin check |
| `create_tenant(name, slug)` | Onboarding: tenant + default columns + automations |
| `get_notification_by_token(uuid)` | Public notification + order data for `/respond` |
| `get_approval_by_token(uuid)` | Public approval + order data for `/approve` |
| `handle_new_user()` | Trigger: create `profiles` on signup |

## Storage buckets

| Bucket | Public | RLS |
| --- | --- | --- |
| `order-assets` | No | Tenant member via path prefix |
| `column-images` | Yes | Member insert/delete |

## Migrations list

| File | Contents |
| --- | --- |
| `0001_schema.sql` | Core tables |
| `0002_functions.sql` | Helpers, `create_tenant`, approval RPCs |
| `0003_rls.sql` | RLS policies |
| `0004_board_columns_meta.sql` | Column color/image, `column-images` bucket |
| `0005_custom_field_required.sql` | `custom_fields.required` |
| `0006_job_notifications.sql` | `job_notifications`, asset link |
| `0007_customers_unique.sql` | Unique email/phone per tenant |
| `0008_notification_rpc_fields.sql` | Extended RPC fields |
| `0009_notification_channel_manual.sql` | `manual` channel enum |
| `0011_respond_order_assets.sql` | `order_id`, `order_fields` in token RPCs |
| `0012_customers_updated_at.sql` | `customers.updated_at` + trigger |
| `0013_*` – `0022_*` | Various incremental changes (see file headers) |
| `0023_notification_rules.sql` | `notification_rules` table + RLS |
| `0024_fast_action_buttons.sql` | `button_automations` table + RLS |
| `0025_column_visibility.sql` | Column visibility fields (`visible_to_roles`, etc.) on `board_columns` |
| `0026_role_or_individual_picker.sql` | Support tables/columns for role-or-individual targeting |
| `0027_notification_rule_trigger.sql` | `trigger` column on `notification_rules` |
| `0028_notification_rule_sms_phone.sql` | `sms_to_phone` column on `notification_rules` |
| `0084_die_requests.sql` | `die_requests` (`sent` / `quoted`) |
| `0085_die_manufacturers.sql` | Manufacturers + `manufacturer_id` on requests |
| `0086_die_manufacturer_contact_name.sql` | `contact_name` |
| `0087_die_request_files.sql` | `files` jsonb |
| `0088_die_manufacturer_contact_2.sql` | Second contact |
| `0104_die_manufacturer_comment.sql` | Comment on each die manufacturer |
| `0089_die_request_ordered.sql` | Status `ordered` + `ordered_at` |
| `0090_die_allow_own_date.sql` | Manufacturer may offer own due date |
| `0101_customers_crm_customer_id.sql` | `customers.crm_customer_id` + backfill from order specs |
| `0102_memberships_outsourced.sql` | `memberships.outsourced` (team Outsource checkbox) |
| `20260923000000_customer_contacts.sql` | Extra company contacts for review/approval notify |
| `20260910000000_fix_search_path_and_security_definer_views.sql` | Pin `search_path = ''` on token/tenant RPCs; `security_invoker` on dashboard views |
| `20261001000000_prepress_single_running_guard.sql` | One running Prepress timer per user (partial unique index) |
| `20261001010000_payroll_rates.sql` | `tenants.payroll_rates` JSONB (Designer Payroll hourly rates) |

**Note:** There is no `0010_*.sql` in the repo. `sku_key`, `drop_in_roles`, and extended `member_role` values are in `setup.sql` only.

## Known schema drift

If `sku_key` or `drop_in_roles` errors appear at runtime, apply the relevant sections from `supabase/setup.sql` manually and reload the PostgREST schema cache in Supabase Dashboard.

---

## API routes

**Last updated: June 23, 2026**

All authenticated routes require a valid Supabase session and active tenant (`getTenantContext()`). Missing session → **401**. Wrong tenant / not found → **404** or **403** as noted.

Base URL: `{NEXT_PUBLIC_APP_URL}/api`

---

## CRM / Integrations export

### `GET /api/export/board-columns`

Pull every active board card with its current column (for CRM sync).

| | |
| --- | --- |
| **Auth** | Same secret as inbound webhook: header `x-webhook-secret` (preferred) or query `?secret=` |
| **Query** | `limit` (default 2000, max 5000), `offset` (default 0) |
| **Response** | `{ tenant_id, tenant_name, exported_at, count, total, limit, offset, next_offset, columns[], orders[] }` |
| **Order fields** | `order_id`, `order_number`, `title`, `column_id`, `column_name`, `column_position`, `card_position`, `updated_at`, `created_at` |
| **Errors** | 401 missing/invalid secret; 500 load failure |

Copy the URL from **Settings → Integrations → Board export (CRM pull)**.

### `GET /api/export/order-card`

Full card details for specific cards (companion to `board-columns`, which only lists cards). Used by Pulse's `sync-workflow-board` to fill the prepress job ticket.

| | |
| --- | --- |
| **Auth** | Same as `board-columns`: header `x-webhook-secret` (preferred) or `?secret=`. Scoped to the secret's tenant. |
| **Query** | `order_ids` — comma-separated `order_id` UUIDs from `board-columns` (required, max 25) |
| **Response** | `{ cards[], missing[] }` — `missing` lists ids not found for this tenant |
| **Card fields** | `order_id`, `order_number`, `column_name`, `customer_name`, `owner`, `designer`, `priority`, `tag`, `due_date`, `due_date_display`, `production_date`, `application_enabled`, `total_qty`, `product`, `die`, `artwork_link`, `design_task`, `spec_rows[]` (`{label, value}` for every filled card field — Category, Product, Materials, Width, Height, Finishing, Sides, Roll Direction, …), `skus[]` (`{index, name, qty, image_links[]}`) |
| **Never included** | Customer email / phone / contact and any pricing (`lib/order-card-export.ts` strips them) |
| **Notes** | `image_links` are signed storage URLs and expire — re-read on each sync. Additive: `board-columns` is unchanged. |
| **Errors** | 400 missing/invalid/too many `order_ids`; 401 missing/invalid secret |

---

### `POST /api/export/move-card`

Pulse moves a card. Body `{ order_id, to_column, note?, reprint? }`, same secret header. Allowed: Prepress ⇄ In Production, Prepress → Hold (`note` goes to Internal notes), In Production / Outsource → Production Completed, and **Reprint**: with `reprint: { text, author }` a card in any column goes back to Prepress, gets the Reprint tag (`specs.reprint`) and a `Reprint: <text>` Production note, and logs `reprint_requested` — the same result as the board's Reprint Fast button. Anything else: 403 / 409.

## Orders

### `POST /api/orders`

Create a new order.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | `{ title, description?, columnId?, priority?, dueDate?, specs?, customFieldValues?: [{ customFieldId, value }] }` |
| **Response** | `{ order }` |
| **Errors** | 400 missing title / invalid due date / invalid column; 401 |

### `GET /api/orders/[id]`

Full order detail: order, custom field values, assets, notifications, activity.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Response** | `{ order, customFields, fieldValues, assets, notifications, activity }` |
| **Errors** | 404 |

### `POST /api/orders/[id]/hold-reason`

After a card is dropped on a Hold column, the board asks why. The reason is appended to **Internal notes** (author + datetime) and logged as `hold_reason` activity.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | `{ reason, columnName? }` |
| **Response** | `{ ok: true }` |
| **Errors** | 400 missing reason; 401; 404 |

### `GET /api/orders/[id]/final-artwork`

Staff preview of PDFs: **Final production** first, then the **Designer folder** (and its non-Final subfolders) if Final has no PDF. Bytes are streamed with the Drive **service account** — never an embedded Google Drive preview (that uses a different Google login and often shows “You need access”).

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Query** | Omit `fileId` to list `{ files: [{ fileId, fileName }] }`. Pass `fileId` to stream the PDF. |
| **Errors** | 401; 403 file not in the staff artwork set; 404; 413 too large to preview |

### `GET /api/orders/[id]/gdrive-status`

Whether Drive folders for this order have files.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Response** | `{ hasFiles, hasDesignerFiles, hasPdf, hasFinalPdf, designerUrl, finalUrl }` |
| **Notes** | `hasFiles` / `hasFinalPdf` = files **directly in the Final production folder** only. An empty Final folder stays empty even if the designer/job folder still has a PDF. `hasPdf` is true if Final **or** the Designer folder has a PDF (Artwork button). `hasDesignerFiles` = files in the Designer folder only. Opening Artwork or Request customer approval when Final has no PDF pops **No PDF file in production**. |

### `GET /api/orders/[id]/pdf-check`

Print-spec check on the newest PDF in **Final production** (Acrobat layers + Fast Web View). Downloads only the first 64KB.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Response** | `{ checked, hasLayers, isLinearized, valid, fileName }` |
| **Notes** | `checked: false` when there is no PDF, Drive is not configured, or the download failed (no false alarm). `valid` is true only when both flags pass. Board cards show a red **PDF** badge on the thumbnail when `checked && !valid`. |

### `PATCH /api/orders/[id]`

Update order fields, specs, custom values, customer link.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | Partial order + `customFieldValues`, `specs` |
| **Response** | `{ order }` |
| **Errors** | 400 validation; 404 |

Typical **Save changes** skips work when nothing relevant changed: no customer upsert if the order is already linked and custom fields are unchanged; no custom-field write; no designer profile lookup if `designer_id` is the same; no owner-role check if owner is unchanged; no SKU asset prune if SKU ids are unchanged. Custom-field validity, prior values, and the qty field lookup run in parallel. Activity log and in-app note notifications stay fire-and-forget.

### `DELETE /api/orders/[id]`

Delete order (admin only).

| | |
| --- | --- |
| **Auth** | Session + tenant, admin role |
| **Response** | `{ ok: true }` |
| **Errors** | 403; 404 |

### `POST /api/orders/move`

Move order to column + position; runs `onEnterColumn` automations.

| | |
| --- | --- |
| **Auth** | Session + tenant; column drop permissions checked |
| **Body** | `{ orderId, toColumnId, position }` |
| **Response** | `{ ok: true }` |
| **Errors** | 400 / 403 permission denied; 404 |

---

## Assets

### `POST /api/assets/upload`

Upload file to `order-assets` bucket; creates `assets` row.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | `multipart/form-data`: `file`, `orderId`, optional `skuKey` |
| **Response** | `{ asset }` |
| **Errors** | 400 / 404 |

### `GET /api/assets/[id]`

Redirect to signed download URL.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Response** | 302 redirect |
| **Errors** | 404 |

### `DELETE /api/assets/[id]`

Delete asset from storage + DB.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Response** | `{ ok: true }` |
| **Errors** | 404 |

---

## Notifications

### `POST /api/notifications/send`

Create notification, send email/SMS, return customer link.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | `{ orderId, type: "missing_info" \| "customer_approval", channel: "email" \| "sms" \| "manual" \| "none", staffNote?, toEmail?, toPhone?, ccEmails?, extraSmsPhones?, subject?, messageBody? }` |
| **Response** | `{ ok: true, channel, token, actionUrl }` |
| **Errors** | 400 send failure; 404 order |

Customer approval also rasterizes the Final PDF into per-layer preview images (stored under `approval-layer-previews/` in `order-assets`) and writes `approval-layer-previews/orders/{orderId}/latest.json` with the Drive file id, `modifiedTime`, and a `png` raster tag. Node rasterize reads pdf.js CMaps/fonts from `node_modules/pdfjs-dist/` via `process.cwd()` (not `require.resolve`, which Turbopack can return as a numeric module id). The Kanban **cardboard** picture uses the same Artwork plate as SEE LAYERS / large view (`ensurePrintProofJpeg`), not the Drive PDF thumbnail (white ink renders green). Job tickets print custom-field specs plus leftover cardboard `spec_display` rows (`appendUniqueSpecDisplayRows`). **Approval artwork is only the production Final PDF** (`lib/approval-proof-source.ts`): each page is one SKU; named print layers on that page are stacked on one proof with SEE LAYERS checkboxes. The default proof is a **PNG of print plates only** (Cut/dieline off), matching the staff Artwork PDF view — JPEG compositing was drawing false horizontal lines on flat color. Ticket screenshots and gallery uploads are not used. Pictures are generated when staff send approval, when a card enters **Waiting Approval**, when the board sees a newer Final PDF, and from `/api/notifications/final-artwork?prepare=1`. If the print PDF is replaced on Drive (same file overwritten or a new file), stored pictures and the cardboard main picture (`final-production.png` or `.jpg` with matching `mime_type` + `specs.card_image`) are rebuilt. `?prepare=1` returns stored pictures immediately, then rebuilds in the background when they already exist. If they are missing, that GET waits for rasterize (Vercel `after()` was dying before a large Final PDF finished, so the customer link stayed on “being prepared”). Proof listing restores trashed PDFs inside a live Final folder. `/respond` shows stored pictures immediately, then refreshes them if Drive has a newer PDF.

### `POST /api/notifications/save`

Save draft notification without sending (staff note only).

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | `{ orderId, type, staffNote? }` |
| **Response** | `{ notification }` |

### `POST /api/notifications/[id]/send`

Resend an existing notification.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | `{ channel, toEmail?, toPhone?, ccEmails?, extraSmsPhones?, ... }` |
| **Response** | `{ ok: true, actionUrl }` |

### `PATCH /api/notifications/[id]`

Update staff note on a notification.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | `{ staffNote }` |
| **Response** | `{ notification }` |

### `DELETE /api/notifications/[id]`

Delete a notification record.

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Response** | `{ ok: true }` |

### `POST /api/notifications/[id]/manual-approve`

Staff manually marks customer approval as approved (moves card).

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Body** | (empty) |
| **Response** | `{ ok: true }` |
| **Errors** | 400 if not `customer_approval` type |

### `POST /api/notifications/respond`

**Public** — customer submits response via token.

| | |
| --- | --- |
| **Auth** | None (token in body); uses service role server-side |
| **Body** | `{ token, response: "approved" \| "changes_requested" \| "info_submitted", note? }` |
| **Response** | `{ ok: true }` |
| **Errors** | 400 validation; 404 invalid token; 409 already responded; 410 expired |

### `POST /api/notifications/upload`

**Public** — customer uploads file for missing-info response.

| | |
| --- | --- |
| **Auth** | Token in form (`token` field) |
| **Body** | `multipart/form-data`: `file`, `token` |
| **Response** | `{ asset }` |
| **Errors** | 400 wrong type; 404 invalid token |

### `GET /api/notifications/asset`

**Public** — download asset gated by notification or approval token.

| | |
| --- | --- |
| **Auth** | Query `?token=...&id=...` (`type` optional: `asset`, `sku_image`, `final_pdf`, `layer_preview`) |
| **Response** | File stream / redirect |
| **Errors** | 403 / 404 |

`type=layer_preview` also needs `order`, `rev`, `page`, `layer` (`composite`, `base`, or an OCG id). These are small JPEG/PNGs built when staff request approval.

---

## Approvals (legacy)

### `POST /api/approvals/decide`

**Public** — legacy `/approve/[token]` decision.

| | |
| --- | --- |
| **Auth** | Token in body |
| **Body** | `{ token, decision: "approved" \| "rejected", comment? }` |
| **Response** | `{ ok: true }` |

---

## Columns

### `POST /api/columns`

Create column (admin).

| | |
| --- | --- |
| **Body** | `{ name, kind?, color? }` |
| **Response** | `{ column }` |

### `PATCH /api/columns/[id]`

Update column name, kind, color, drop roles.

### `DELETE /api/columns/[id]`

Delete column (must be empty).

### `POST /api/columns/reorder`

| | |
| --- | --- |
| **Body** | `{ columnIds: string[] }` |
| **Response** | `{ ok: true }` |

### `POST /api/columns/image`

Upload column header image to `column-images` bucket.

| | |
| --- | --- |
| **Body** | `multipart/form-data`: `file`, `columnId` |
| **Response** | `{ imageUrl }` |

---

## Custom fields

### `POST /api/custom-fields`

Create field definition (admin).

### `PATCH /api/custom-fields/[id]`

Update field.

### `DELETE /api/custom-fields/[id]`

Delete field.

### `POST /api/custom-fields/seed-defaults`

Seed default field set for tenant (admin).

---

## Automations

### `POST /api/automations`

Create automation rule (admin).

| | |
| --- | --- |
| **Body** | `{ trigger, fromColumn?, toColumn?, config, enabled? }` |

### `PATCH /api/automations/[id]`

Update rule.

### `DELETE /api/automations/[id]`

Delete rule.

---

## Notification rules

Admin-only. Manages `notification_rules` rows.

### `GET /api/notification-rules`

List all rules for active tenant (ordered by `position`).

| | |
| --- | --- |
| **Auth** | Session + tenant; admin required |
| **Response** | `{ rules: NotificationRule[], migrationPending: boolean }` |

`migrationPending: true` means the `notification_rules` table has not yet been created; UI shows a warning.

### `POST /api/notification-rules`

Create rule.

| | |
| --- | --- |
| **Body** | `{ name, trigger, column_id?, send_email, send_sms, recipient, email_subject, email_body, sms_body, sms_to_phone?, enabled? }` |
| **Response** | `{ rule: NotificationRule }` |
| **Errors** | 400 invalid fields; 503 migration pending |

### `PATCH /api/notification-rules/[id]`

Update rule (partial).

### `DELETE /api/notification-rules/[id]`

Delete rule.

---

## Fast action buttons

Admin-only. Manages `button_automations` rows.

### `GET /api/fast-action-buttons`

List all buttons for active tenant.

| | |
| --- | --- |
| **Response** | `{ buttons: ButtonAutomation[], migrationPending: boolean }` |

### `POST /api/fast-action-buttons`

Create button.

### `PATCH /api/fast-action-buttons/[id]`

Update button.

### `DELETE /api/fast-action-buttons/[id]`

Delete button.

### Reprint button (`fast_action_buttons.reprint`)

Migration `20261223000000_fast_action_reprint.sql`. In Settings → Button Automation, a Fast button with **Reprint button** ticked (e.g. "Reprint", shown in the columns after production, destination Prepress) opens `components/board/reprint-reason-popup.tsx` on the job ticket: "What was the problem?" (required, quick chips + text). `POST /api/fast-action-buttons/[id]/trigger` with `{ order_id, reason }` then sets the existing **Reprint** tag (`specs.reprint = true`), appends `Reprint: <problem>` to **Production notes** (`specs.production_notes`, author + time; also shown on the Scan page), logs `reprint_requested` ("Sent to reprint: …") and moves the card like any Fast button (timers, history, notifications). Without a reason the trigger returns 400. Before the migration the option is not saved and other buttons work as before.

### `POST /api/fast-action-buttons/[id]/trigger`

Trigger a button action on a given order.

Job-ticket headers show `pulseprintautomation.com WF` at the far top-left. Packing / box slips print a centered footer on every page: *Powered by pulseprintautomation.com — print shop automation software.* (`lib/pdf-powered-by-footer.ts`, `stampPoweredByFooter`; docs need `bufferPages: true`). It sits about two lines above the page edge (default 40 pt on letter) so printers don't clip it; content stops above it (4×6 rows end by y≈393 via `THERMAL_FOOTER_RESERVE` = 34). 4×6 thermal box labels use a big two-line footer (`stampThermalPoweredByFooter`: **Powered by pulseprintautomation.com** 10 pt bold, *print shop automation software.* 7.5 pt under it, from y=402) so it prints cleanly on heat printers. On the multi-item box slip (8.5 pt) and fulfillment box slip (9 pt) the line is **bold** (`bold: true`) so it reads on thermal prints. The line is **black on every printed PDF** (no gray). The job-ticket `pulseprintautomation.com WF` marker is bold black (white on the navy artwork-page header). It is on the letter packing slip, summary slip, 4×6 thermal box slips, fulfillment box slip, multi-item box slip and pickup receipt. Customer link pages: the card footer `PORTAL_FOOTER` (`lib/portal-branding.ts`) reads *This link expires in 30 days · Powered by pulseprintautomation.com — Print Shop Automation Software.* with the domain linked (new tab) via `PortalFooterText` (`components/portal/powered-by-footer.tsx`) on `/respond/[token]` (approval / missing info), `/respond/g/[token]`, `/shipping/[token]` and `/die/[token]`. Page states without that card footer (and the legacy `/approve/[token]` page) show a standalone `PoweredByFooter` line instead, so it never appears twice. Emails using `PORTAL_FOOTER` (branded layout, review request) link the domain too (`footerHtmlWithPoweredByLink`); emails with the *Questions about your order?* footer are unchanged. Die ordering: the die maker's `/die/[token]` page and the die quote / die order confirmation HTML emails carry the same linked line; their plain-text bodies end with `POWERED_BY_LINE` under the signature (`lib/die-request-messages.ts`). Purchase orders: the vendor `/po/[token]` page ends with the standalone `PoweredByFooter` (PO links don't expire, so no 30-day text), and the PO and status-update emails (`lib/purchase-order.ts`) add the line under *Bazaar Printing* (HTML: small centered line with the domain linked).

**`generate_pdf`:** Job ticket page 1 is order/specs/SKUs. The dark header keeps a **QR code** of the printed order number in its own column on the far right (generated at print time, `lib/order-qr.ts`; not stored). Tenant name, JOB TICKET, order number, and date stay left of that column so they do not overlap the QR. SKU pages print **every visual plate** in a 2-up grid (`[Layer 1] [Layer 2]` / `[Layer 3] [Layer 4]`); extra plates continue on the next page, and each SKU starts a new page (`layerPicsForJobTicket`, bytes from storage — not the Drive thumbnail). Product specifications mirror every filled cardboard field (Width / Height / Depth remain separate), retain differing card and catalog values with the same label, and append calculated Quantity, SKU Qty, per-SKU name/qty, plus webhook `spec_selections` / `product_options` / leftover spec keys / `spec_display` (`buildJobTicketSpecRows`). Production notes use a prominent 14 pt body font and continue onto another ticket page when needed. The route allows 180s so Vercel does not kill the download.

Packing slips (`lib/packing-slip-pdf.ts`) put that QR flush to the **far right** of the header (own column, drawn last so labels cannot cover it). Blind slips with no order label omit it. **Print shipping slip** (`print_packing_slip`) generates the same PDF and sends it to the computer’s default printer (`lib/print-pdf-blob.ts`); a toast confirms “Print request sent to the default printer.” The button is added next to Generate Packing Slip automatically. The Shipping Slip modal also has **Print**. Scan's **Print packing slip** opens the same box-assignment wizard at both the Receiver and Sender stations (the old one-screen Multi-SKU / 1 per slip form was removed). It has three steps: **1** label layout, box count, pallet slip and SKUs; **2 Box Settings** (size and weight for all boxes or selected boxes, with a per-box summary); **3** SKU distribution per box. On step 3 each box's gear reopens the same settings fields. In that wizard, each box has a shared preset **Box size** dropdown and a **Weight (lbs)** field with a touch decimal keypad. Selecting **Custom…** reveals Length / Width / Height fields that use the same touch keypad. Each 4×6 header is arranged as **Order | Size / Weight | QR**, with **Customer** below the order. The job-ticket SKU quantity is a required minimum, not a maximum: actual production may be split across boxes with a combined quantity above the original quantity. The SKU list reports the extra amount, and each slip prints the entered box quantity against the original reference quantity. Shortages and empty boxes still block printing. Requires migration `0103_button_automations_print_packing_slip.sql` to persist a dedicated print button in Settings. `POST /api/orders/[id]/actions/generate-packing-slip` accepts optional `button_id` (required for board automations); Scan omits it. Shared PDF build is `lib/packing-slip-generate.ts`. Production floor print uses `POST /api/public/floor/production/[id]/packing-slip` (no session).

| | |
| --- | --- |
| **Body** | `{ orderId }` |
| **Response** | `{ ok: true }` |
| **Errors** | 400 / 404 / 500 |

---

## Analytics

### `GET /api/analytics`

Return aggregated order throughput, column dwell times, and staff performance metrics.

| | |
| --- | --- |
| **Auth** | Session + tenant; admin required |
| **Query params** | `range` (`7d`, `30d`, `90d`), optional `staffId` |
| **Response** | `{ throughput, dwellTimes, staffMetrics }` |

---

### `GET /api/time-entries/report`

Time page Reports tab. `kind=designer` (default) uses designer clocks only. `kind=prepress` uses Prepress clocks plus average **Prepress → Production** lag from column moves (handoff stats are Pre-press tab only). `kind=production` counts jobs **into production** vs **Production Completed**, and average time spent in production columns. Query: `from`, `to` (`YYYY-MM-DD`), optional `user_id` (admin; ignored for production).

`GET /api/time-entries?running=true&all=true` returns the tenant team for admins. A `preprod_owner` on that same query gets every running Prepress timer plus their own entries (service-role read, same visibility as `GET /api/time-entries/active-board`).

`POST /api/time-entries` auto-pauses any other **running** Prepress timer for that user before insert. A unique index (`time_entries_one_running_prepress_per_user`) blocks two running Prepress rows for the same `user_id`.

### `GET` / `PATCH /api/settings/payroll-rates`

Admin only. Reads and merges `{ [userId]: ratePerHour }` into `tenants.payroll_rates`. Used by Time → Reports payroll tables.

---

## Team / members

### `GET /api/members`

List team members + pending invites for active tenant.

| | |
| --- | --- |
| **Auth** | Session + tenant; **admin** |
| **Response** | `{ members: TeamMemberRow[] }` |

### `GET /api/members/mentionable`

Display names for `@` autocomplete in staff notes (any logged-in member).

| | |
| --- | --- |
| **Auth** | Session + tenant |
| **Response** | `{ members: { id, fullName }[] }` |

### `POST /api/members`

Invite teammate (admin).

| | |
| --- | --- |
| **Body** | `{ email, role, fullName?, phone?, outsourced? }` |
| **Response** | `{ ok: true, emailSent?, inviteUrl? }` |
| **Errors** | 400 / 500 if service role missing |

### `PATCH /api/members/[userId]`

Change member role, profile, or Outsource flag (admin).

### `DELETE /api/members/[userId]`

Remove member or revoke pending invite (admin).

---

## Customers

### `POST /api/customers`

Returns **403** — customers are auto-managed from orders.

### `PATCH /api/customers/[id]`

Admin can update name, email, phone, company, preferred channel, and default priority. Any signed-in member can PATCH `{ preferred_channel: "sms" | "email" | "both" }` only (the explicit "Save as default" controls). After a contact/name save, Workflow fire-and-forget PATCHes Bazaar CRM (`lib/bazaar-customer-sync.ts`) when `customers.crm_customer_id` and `webhook_configs.bazaar_api_url` + an `osk_…` key exist. Auth matches status callbacks (`x-webhook-secret`). Endpoint assumed: `PATCH {bazaar_api_url}/api/v1/customers/{crm_customer_id}`. Confirm the contract with Bazaar before relying on it in production.

### `GET /api/customers/[id]/contacts`

List extra company contacts (not the primary `customers` row).

### `POST /api/customers/[id]/contacts`

Add a company contact `{ name?, email?, phone? }` (email or phone required). Used from the approval/review popup and Customers page.

### `PATCH /api/customers/[id]/contacts/[contactId]` / `DELETE …`

Update or remove an extra contact.

### `DELETE /api/customers/[id]`

Returns **403**.

---

## Tenant

### `POST /api/tenants`

Create new tenant (onboarding). Calls `create_tenant` RPC.

| | |
| --- | --- |
| **Auth** | Session (no tenant required) |
| **Body** | `{ name, slug }` |
| **Response** | `{ tenant }` |

### `POST /api/tenant/switch`

Switch active tenant cookie.

| | |
| --- | --- |
| **Body** | `{ tenantId }` |
| **Response** | `{ ok: true }` |
| **Errors** | 403 if not a member |

---

## Error response shape

Most routes return JSON:

```json
{ "error": "Human-readable message" }
```

Success responses vary by route; common patterns: `{ ok: true }`, `{ order }`, `{ members }`.

---

## Components

**Last updated: June 23, 2026**

Component paths are under `components/` unless noted. User-prompt names are mapped to actual file names.

## Board (Kanban)

### `Board` — `components/board/board.tsx`

*(Prompt alias: KanbanBoard)*

Main production board: drag-and-drop, filters, modals, notification popups, Realtime refresh.

| Prop | Type | Description |
| --- | --- | --- |
| `tenantId` | `string` | Active tenant |
| `tenantName` | `string` | For notification emails |
| `role` | `Role` | Current user role (drop permissions) |
| `columns` | `BoardColumn[]` | Pipeline columns |
| `initialOrders` | `OrderWithRelations[]` | Orders with customer join |
| `customFields` | `CustomField[]` | Field definitions |
| `fieldValuesByOrder` | `Record<string, Record<string, unknown>>` | Values keyed by order ID |
| `thumbnailByOrder` | `Record<string, string>` | Signed image URLs |
| `designers` | `Designer[]` | For person filter |
| `notifyRules` | `{ from_column, notify_type }[]` | Enabled notify automations |
| `notificationBadgeByOrder` | `Record<string, CardNotificationBadge>` | Card badges |
| `hasCustomerReplyByOrder` | `Record<string, boolean>` | Green chat icon when the client has replied |
| `ownerNameByOrder` | `Record<string, string>` | Designer name on card |
| `smsConfigured` | `boolean` | Show SMS option |
| `publicAppUrl` | `boolean` | Warn if APP_URL is localhost |

**Depends on:** `Column`, `OrderCard`, `CreateOrderModal`, `CardDetailModal`, `NotificationPopup`, `@dnd-kit`, Supabase client (Realtime).

**Behavior:**

- `DndContext` handles drag between columns and reorder within column.
- On cross-column drop → `POST /api/orders/move`; may open `NotificationPopup`.
- Application jobs (checkbox / combo) may show a **Yes / No** notice when skipping **In the application** or entering Ready to Ship. **Yes** completes the move; there is no warehouse container hold (many application jobs have no container part).
- Subscribes to `orders` Realtime → `router.refresh()`.
- Opens `CardDetailModal` when a card is clicked.

In **(Boyd Only) Ready to Ship** (`kind: ready_to_ship`), a grouped card is highlighted green with a **Send ready** chip when every part of that order is in this column (`isCompleteGroupInColumn` + `isReadyToShipNotifyColumn` in `lib/ready-to-ship-group.ts`). Split groups (1 of 2) stay the normal blue group style.

Cards load per column via `GET /api/board/column-orders` (`BOARD_ORDER_LIST_SELECT` — no `crm_snapshot`, lock columns, or `internal_note`). Opening a card uses `GET /api/orders/[id]` (`ORDER_DETAIL_SELECT`, includes Notes). Indexes in `0097_orders_list_perf_indexes.sql` cover tenant + `created_at` / column sorts. Do not CDN-cache that route (auth + Realtime).

---

### `Column` — `components/board/column.tsx`

*(Prompt alias: KanbanColumn)*

Single Kanban column with droppable area and sortable order cards.

| Prop | Type | Description |
| --- | --- | --- |
| `column` | `BoardColumn` | Column metadata |
| `canDragOut` | `boolean` | Role-based drag-out permission |
| `orders` | `OrderWithRelations[]` | Cards in this column |
| `customFields`, `fieldValuesByOrder`, `thumbnailByOrder`, `notificationBadgeByOrder`, `ownerNameByOrder` | | Passed through to cards |
| `isFirst` | `boolean` | Layout tweak for first column |
| `onOpenOrder` | `(order) => void` | Card click handler |
| `onAdd` | `(columnId) => void` | "+" new order in column |

**Depends on:** `OrderCard`, `@dnd-kit` droppable/sortable.

On `kind: approval` columns, a header refresh button opens `BatchRerequestPopup` (`GET`/`POST /api/notifications/batch-rerequest`) to resend stale or never-sent approvals. Kanban only — table view does not take `onBatchRerequest`.

---

### `OrderCard` — `components/board/order-card.tsx`

*(Prompt alias: Order card / job card)*

Draggable card showing order number, customer, contact, due date, priority, thumbnail, notification badge.

| Prop | Type | Description |
| --- | --- | --- |
| `order` | `OrderWithRelations` | Order + customer |
| `canDrag` | `boolean` | Enable drag (default true) |
| `customFields` | `CustomField[]` | For customer name resolution |
| `fieldValues` | `Record<string, unknown>` | Custom field values |
| `thumbnail` | `string` | Preview image URL |
| `notificationBadge` | `CardNotificationBadge` | e.g. "Rejected" |
| `hasCustomerReply` | `boolean` | Customer-reply highlight (emerald card wash) plus a filled chat button — inbound SMS or customer reply in Com. History. Click opens the card on **Com. History**. |
| `ownerName` | `string` | Assigned designer |
| `onOpen` | `(order) => void` | Click to open detail |

**Depends on:** `@dnd-kit/sortable`, `Badge`, `lib/card-badges`, `lib/customer-name`.

**Features:** Bold item title (CRM parent job name is omitted when it matches that title). Owner and designer appear once in the footer chips (right-click designer to reassign), not again as “Owner:” / “Designer:” text. **Artwork** (layers under the thumbnail) opens when the card has a picture, Final files, or a Designer folder URL. The popup loads PDF bytes through `GET /api/orders/[id]/final-artwork` (service account) into pdf.js with OCG layers — it does not iframe `drive.google.com`. If Final production is empty, it uses PDFs in the Designer folder. Shortcuts to PDFs are followed. The popup fills the window and scales the page to fit. The job number turns **green** when Final production has files. A green chat button appears only when the client has replied (inbound SMS or a customer response in Com. History — not outbound Email/SMS). Clicking it opens the order on **Com. History**. Those cards use a stronger emerald background so the reply stands out. A red **NO PDF** badge (bottom-right of the thumbnail) means Final production has no print PDF. A red **PDF** badge in the same corner (from `GET /api/orders/[id]/pdf-check`) means the Final PDF is missing Acrobat layers or Fast Web View. Gallery picture count sits bottom-left so it does not cover those tags.

---

### `CardDetailModal` — `components/board/card-detail-modal.tsx`

*(Prompt alias: OrderDetailsModal)*

Full order editor: form, SKUs, artwork, activity log, Missing Info tab, Approval tab.

| Prop | Type | Description |
| --- | --- | --- |
| `orderId` | `string \| null` | Order to load |
| `open` | `boolean` | Modal visibility |
| `onClose` | `() => void` | Close handler |
| `customFields` | `CustomField[]` | Form fields |
| `columns` | `BoardColumn[]` | Column picker |
| `designers` | `Designer[]` | Owner assignment |
| `role` | `Role` | Permissions |
| `initialTab` | `"details" \| … \| "history"` | When `"history"`, the modal opens on **Com. History** |

**Depends on:** `OrderFormBody`, `SkuEditor`, `MissingInfoTab`, `ApprovalTab`, `Modal`, asset upload APIs.

**Behavior:** Deferred artwork upload — files stay pending until **Save changes**. Footer actions wrap instead of overflowing: left-side tools (`Delete`, `Nudge`, `Lock`, …) sit in a wrapping row; `Cancel` / `Save changes` stay on the right (`ml-auto`). The shared `Modal` footer uses `flex-wrap` so nested `shrink-0` buttons cannot paint over Save/Cancel.

---

### `MissingInfoTab` — `components/board/missing-info-tab.tsx`

Staff UI inside order detail for missing-info notification history: resend, copy link, view customer uploads.

| Prop | Type | Description |
| --- | --- | --- |
| `notes` | `MissingInfoNote[]` | Notification records |
| `customer` | `Customer \| null` | Linked customer |
| `orderId` | `string` | Order ID |
| `columns` | `BoardColumn[]` | For context |
| `contactEmail`, `contactPhone` | `string?` | Override contacts |
| `onSent` | `() => void` | Refresh after send |

**Depends on:** `CustomerLinkRow`, notification API routes.

---

### `ApprovalTab` — `components/board/approval-tab.tsx`

Staff UI for customer approval notifications: status, send/resend Email or SMS (always, including after Manual), manual approve, rejection notes. **To:** on a sent request is the number/email from that send (activity log), not the current customer record.

| Prop | Type | Description |
| --- | --- | --- |
| `notes` | `ApprovalNote[]` | Approval notifications |
| `legacyApprovals` | `Approval[]` | Legacy `approvals` table rows |
| `customer`, `orderId`, `columns`, `contactEmail`, `contactPhone`, `onSent` | | Same pattern as MissingInfoTab |

---

### Supporting board components

| Component | Path | Role |
| --- | --- | --- |
| `CreateOrderModal` | `create-order-modal.tsx` | New order form |
| `OrderFormBody` | `order-form-body.tsx` | Shared create/edit form. Print fields follow `ORDER_FORM_PRINT_FIELD_NAMES` (`lib/order-form.ts`), including **Depth** after Height. Width / Height / Depth render on one 3-column row; other print fields stay 2-column. Hide-empty also drops **Die Cut** when **Die** is filled. |
| `SkuEditor` | `sku-editor.tsx` | SKU rows + qty |
| `SkuArtworkCell` | `sku-artwork-cell.tsx` | Per-SKU artwork thumbnail/upload |
| `CustomFieldInput` | `custom-field-input.tsx` | Renders one custom field; **Roll Direction** / **Position** uses the pictured 1-Top…4-Left dropdown |
| `CustomerLinkRow` | `customer-link-row.tsx` | Copy customer action URL |
| `OrderQtyField` | `order-qty-field.tsx` | Order quantity custom field |

---

## Notification popups

### Staff `@` mention — `components/app-shell/mention-notification-popup.tsx`

Realtime INSERT on `user_notifications` for the signed-in user. If `type` is `note_mention`, shows the comment plus a job-number link to `/board?order={id}` (one at a time; extras queue). Dismiss marks the row read.

### `NotificationPopup` — `components/automation/notification-popup.tsx`

*(Prompt alias: NotifyPopup — router component)*

Routes to the correct popup by `type`; on dismiss saves `manual` channel notification.

| Prop | Type | Description |
| --- | --- | --- |
| `order` | `OrderWithRelations` | Order being notified |
| `columnName` | `string` | Target column name |
| `type` | `NotificationType` | `missing_info` or `customer_approval` |
| `tenantName` | `string` | Email branding |
| `customFields`, `fieldValues` | | Contact resolution |
| `smsConfigured`, `publicAppUrl` | `boolean` | UX warnings |
| `onClose` | `() => void` | Cancel / manual dismiss |
| `onSaved` | `(message) => void` | Success toast |

---

### `MissingInfoPopup` — `components/notify/MissingInfoPopup.tsx`

Operator popup after drop to exception column: staff note, channel (email/SMS/manual), read-only email preview.

**Depends on:** `POST /api/notifications/send`, `lib/notification-messages`.

---

### `ApprovalPopup` — `components/notify/ApprovalPopup.tsx`

Operator popup after drop to approval column: channel selection, optional note, sends approval request. Staff can check multiple **company contacts** (primary customer plus extra members saved on that company) so one send emails/SMS everyone selected. If Final production has no PDF, a **No PDF file in production** dialog opens and Send is disabled until a print PDF is in that folder.

---

## Customer-facing pages

### `RespondPage` — `app/respond/[token]/page.tsx`

Public server page for `/respond/[token]`. Loads notification via `get_notification_by_token` RPC.

**Renders:** `OrderReview` (order details + SKUs + artwork) + `RespondForm` (submit response / upload).

**Depends on:** `lib/respond-order.ts`, `components/respond/order-review.tsx`.

---

### `OrderReview` — `components/respond/order-review.tsx`

Read-only order summary for customers: meta chips, SKU table, artwork. Order details use `buildRespondOrderRows` (`lib/respond-order.ts`) in staff print-field order, including **Depth**, and hide **Die Cut** when **Die** is set. Width / Height / Depth share one 3-column row. A multilayer PDF is always shown when present (Final production first, then the Designer folder if Final has no PDF). **PDF page N is SKU N** (names are ignored). When staff send a customer approval, Workflow rasterizes that PDF into small per-layer PNGs (plus a composite JPEG) in the `order-assets` bucket, including print files up to ~800 MB. Dropping a card into Waiting Approval does the same. `/respond` loads those images and **SEE LAYERS** toggles the stack — the browser does not download the print PDF. If previews are missing, `/api/notifications/final-artwork` generates them and the page retries until they appear. The photo **Artwork** gallery and the static “Layers & line colors” key are hidden when that PDF exists. Asset URLs still go through `/api/notifications/asset` (`type=layer_preview`). Shared helper: `sharedPdfPagesForSkus` / `finalPdfOcgView` (`lib/shared-pdf-pages.ts`), also used by the board **Artwork** popup (`FinalArtworkModal`).

---

### `RespondForm` — `app/respond/[token]/respond-form.tsx`

Client form: note, file upload (`/api/notifications/upload`), approve / reject / submit info (`/api/notifications/respond`).

---

### `ApprovePage` — `app/approve/[token]/page.tsx`

Legacy approval page using `get_approval_by_token` RPC. Also shows `OrderReview`. Uses `/api/approvals/decide`.

---

## Settings pages

| `/settings` | Settings hub | Grouped links to all admin settings |
| `/settings/automations` | `automations-manager.tsx` | Notify rules + approval result moves |
| `/settings/fields` | `fields-manager.tsx` | Custom field CRUD |
| `/settings/columns` | `columns-manager.tsx` | Column CRUD, reorder, images, drop roles, visibility |
| `/settings/button-automation` | `fast-action-buttons-manager.tsx` + `notification-rules-manager.tsx` | Fast action buttons + column notification rules |
| `/settings/designers` | `designer-assignment-manager.tsx` | **Designer Assigning Algorithm** (menu name): auto-assign new webhook orders with no designer to the pool designer with the fewest Start / In Progress cards (all parts of one order get the same designer); optional stale transfer after N working-day hours, run hourly by cron `GET /api/cron/designer-stale-reassign` (Bearer `CRON_SECRET`, `vercel.json`, `lib/designer-stale-reassign.ts`) |
| `/settings/message-templates` | `message-templates-manager.tsx` | Customer SMS/email copy. Finished + review SMS uses `{{review_link}}` (spaces in the name still fill the Google URL). |

All settings live under `app/(app)/settings/` with shared `layout.tsx`. The left sidebar shows **Settings**; `/settings` is the grouped hub (Board setup, Automations, Connections, Records, Ops).

---

## App shell

| Component | Path | Role |
| --- | --- | --- |
| `Sidebar` | `app-shell/sidebar.tsx` | Work links + Settings; Die Order for admin / AM / pre-prod |
| `TimeReports` | `time/TimeReports.tsx` | `/time` Reports: Designer, Pre-press, and Production (avg Prepress→Production) |
| `Topbar` | `app-shell/topbar.tsx` | Tenant switcher, user menu |
| `Providers` | `providers.tsx` | React Query provider |

### Board health dashboard

The heart icon in the top bar (`components/app-shell/board-health-button.tsx`) opens the small Board health popup (score, Late / Due today / Warnings / Stuck, designer load). **Open full dashboard** there opens a large window (`components/app-shell/board-insights-modal.tsx`) with a **7 / 30 / 90 days** switch; growth arrows compare with the same-length period before (green = better, red = worse). Tabs:

- **Overview** — three panels, each red / amber / green with a short note:
  - **Design** (Hold is ignored) — team designs per day vs new jobs per day, average job duration, SKU qty designed (all with growth); red when more jobs come in than designers finish or a job waits 3+ days in Start; per designer: design/day, average job duration, SKU qty. *Design/day* = jobs the designer sent a proof for (`approval_queued` actor) ÷ working days; *average job duration* = Design timer (`time_entries`, activity "Design", end − start − paused) totalled per job, averaged; *SKU qty* = SKUs in those jobs.
  - **Waiting on client** — Missing information: % of new orders that got a missing-info request, answered requests % (client used the link, or the card left Missing Info afterwards), average time to reply, waiting longest. Waiting approval: % of new orders that got a proof, approval rate (approved ÷ decisions), average approval time (each proof sent → the client's approve/reject), rejection rate, proof rounds to fix (1 + rejections before approval; jobs rejected 2+ times), waiting 2+ days, waiting longest.
  - **Production** — jobs in production, approval → ready to ship median days, "Jobs leaving production per day" bar chart (first move into Ready to Ship or later; average per working day with growth), on-time vs late bar, jobs in production longest.
  - **Where jobs pile up: in vs out per day** — every design → production column except Hold: jobs now (late), in/day, out/day, average wait. "Piling up" = in > out by 10%+ and jobs wait a day or more (design queue excluded; covered by design speed); "Longest wait" = biggest open × wait.
  - **Action plan** button → Actions tab.
- **Workload** — designer load per person, open jobs per column, jobs stuck longest in production (click → `/board?order=<id>`).
- **Designer Quality** — missing-info % and proof rejection % rings, rejection % per designer, jobs rejected several times, clients who send work back most (top 5, Show all), proofs waiting 2+ days.
- **Actions** — generated fixes (high / medium / low), each with **numbered exact steps**, the jobs involved and an **expected result**: speed up production (late production jobs by due date, piling-up columns, target jobs/day to Ready to Ship), other piling-up columns, design speed (unassigned jobs, Start by due date, extra design hours = (new − designed per day) × average job minutes), late jobs (Hold excluded), proofs waiting 2+ days, repeat-rejection clients. Tick items done (browser `localStorage` `board-insights-done-v1`).
- **AI coach** — `POST /api/board/health/analyze` with `{ days }` sends the dashboard facts (`insightsForAi`) to OpenAI (`OPENAI_API_KEY`, `OPENAI_MODEL`, default `gpt-4o-mini`) for a plain-English briefing: headline, Top 3 bottlenecks, bullets, Next actions each ending with "Result: …". Without the key (or on error) a stats-only briefing is shown.

Data: `GET /api/board/insights?days=7|30|90` (60 s shared cache, `Server-Timing` header) → `loadBoardInsights` (`lib/board-insights.server.ts`, service client after the tenant check, parallel paging, finished columns skipped) reads open orders, orders created in the last 2× period, `activity_log` (`moved`, `customer_replied`, `column_moved`, `idle_auto_moved` as moves, plus `approved`, `rejected`, `approval_queued`), `job_notifications` (`missing_info`) and Design `time_entries`, then `buildBoardInsights` (`lib/board-insights.ts`, pure, tests in `lib/board-insights.test.ts`). Column stages come from board order: up to Waiting Approval = design (Missing Info / Customer Replied / Waiting Approval = waiting on client), then production until Ready to Ship, then shipping, then Finished. "Reached Ready to Ship" = first move into Ready to Ship or a later column.

---

## UI primitives

`components/ui/`: `button.tsx`, `input.tsx`, `modal.tsx`, `badge.tsx` — shared styled building blocks.

---

### `FastActionButtonBar` — `components/board/fast-action-button-bar.tsx`

Horizontal row of quick-action buttons rendered at the bottom of each job card (or in the card detail modal). Each button calls `POST /api/fast-action-buttons/[id]/trigger` with the current `orderId`.

| Prop | Type | Description |
| --- | --- | --- |
| `orderId` | `string` | Target order |
| `buttons` | `ButtonAutomation[]` | Enabled buttons for tenant |
| `onDone` | `() => void` | Callback after trigger succeeds |

---

### `NotificationRulesManager` — `app/(app)/settings/button-automation/notification-rules-manager.tsx`

Admin UI to create, edit, reorder, enable/disable, and delete column notification rules. Embeds the `RuleEditor` drawer for full-rule configuration.

Key UI sections:

- Rules list with column name, recipient badge, email/SMS toggles, enabled toggle, and edit/delete actions.
- `RuleEditor` drawer includes: name, trigger, target column, recipient, email subject/body, SMS body, and **Contact number** (`sms_to_phone`) for a fixed SMS override phone.

---

### `FastActionButtonsManager` — `app/(app)/settings/button-automation/fast-action-buttons-manager.tsx`

Admin UI to manage fast action buttons (create, edit, reorder, delete). Mirrors the layout of `NotificationRulesManager`.

---

### `RoleOrIndividualPicker` — `components/RoleOrIndividualPicker.tsx`

Reusable picker that lets the admin select either roles (e.g. `admin`, `designer`) or specific team members for permissions or recipient targeting.

---

## Component dependency graph (simplified)

```
BoardPage (server)
  └── Board
        ├── Column → OrderCard → FastActionButtonBar
        ├── CreateOrderModal → OrderFormBody → SkuEditor → SkuArtworkCell
        ├── CardDetailModal → MissingInfoTab, ApprovalTab, OrderFormBody
        └── NotificationPopup → MissingInfoPopup | ApprovalPopup

ButtonAutomationPage (server)
  ├── FastActionButtonsManager
  └── NotificationRulesManager → RuleEditor (drawer)

respond/[token]/page (server)
  ├── OrderReview
  └── RespondForm
```

---

## Workflows

**Last updated: September 24, 2026**

End-to-end flows as implemented in code. Column **kinds** in the database are `exception` (missing info) and `approval` (customer approval), not the string names `missing_info` / `customer_approval` (those are notification types).

### Fulfillment Send / Received

`/fulfillment/send` and `/fulfillment/received` (`components/fulfillment/`). Box titles are **`DDMMYY_n`** (e.g. `180926_1`) from the send day and box number (`fulfillmentBoxLabel` in `lib/fulfillment-day.ts`). Each order row shows the cardboard **main picture** (`orders.specs.card_image`, same as the Kanban card) to the left of the order number. Send lists **open boxes from the API only**, six per row. **New Box** inserts empty open boxes (`POST /api/fulfillment/boxes` with `{ add: n }`). Long order lists scroll inside each box; extra rows of boxes scroll on the page. Move only lists other **open** packing boxes. Received lists **sent and received boxes from the API only**. Each box has **Download slip** and **Print slip** (`POST /api/fulfillment/boxes/[id]/packing-slip`, one PDF of every order in the box, with the cardboard main picture to the left of each order number). On Received, each order has one of **Order received**, **Order counted and approved**, or **Missing/wrong info** (`receive_status` on `fulfillment_box_orders`). Those map to board columns in Settings → Fulfillment (`receive_column_id`, `counted_column_id`, `missing_column_id`). The Received toolbar is **Received** (delivered boxes waiting check-in) then one chip per local **receive date**, then **search order id**, then **Add box**. Click a date to see boxes checked in that day (`received_at`). Add box puts a delivered box onto the incoming list.

**Sender packing reuse:** when the Sender prints the Scan packing slip (box labels / summary) with box sizes or weights, they are saved on the order as `orders.specs.sender_packing` (`{ boxes: [{ boxNumber, sizeLabel, weightLbs }], savedAt }`; `saveSenderPacking` in `lib/packing-slip-generate.ts`, staff + floor + kiosk slip routes; pure helpers in `lib/sender-packing.ts`). The Ready to Ship popup (`ReadyToShipPopup`) then asks **Was this order repacked?** with the sender's summary: **No, use sender's boxes** fills the box rows (L/W/H from the size label, weight; editable; **Bag** leaves sides blank), **Yes, new boxes** starts empty; **Change** asks again. No saved data → the popup is unchanged.

### Fulfillment Production

`/fulfillment/production` (`components/fulfillment/FulfillmentProductionPage.tsx`). Floor list of jobs in the board **In Production** column only (same count as the Kanban header — not Hrach, Apparel, Outsource, or Production Completed). Chrome is **search + qty ttl** and a **two-column** artwork | order # | item title | print list (one column on small screens). Each row prints a **job ticket** (`POST …/job-ticket`) and a **packing slip** (`POST …/packing-slip`) on `/api/fulfillment/production/[id]/…` or public `/api/public/floor/production/[id]/…` (same PDF as Scan / board packing slip; `lib/packing-slip-generate.ts`). **No login.** No fulfillment nav on this page.

Job-ticket product specifications use the compact two-column table when it fits and switch oversized values to bounded continuation pages. **Design List is never printed in Product Specifications**; production-floor staff use the copy in **Production Notes** instead.

### Fulfillment Scan

On phone-sized screens the QR camera auto-opens **inside the empty scan/order-details box**, rather than covering the whole page. Desktop keeps the full-screen camera. Both views start with the front camera and include a **Front camera / Back camera** switch; if the requested camera is unavailable, they fall back to the other camera.

On **Multi-item Box**, each scanned order’s SKU rows take their name and quantity from the job ticket (`specs.skus`). An older even split of the order total (`SKU 1` = total ÷ count) is replaced with those ticket quantities while the box is still open. A quantity changed by the packer is left as entered. The footer **Print slip and Save** action generates one merged PDF for all visible non-empty boxes and then marks those successfully generated boxes as saved. If some boxes are empty, it lists them in a confirmation and prints/saves only the non-empty boxes after confirmation; empty boxes remain open and unsaved. An all-empty selection is blocked. Per-box Print actions remain single-box prints and do not change box status.

Saved-day box cards can be multi-selected and printed as one merged PDF. Multi-box printing asks whether the shipment uses pallets. Loose shipments are numbered by shipment box; palletized shipments are initially distributed evenly, then boxes can be dragged between pallet cards (or tapped and moved on touch screens). Each pallet keeps at least one box. The final PDF follows the edited pallet order and each slip shows the pallet number, box position on that pallet, and overall shipment box number.

Scan number pad (`components/fulfillment/ScanNumberKeypad.tsx`, touch devices): digits, ( ), **W** and **BZ** (types "BZ-" for Bazaar partner portal orders such as BZ-431), "-", backspace and Scan. The scan lookup (`/api/fulfillment/scan`, floor / kiosk `lookupFulfillmentScan`) matches the order title, webhook order number, and the same order's number in the other system (`specs.portal_order_number` BZ-…, `specs.crm_order_number` ORD-…).

Scan has a dedicated **Pick Up** action. It opens a pickup window that asks for the **8-digit pickup code**, the recipient's first and last name, and a required finger/stylus/mouse signature (the pickup date is filled in automatically).

- **Pickup code** (`lib/pickup-code.ts`, `lib/pickup-code.server.ts`): every "Ready for pickup" send (Ready to Ship popup on the board and on the floor/kiosk scan, and the board Ship button) gives the order a code stored in `orders.specs.pickup_code`. One code per message: every part of a split order that the message covers shares it. Codes never repeat (checked against `pickup_code` and `pickup_confirmation.code` on every order); a re-send keeps the customer's code unless the order was already picked up. The code is in the pickup-ready email and SMS (`{{pickup_code}}`; saved templates without the placeholder get "Pickup code: 1234 5678" appended), on the customer shipping portal once pickup is chosen, and in the staff "sent" toast. On touch devices the code field opens the number pad titled "Pickup code (8 digits)". Orders that never got a code don't ask for one.
- **On Confirm** (`savePickupAndNotifyCustomer` in `lib/fulfillment-pickup-notify.ts`, shared by the staff, kiosk-token and public-floor `…/pickup` routes; `GET …/pickup?order_id=` tells the window whether a code is needed and whether it was already picked up): the code is checked first (nothing is saved on a wrong code). Then the signature PNG is uploaded to the private order-assets bucket, a small **"Pickup signature <order>.pdf"** (`lib/pickup-receipt-pdf.ts`: order number(s), name, date/time, last 4 digits of the code, signature) is added to each part's **Files** (`assets` row), and `orders.specs.pickup_confirmation` is saved on every part sharing the code. Every part is then moved to the board's **Pickups** column (name matched like the portal pickup choice, with the same move hooks as a scan), and the customer gets one "picked up by … on …" email/SMS (`order_picked_up_*` templates).
- **Already picked up**: the window shows who signed and when; staff must tick "Sign again", which replaces the old signature and PDF and does not text the customer again.
- **After signing** the window offers the tenant's Finished review-request / no-review columns, or "Leave in Pickups". The no-review "finished" text is skipped for signed pickups (the "picked up" message already went out); the review column still sends its review link.
- Optional index migration: `20261105000000_pickup_code_index.sql`.

`/fulfillment/scan` (`components/fulfillment/FulfillmentScanPage.tsx`). Floor station: look up an order, then tap an action button to move it to a board column (`POST /api/fulfillment/scan/action`). A centered popup shows a loading spinner, then **Implemented** (or an error), and auto-closes. The Artwork section is a per-SKU matrix generated **only from the Final Production PDF**: page 1 → SKU 1, page 2 → SKU 2, etc.; SKU gallery uploads and Designer-folder files are not used. **SKU Qty and every SKU quantity come from the job card first** (`jobCardSkuLines` in `lib/fulfillment-scan-order.ts`, returned by the Scan lookup as `card_sku_lines`): 2+ card SKU rows with qty → those rows (15857-1: 6 × 256 even though its Final Production PDF has 12 pages); 1 row + card `sku_qty` 1 → that row (15453-1: 1 × 500); 1 row + `sku_qty` N → the total split into N designs only when it divides evenly (15708-1: 3,840 → 2 × 1,920). Extra PDF pages (bag + label combos, front/back) are artwork only, never extra SKUs. The same rule drives the packing-slip window, the printed letter / summary / 4×6 box labels (`generatePackingSlipPdfFromExport`), the Production floor page (`productionOrderDetails`), and the job ticket's **SKU Qty** + SKU rows (`buildJobTicketSpecRows`; 15857-1's card field says 1 but it has 6 rows → ticket says 6). Only when the card gives no usable lines does SKU Qty fall back to the Final Production PDF page count (one page per SKU); a matching explicit note such as `3200 of each of the 15 SKU` is shown alongside it as the per-SKU quantity. Clicking the SKU count lists each SKU name and quantity: the each-quantity when the spec states one, each page’s own quantity when every page has one, otherwise the order total split evenly. **No login:** a floor device is registered by opening its kiosk link `/kiosk/<kiosk_token>` once; `proxy.ts` stores the token in the httpOnly cookie `floor_kiosk_token` (400 days). Without a session, `/fulfillment/scan`, `/fulfillment/multiitem-box` and `/api/public/floor/*` (plus `/api/multiitem-boxes/*`) accept only a registered device (`resolveFloorTenant`); `/fulfillment/production` and `/api/public/floor/production/*` stay open on any device (`resolveProductionFloorTenant`). Each Production row has a **copy icon** right of the order number (copies it, shows a green check for 1.5 s; clipboard fallback for floor devices). The Production actions menu is **Download job ticket** and **Print job ticket** only; others see **Set up this device** (`FloorDeviceSetup`). Until the `kiosk_token` migration is applied there are no tokens to check, so the old no-token floor keeps working (logged). The `KIOSK_TOKEN` env fallback was removed. A repeat scan into the column the order is already in returns `already: true` and fires no notifications; the move only applies if the order is still in the column it was read from. **Public kiosk URL:** `/kiosk/<kiosk_token>` is the same UI. Tenant is resolved from `fulfillment_settings.kiosk_token`. Lookup/move go to `/api/kiosk/[token]/scan` and `/api/kiosk/[token]/action` (service role). The copyable kiosk URL is on Settings → Fulfillment. On phones the camera opens on load (`KioskScanNav`). Staff Scan has a **Camera** button in the header (`FulfillmentNav`) that opens a full-screen overlay using the tablet **front** camera (`lib/scan-qr-camera.ts`, falls back to rear if needed); a decoded QR/barcode plays a short beep and is looked up like a typed/wedge scan. **Multi-item Box Slip** is a fulfillment page at `/fulfillment/multiitem-box` (`app/(fulfillment)/fulfillment/multiitem-box/page.tsx`), same layout, nav, and control sizes as Send / Received / Scan (`text-sm`, `px-3 py-1.5`, `border-slate-300`). The slip preview header is **box number | customer | QR** on one row; PO plus compact `S:10x8x6 W:4lb` sit under the box number. **Save** writes `multiitem_boxes` (`status=saved`, `saved_at`) and line items in `multiitem_box_orders`. Like Send, **Current** is today's open boxes; date chips show every saved box for that day in a read-only three-column gallery with per-box printing. A box is dated and named for the day it is **first saved** (shop time, `shopDayKey`), not the day it was opened; never-saved open boxes print with today's date. **Edit** on a saved box reopens it but keeps `saved_at`, so re-saving keeps its original day and name. The first normal order scan persists that order's customer on the box; scanning an order for a **different customer** into a box that already has items shows a **Different customer** popup (**Cancel** / **Add anyway**); the slip header keeps the first customer. Saving a box writes a **Packed in BZ BOX N** line (`packed_in_box`) to each order's history, and **Mark shipped** writes `box_shipped`. `GET /api/multiitem-boxes/by-order?order_id=` lists an order's boxes; the Scan page shows a **Packing in / Packed in / Shipped in BZ BOX N** badge under the column name. A **Find box** search next to the date chips searches every saved box (any day) by box # (`box 3`), PO, customer, order # (digits match too), item title, carrier or tracking. Saved box cards have **Carrier** (UPS/FedEx/USPS/… suggestions), **Tracking #** and **Mark shipped** (PATCH `carrier`, `tracking_number`, `shipped`); a shipped card shows the date, carrier and tracking with **Undo**. These columns need migration `20261110000000_multiitem_box_shipping.sql`. A SKU can be split across boxes: a scan adds each SKU at what is left (ticket quantity minus other boxes, `GET /api/multiitem-boxes/packed`); a scan of a fully boxed order is refused, but editing a line above the ticket is allowed with a warning. **Update customer information** enables a one-scan mode that copies the scanned order's customer without adding an item. Lines are **order # | item title | qty** (no customer on the row). Added line **QTY** is the order qty (SKU sum / Qty field), same as Scan Total Qty. Size presets are the Ready to Ship popup list plus **Bag** (`MULTIITEM_BOX_SIZE_PRESETS`). Box sizes on every dropdown include 8×8×8, 10×10×10, 14×14×14 and 18×12×12 in; **Bag** (`BAG_SIZE_LABEL`, no L×W×H) is offered only where the size is a label (Scan packing slip `FULFILLMENT_BOX_SIZE_PRESETS`, multi-item box), not in the ship / ready-to-ship popups that need dimensions for rates. Size **Custom…** focuses Length and opens the number pad (title `BZ BOX N · Length (in)`); Enter or **Next** moves Length → Width → Height → Weight, and Enter or **Done** on Weight saves (`L×W×H in`), closes the pad and returns to the scan field. The Length/Width/Height row then hides and the size shows as its own selected option in the Size dropdown (e.g. `5×8×5 in`); **Custom… (edit)** reopens the row with the current sides. Presets include **8×8×8 in**. A scan adds the order to the selected box right away with what other boxes left over (no SKU preview card); SKU quantities stay editable on the line. A line may hold more than the job ticket (overs): `PATCH /api/multiitem-boxes/[id]/orders/[orderId]` saves it and returns a `warning` ("Over the job ticket: 325 boxed of 250") shown as an amber hint. The date next to the box name is the day the box was created (`created_at`), which save/edit never changes. Button names, order, and target columns are tenant-editable (**Configure columns** in the fulfillment header) and stored as `fulfillment_settings.scan_column_config.buttons` (`id`, `label`, `column_id`, `receiver`, `sender`). Each button can be shown for **Receiver**, **Sender**, or both (default Receiver). The Scan page has a Receiver / Sender station toggle (default Receiver, persisted in `localStorage`); only matching buttons appear. At the Sender station, **See history** (`ScanDeliveryHistory`) opens a bar chart of orders moved into the Sender buttons' columns: **Days | Weeks | Months** (14 days / 12 weeks / 12 months; phones 7 / 8 / 12), **Order qty | Items qty** (items = each order's Scan Total Qty, so 2 orders can be 5,000 items), and **All** or one column. Each bar shows its value; the current period is blue. Below the chart, every period lists its orders (date · order # · customer · column) with the period total; clicking a bar scrolls to it. Data: `activity_log` `moved` rows whose `metadata.to` is a Sender column, from any source (scan, board, automation); an order counts once per period (`lib/scan-delivery-history.ts`, loader `lib/scan-delivery-history.server.ts`). Endpoints: staff `GET /api/fulfillment/scan/history?days=`, no-login floor `GET /api/public/floor/scan/history`, kiosk `GET /api/kiosk/[token]/history`. A **customer / order #** search narrows the chart and list together. Each listed order has a **Job ticket** download (`GET <scan base>/job-ticket?order_id=`, `lib/job-ticket-response.server.ts`, no in-production gate since sent orders have left production). **Copy share link** (`GET <scan base>/history/share`) creates a read-only public page `/share/sent-history/<token>` (`SentHistoryPanel`, data from `GET /api/public/share/sent-history/[token]`) without job tickets or a share button. The token is HMAC-signed with the tenant id and a 90-day expiry (`lib/sent-history-share.ts`; secret `SHARE_LINK_SECRET`, else the service role key; changing the secret revokes every link). Legacy `{ received, delivered, shipped, finished, finished_reviewed }` maps are still read. Below `lg`, Scan stacks as order card → product specs → shipping → compact artwork → info/actions, and the page scrolls. At `lg+` specs and artwork sit left of shipping/actions; artwork fills leftover height. The **Main order items** count is bold blue and opens a list of each part and its board column (`0467-1` In Production). **Production & operator notes** (`ScanProductionNotes`, under Product specification; hidden when empty): the card's production notes plus internal / designer notes an admin marked for production (never hidden ones, same rule as the production floor view), and the job's Pulse story — operator comments (`order_comments`), step notes (break notes skipped), status-change reasons (e.g. Send Back) and machine steps with operator and ✓ when done, oldest first. Data: `GET <scan base>/production-notes?order_id=` (staff `/api/fulfillment/scan`, floor `/api/public/floor/scan`, kiosk `/api/kiosk/[token]`) → `lib/scan-production-notes.server.ts` (pure shaping in `lib/scan-production-notes.ts`). Pulse is read with the Dashboard share token (`PULSE_SHARE_TOKEN`, helpers in `lib/pulse-share.ts`) through the RPC `dashboard_share_order_notes(p_token, p_order_id)` from Pulse migration `147_share_order_notes.sql`; until that migration is applied, or without the token, only the Workflow notes show. The open order’s column name is highlighted; **Finished: Review Request** is a red tag with white text (not truncated). Clicking another part loads that order in Scan. **Set Up Shipping** is the only shipping action when no portal exists yet. **Reminder Select Shipping** appears only after a `shipping_requests` row exists and the client has not chosen; **Reminder Pickup** only after they chose pickup. **Print shipping slip** and **Download shipping slip** are always shown for a loaded order (first-time artwork rendering of a many-page Final PDF can take minutes, so slip generation waits at most 45 s for it — `ARTWORK_WAIT_MS` in `lib/packing-slip-generate.ts` — then prints without the missing pictures while rendering finishes via `after()`; the three packing-slip routes have `maxDuration = 300`) (`ScanShippingSlipButtons`; same PDF as board packing slip, `POST /api/orders/[id]/actions/generate-packing-slip` without `button_id`). Stale Waiting Approval reminders: `scripts/resend-stale-waiting-approval.ts` resends customer approval (same channel) when last Com. History send is 2+ days old and bumps `job_notifications.created_at`.

**Combo artwork (several labels per SKU).** When the Final PDF pages are an exact multiple of the job card's SKUs (e.g. 5ml Jar + Label Combo 16052-1: 20 SKUs, 40 pages = jar + lid per design), SKU Qty shows "20 SKU" plus "40 labels · 2 per SKU", and the artwork tiles are named after their design with pages side by side: "Design 1 · label 1/2", "Design 1 · label 2/2"… (`lib/scan-artwork-labels.ts`, tested). Before, page N took job-card SKU N's name, so Design 1's lid read "Design 2" and pages 21–40 read "SKU 21…40". The **Print Packing Slip** window and the printed slip use the same grouping (`artworkPagesForSku`): each job-card SKU shows all its labels (jar + lid) side by side, and the printed slip's SKU picture is that SKU's own first label, not page N. Step 1 of that window shows **one tile per SKU** when each SKU has one label, and **one tile per label** ("SKU 1 · label 2/2") when SKUs have several; ticking a label tile ticks its whole SKU, and the header reads "(20 of 20) · 40 labels". Website job-card names "Design N" are shown as **"SKU N"** on Scan, in the window and on the printed slip (`skuDisplayName`); real names stay.

---

## Missing Info workflow

### 1. Designer drops card to Missing Info column

- User drags an order into a column with `kind = 'exception'` (default name: "Missing Info").
- `Board.onDragEnd` calls `POST /api/orders/move`.
- If the column has an enabled automation rule with `config.action = 'notify'` and `notify_type = 'missing_info'`, **or** the column kind is `exception`, the move succeeds and `NotificationPopup` opens.

### 2. Popup — operator fills note + selects channel

- `MissingInfoPopup` shows customer contact (from custom fields + linked customer).
- Channels: **Email**, **SMS** (if Twilio configured), **Manual** (link only, no send). Email/SMS defaults to the customer's saved default (`customers.preferred_channel`: Email / SMS / Both). Toggling chips changes only that send; "Save … as default" (with saved confirmation) changes the default for all the customer's orders. History lists every send of a request with the channels actually used.
- Email shows a read-only preview from `lib/notification-messages.ts` (staff note included).
- Operator clicks Send.

### 3. Email path → Gmail → customer link

- `POST /api/notifications/send` with `type: "missing_info"`, `channel: "email"`.
- `createNotification()` in `lib/notifications.ts`:
  - Inserts `job_notifications` row (`status: sent`, unique `token`).
  - Builds URL: `{NEXT_PUBLIC_APP_URL}/respond/{token}`.
  - Calls `sendNotificationEmail()` → Gmail API (`lib/gmail-send.ts` via `lib/email.ts`), from `noreply@bazaarprinting.com`. Instantly is used only if Gmail is not configured.
  - If neither is set, logs URL to server console.
  - Writes `activity_log` (`notification_sent`).
- Order **remains** in Missing Info column until customer responds.

Staff (including designers) can **Send / Resend** from the Missing Info tab (`components/board/missing-info-tab.tsx`) even when there is no prior notification, the latest history row is an internal note, or the customer already replied.

### 4. Customer opens `/respond/[token]`

- Server calls RPC `get_notification_by_token`.
- Page renders `OrderReview` (full order, SKUs, artwork) + `RespondForm`.
- Customer attaches files via `POST /api/notifications/upload` (token-gated).
- Customer submits note and/or files.

### 5. Response → order moves to target column

- `POST /api/notifications/respond` with `response: "info_submitted"`.
- `respondToNotification()`:
  - Validates token, expiry, requires note or attachment.
  - Moves order to `to_column` on the enabled `notify` + `missing_info` automation rule, **or** a column named **"Customer Replied"** (`customerRepliedColumnId`).
  - **Note:** Default tenant seed has "Returning Tickets" but not "Customer Replied" — configure the automation target column in Settings → Automations, or the order may not move.
  - Sets `job_notifications.status = responded`, stores `customer_note` / `customer_response`.
  - Logs activity.

### 6. Board updates via Realtime

- Order `column_id` change fires Postgres Realtime on `orders`.
- `Board` subscription calls `router.refresh()` — no manual page reload.

**Key files:** `components/board/board.tsx`, `components/notify/MissingInfoPopup.tsx`, `lib/notifications.ts`, `app/respond/[token]/page.tsx`.

---

## Customer Approval workflow

### 1. Card dropped to Customer Approval column

- Target column has `kind = 'approval'` (default: "Customer Approval").
- Same drag + move API as above.
- `NotificationPopup` opens with `type: "customer_approval"` (`ApprovalPopup`).

### 2. Popup — channel + optional note

- Operator selects Email / SMS / Manual. Email/SMS defaults to the customer’s Settings default channel; exclusive Email or SMS updates that default.
- `POST /api/notifications/send` with `type: "customer_approval"`.
- Customer receives link to same `/respond/{token}` page (UI adapts to approval mode).
- The **Approval** tab always shows Email / SMS send or resend (including after Manual follow-up, with no prior send, or after a customer reply). Manual approve remains a separate action.

### 3. Customer reviews proof and decides

- `RespondForm` shows Approve / Not Approved buttons. The SKU 1 intro reads: print proof is ready; approve or not approve each SKU; toggle layers with **SEE LAYERS**.
- Customer may leave a note on rejection.
- Per-SKU proof is **only** the production Final PDF (not ticket screenshots). Each PDF page is one SKU. If that page has several named print layers, **SEE LAYERS** stacks those plates on one proof (ALL shows the combined picture; turning a layer off removes it from the overlay). Photo gallery and other uploads are hidden on approval. Approve / Not approved is per SKU (one PDF page), not per upload. Roll Direction remains an order-details spec (thumbnail), not a proof overlay. pdf.js loads CMaps/fonts from `/api/pdfjs-assets/` (same origin). Preview is allowed while the notification is still the current round (`pending` / `sent` / `responded`). Status `expired` (a newer round replaced the link) still returns **Link expired**. Calendar `token_expires_at` still blocks *submitting* a response.
- **Held approval + Drive Trash.** An approval held until its proof is built ("🕒 Not sent yet · waiting for the proof") never sends if the order's Drive folder is in the Trash — Drive marks everything inside a trashed folder as trashed and Workflow ignores trashed files. The Approval tab then asks `GET /api/orders/[id]/drive-trash` (`lib/drive-trashed-folder.ts` + `.server.ts`, read-only, walks up to the folder that was actually trashed) and shows a red banner naming the folder, who trashed it and when, and the entry reads "🗑 Not sent · Drive folder is in the Trash". The 10-minute "approval still not sent" alert to the sender carries the same reason. Restoring the folder in Google Drive is enough: the approval-previews cron builds the proof and sends within ~2 min (16231-2, 2026-12-29).

### 4a. Approved → card moves per Automations settings

- `respondToNotification` calls `onApprovalResult()` with `result: "approved"`.
- Prefers the Waiting Approval notify rule `to_column`, else `on_approval_result` with `config.result = "approved"`.
- Moves order to that column (this tenant: **Prepress**).
- Notification marked `responded`, `customer_response: "approved"`.

### 4b. Not Approved → card moves per Automations settings

- `respondToNotification` calls `onApprovalResult()` with `result: "rejected"` and the customer note.
- Prefers the notify rule `to_column` on approve (**Prepress**) and `config.rejected_to_column` on reject (**Start (Create Order)**). Request-changes is the same as reject.
- This tenant: **Start (Create Order)**.
- Notification marked `responded`, `customer_response: "changes_requested"`.
- `activity_log` `moved` (when the column changes) plus `rejected` with the note.
- `ApprovalTab` still shows the rejection; the card may show **Rejected** in the new column (`lib/card-badges.ts`).

### Manual staff override

- From `ApprovalTab`: `POST /api/notifications/[id]/manual-approve` forces approved path without customer action.

**Key files:** `components/notify/ApprovalPopup.tsx`, `lib/automation.ts` (`onApprovalResult`), `components/board/approval-tab.tsx`.

---

## Column Notification Rules workflow

Automated, operator-free email/SMS fired whenever a card enters a column.

### 1. Admin sets up a rule

- Settings → Button Automation → **Notification Rules** section.
- Admin configures: name, trigger (`on_enter_column`), target column (or "any column"), recipient (`customer` / `staff` / `both`), email subject/body, SMS body, and optionally a fixed **Contact number** (`sms_to_phone`).
- Rule saved to `notification_rules` table via `POST /api/notification-rules`.

### 2. Order card moves columns

- Any user drags a card to a new column → `POST /api/orders/move`.
- After the DB update succeeds, `fireNotificationRules(orderId, toColumnId, tenantId)` is called **asynchronously** (non-blocking fire-and-forget).

### 3. Rule matching

`lib/fire-notification-rules.ts`:

- Loads all enabled rules for the tenant where `column_id = toColumnId` OR `column_id IS NULL`.
- For each matching rule, loads the order, customer, and staff (`assigned_to` profile).

### 4. Template rendering

- Subject/body/SMS are processed through a simple `{{variable}}` template engine.
- Available variables: `order_number`, `customer_name`, `column_name`, `due_date`, `product`, `tenant_name`.

### 5. Send email

- If `send_email = true` and recipient has an email address.
- Calls `sendTransactionalEmail()` (Instantly) with rendered subject + body.
- Recipient resolution: `customer` → customer email from order; `staff` → `assigned_to` profile email; `both` → both.

### 6. Send SMS

- If `send_sms = true`.
- **Phone override:** if `sms_to_phone` is set on the rule, SMS is sent to that number regardless of recipient setting.
- **Fallback:** otherwise resolves phone from customer (`phone` custom field or customer record) or staff profile.
- Calls `sendSms()` (Twilio).

**Key files:** `lib/fire-notification-rules.ts`, `lib/notification-rules.ts`, `lib/notification-rules.server.ts`, `app/api/notification-rules/`, `app/(app)/settings/button-automation/notification-rules-manager.tsx`.

---

## Team invite workflow

### 1. Admin opens `/settings/team`

- `TeamManager` loads members via `GET /api/members`.

### 2. Enter email + role → Send invite

- `POST /api/members` with `{ email, role, fullName? }`.
- Requires `SUPABASE_SERVICE_ROLE_KEY`.

### 3. Supabase `generateLink` + Instantly email

- `lib/team-invite.ts` → `sendTeamInvite()`:
  - `admin.auth.admin.generateLink({ type: "invite", email })` (does not use Supabase built-in email).
  - Emails `/signup?token_hash=…&type=invite` (or recovery for pending users). Do not send Supabase `action_link` (`/auth/v1/verify`); scanners consume that token.
  - Sends via Instantly (`sendTeamInviteEmail`) or returns `inviteUrl` for manual copy.

### 4. New user accepts invite

- User opens link → `app/(auth)/signup/page.tsx` exchanges token / verifies OTP.
- User sets password on invite flow.
- `memberships` row created for tenant (on invite POST, before signup completes).
- After login, `getTenantContext()` resolves tenant → user lands on `/board`.

**Resend / revoke:** Team manager can resend (`POST /api/members` again) or `DELETE /api/members/[userId]` for pending invites.

---

## Order create workflow

1. User clicks "+" on a column → `CreateOrderModal`.
2. Fills title, custom fields, SKUs, optional artwork (immediate upload on create).
3. `POST /api/orders` → links customer from field values, inserts order + field values.
4. `logActivity` (`created`).
5. Board refreshes; new card appears in column.

---

## Order edit workflow (deferred assets)

1. Click card → `CardDetailModal` loads `GET /api/orders/[id]`.
2. User edits fields / adds SKU artwork — files held in `pendingSkuArtwork` / `pendingOrderAssets` state.
3. On **Save changes** → `PATCH /api/orders/[id]` (skips unchanged customer/field/SKU side work). Asset uploads are deferred until save in the modal, not a second full GET.
4. Avoids full `load()` on each file pick (prevents form reset).

---

## Column automation (non-notification)

When an order enters any column, `onEnterColumn()` (`lib/automation.ts`):

- If the column is Hold (`isHoldColumn`), the board opens **Why is this on hold?** and requires a reason (no skip). `POST /api/orders/[id]/hold-reason` appends Internal notes with the mover’s name and datetime (`Hold (column): …`) and logs `hold_reason` activity. Also writes in-app `user_notifications` (`order_hold`) to the card owner (`orders.created_by`) and teammate Rafayel (matched on `profiles.full_name`). The person who moved the card is skipped.
- Runs enabled `on_enter_column` rules (excluding `notify` actions to avoid loops).
- Single hop — no chaining.

Default seed also includes `on_approval_result` rules for legacy `approvals` table flow.

---

## Legacy approval workflow (`/approve/[token]`)

Older path using `approvals` table and `createApprovalForOrder()`. **Not triggered** by current board notification popups. Still functional for:

- Direct RPC `get_approval_by_token`
- `POST /api/approvals/decide`

New work should use `job_notifications` + `/respond/[token]`.

---

## Deployment

**Last updated: June 23, 2026**

## Prerequisites

| Requirement | Notes |
| --- | --- |
| **Node.js 20+** | Matches Vercel default; repo uses Next 16 |
| **Supabase project** | Postgres, Auth, Storage, Realtime |
| **Instantly account** | Optional; customer + invite emails |
| **Twilio account** | Optional; SMS notifications |
| **Vercel account** | Recommended hosting |
| **Custom domain** | Required for production customer links |

---

## Local development setup

### 1. Clone and install

```bash
git clone <repo-url>
cd Workflow
npm install
```

### 2. Environment

```bash
cp .env.local.example .env.local
```

Fill in:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `NEXT_PUBLIC_APP_URL=http://localhost:3000`

Optional: Instantly and Twilio keys (see `.env.local.example`).

### 3. Supabase database

**Option A — CLI (recommended):**

```bash
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

**Option B — SQL Editor:**

Run `supabase/setup.sql` once in Supabase SQL Editor for a full bootstrap (includes items not in all migrations).

After DDL changes, reload the API schema cache: **Project Settings → API → Reload schema**.

### 4. Supabase Auth redirect URLs

In **Authentication → URL Configuration**, add:

| URL | Purpose |
| --- | --- |
| `http://localhost:3000/**` | Local dev |
| `https://your-domain.com/**` | Production |
| `http://localhost:3000/signup` | Team invite completion |
| `https://your-domain.com/signup` | Production invites |
| `http://localhost:3000/set-password` | Admin-sent password reset |
| `https://your-domain.com/set-password` | Production password reset |

### 5. Supabase Realtime

**Database → Replication** — enable Realtime for the `orders` table.

### 6. Storage buckets

Migrations create:

- `order-assets` (private)
- `column-images` (public)

Verify buckets exist under **Storage** after migrations.

### 7. Run dev server

```bash
npm run dev
```

Visit `http://localhost:3000`, sign up, complete onboarding (create tenant).

### 8. Verify build

```bash
npm run typecheck
npm run lint
npm run build
```

---

## Vercel deployment

### 1. Import project

Connect GitHub repo to Vercel. Framework preset: **Next.js**.

### 2. Environment variables

Add all variables from `.env.local.example` in **Vercel → Settings → Environment Variables**:

| Variable | Environments |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Production, Preview, Development |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | All |
| `SUPABASE_SERVICE_ROLE_KEY` | All (server only) |
| `NEXT_PUBLIC_APP_URL` | Production: `https://your-domain.com` |
| `INSTANTLY_API_KEY` | Production (optional) |
| `INSTANTLY_FROM_EMAIL` | Production (optional) |
| `TWILIO_*` | Production (optional) |

**Critical:** `NEXT_PUBLIC_APP_URL` must match the deployed domain so customer email links work.

### 3. Deploy

Push to `main` or trigger manual deploy. Vercel runs `npm run build`.

### 4. Custom domain

Add domain in Vercel → Domains. Update:

- `NEXT_PUBLIC_APP_URL` to production URL
- Supabase Auth redirect URLs to production domain

---

## Post-deploy checklist

- [ ] Sign up / login works
- [ ] Onboarding creates tenant with default columns
- [ ] Board loads orders; drag-and-drop persists
- [ ] Realtime: second browser tab sees moves without refresh
- [ ] Create order + upload artwork
- [ ] Drop to Missing Info → email sends (or link in logs)
- [ ] Customer `/respond/[token]` loads order review + submit works
- [ ] Drop to Approval → approve/reject moves card correctly
- [ ] Team invite email delivers; signup completes
- [ ] `SUPABASE_SERVICE_ROLE_KEY` not exposed in client bundle
- [ ] Storage downloads work for staff and token-gated customer assets

---

## Production recommendations

1. **Use migrations** for schema changes; keep `setup.sql` in sync for fresh installs.
2. **Monitor Instantly/Twilio** delivery; fall back to manual link copy in UI.
3. **Set token expiry** if required — `token_expires_at` on `job_notifications` [TODO: verify if UI exposes expiry config].
4. **Backups** — enable Supabase point-in-time recovery on paid plan.
5. **Rate limiting** — consider Vercel / Supabase edge limits for public `/api/notifications/*` routes before wide public launch.

---

## Troubleshooting

| Issue | Fix |
| --- | --- |
| `Could not find column X in schema cache` | Run missing migration SQL; reload PostgREST schema |
| Customer links go to localhost | Fix `NEXT_PUBLIC_APP_URL` on Vercel |
| Team invite fails | Add `SUPABASE_SERVICE_ROLE_KEY`; check redirect URLs |
| SMS in dev | Dev script unsets Twilio vars — intentional |
| Board doesn't live-update | Enable Realtime on `orders` |
| `sku_key` errors | Apply `sku_key` section from `setup.sql` |

See `#known-issues` for ongoing gaps.

---

## Known issues

**Last updated: June 23, 2026**

Items identified from codebase audit and production debugging. Verify status before treating as fixed.

---

## Security and reliability fixes (Oct 28, 2026)

- **Invites:** `POST /api/auth/complete-invite` is retired (410). It set a pending invitee's password from just the email. Invitees set their password after opening the emailed invite link, which signs them in.
- **Pulse CRM artwork:** `GET /api/public/order-artwork` accepts only order numbers (`[A-Za-z0-9-]`), searches the Bazaar workspace only (`resolveDefaultFloorTenant`), skips removed orders and returns at most 20.
- **Shipping payment:** checkout re-quotes FedEx/Curri on the server (`lib/shipping-quote.server.ts`) and charges that price; confirm books the selection stored on the paid Stripe session and checks `amount_total` against it.
- **Board moves:** `bypassDropRoles` is honoured only for the approval / missing-info follow-up targets (`lib/follow-up-bypass.ts`), never Finished/Fulfilled.
- **Webhook v2:** the `processed_webhook_events` claim is released when processing fails, so the CRM retry is applied instead of answered "duplicate".
- **Webhook v1:**
  - A CRM re-fire creates line cards that are missing (`missingCrmLineIndexes`: by `crm_line_id`, else item index; staff-removed lines count as covered).
  - Title-only matches must share the order number / CRM id, or be under 90 days old with no ids (`lib/webhook-title-match.ts`).
  - CRM cancels run under the ingest lock and stamp `specs.crm_cancelled_at`; a later re-fire of a cancelled order is not re-created.

## Known bugs / operational issues

### Schema cache out of sync

After applying SQL manually, PostgREST may return errors like:

```
Could not find the 'sku_key' column of 'assets' in the schema cache
Could not find the 'updated_at' column of 'customers' in the schema cache
```

**Fix:** Run the correct migration (or `setup.sql` section), then **Supabase Dashboard → Settings → API → Reload schema**.

### Migration numbering gap

Migrations jump from `0009` to `0011` (no `0010_*.sql` in repo). Historical duplicate `0008` files caused some migrations to be skipped in older setups.

### `sku_key` not in migrations

`assets.sku_key` exists in `supabase/setup.sql` but **not** in `supabase/migrations/`. Fresh `db push` may miss this column until manual SQL is applied.

### `drop_in_roles` / `drop_out_roles` not in migrations

Column permission arrays are in `setup.sql` only. App types and `lib/permissions.ts` expect them; DB may lack columns if only migrations were applied.

**Normalization:** `lib/columns.ts` exports `parseDropRoles()` and `effectiveDropRoles()` to handle legacy rows where the column stored all roles instead of `null` (meaning "everyone"). Use these helpers instead of reading the raw array.

**Drag permission note:** `lib/permissions.ts` provides `canDragInColumn()` which returns `true` if the user has either `drop-out` or `drop-in` permission for a column — this allows reordering cards within a column even when drop-out is restricted.

### Extended `member_role` enum

App `Role` type includes `preprod_owner`, `prepress`, `designer`, `account_manager`. DB enum may only have `admin` / `member` unless extended via `setup.sql`. [TODO: verify migration for enum extension]

### Missing-info fallback column name mismatch

`customerRepliedColumnId()` in `lib/notifications.ts` looks for a column named **"Customer Replied"**, but `create_tenant()` seeds **"Returning Tickets"** instead. If no `notify` automation rule defines `to_column`, customer missing-info responses may not move the card. **Workaround:** set target column in Settings → Automations for the missing-info notify rule, or add/rename a column to "Customer Replied".

### Board crash from wrong function args

`customerNameFromOrder(order, fieldValues, customFields)` argument order matters. Swapping `customFields` and `fieldValues` caused runtime `ORDER_QTY_FIELD_NAME is not defined` style errors. Fixed in `order-card.tsx` — regression test recommended.

---

## Features planned / not built

| Item | Status |
| --- | --- |
| `comments` table / in-app comments | Not implemented |
| Realtime on `job_notifications` | Only `orders` subscribed |
| Customer CRUD API | Intentionally returns 403; customers auto-derived |
| Token expiry UI in settings | Column exists; operator UI may not configure expiry |
| Chained automations | Single-hop only (`onEnterColumn`) |
| Mobile-optimized board | Desktop-first Kanban |
| Audit export / reporting | `GET /api/analytics` added; full dashboard in `AnalyticsDashboard.tsx` |
| Column notification rules | **Implemented** — `notification_rules` table + `fireNotificationRules` + Settings UI |
| Fast action buttons | **Implemented** — `button_automations` table + trigger API + `FastActionButtonBar` on cards |
| Column visibility per role | **Implemented** — `visible_to_roles` / `visible_to_users` on `board_columns`; `lib/check-visibility.ts` |

---

## Tech debt

### Dual approval systems

- **Current:** `job_notifications` + `/respond/[token]` + `NotificationPopup`
- **Legacy:** `approvals` + `/approve/[token]` + `createApprovalForOrder()` in `lib/automation.ts`

`createApprovalForOrder()` is **defined but unused** by the main board flow. Consolidate or remove legacy path.

### Session refresh

`middleware.ts` at project root calls `updateSession()` on every request (matched by the `config.matcher`). Auth is also enforced in server layouts (`getTenantContext`) and per-route checks as a fallback.

### `setup.sql` vs migrations drift

`setup.sql` is a superset of migrations (sku_key, drop roles, extended RPCs, manual channel). Risk of environments diverging.

### README vs code

README still describes legacy approval-on-enter-column behavior; primary flow is notification popups + `job_notifications`.

### Activity log trimming

`trimActivityLog` keeps a fixed limit per order (`ACTIVITY_LOG_LIMIT`); older entries deleted silently.

### Edit modal complexity

`card-detail-modal.tsx` is large; deferred upload state (`pendingSkuArtwork`, etc.) is easy to break when adding new asset types.

---

## Security items before public launch

| Item | Risk | Mitigation |
| --- | --- | --- |
| Public notification routes | Token brute-force | Tokens are UUIDs; consider rate limiting |
| Service role key | Full DB bypass | Server-only; never `NEXT_PUBLIC_*` |
| Storage signed URLs | Time-limited leak | Short TTL on staff signed URLs |
| RLS on all tables | Data leak | Audit new tables for `tenant_id` + policies |
| Customer upload | Malware / size | [TODO: verify] upload size limits and MIME checks |
| Invite links | Account takeover | Short-lived Supabase invite tokens |
| SMS cost abuse | Twilio charges | Dev script unsets Twilio; prod needs rate limits |

---

## Testing gaps

- No automated test suite in repo (`package.json` has no `test` script).
- Critical paths (notification respond, move + automation, invite) are manual-test only.

---

## Documentation maintenance

When changing schema or API:

1. Add migration file (sequential number).
2. Update `supabase/setup.sql` if used for greenfield installs.
3. Update `docs/DOCUMENTATION.md` (root `CLAUDE.md` is only a pointer).
4. Reload PostgREST schema after deploy.

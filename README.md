# FieldLink

A field-services marketplace: clients post work orders, verified technicians bid, the client assigns one,
and both sides track tasks, messages and reviews until the job is closed.

**Status:** local MVP with an imported technician directory. The built-in payments area is a bookkeeping ledger only; it does not move real money.
The name is a placeholder — set `BRAND_NAME` or rename it in `lib/view.js`.

## Requirements

Node.js **22.13 or newer**. There are **no npm dependencies**: it uses Node's built-in `node:sqlite`,
`node:http` and `node:crypto` (scrypt password hashing).

## Run it

```bash
npm start        # imports the bundled technician directory into a fresh database, then starts the site        # http://localhost:3000
npm test         # end-to-end test suite (boots the app in memory)
```

On Windows PowerShell, use `npm.cmd start` if script execution blocks `npm.ps1`. On a fresh database, the start command imports the bundled Excel directory (7,331 records), creates the first admin, and prints the admin password once. The Excel import is idempotent and runs only when no imported profiles exist. Imported profiles are directory records, not login accounts; they cannot sign in until a future profile-claim/password setup flow is implemented. The source spreadsheet's `Verified` value is preserved as a source status and is not an independent FieldLink background check.
Set `ADMIN_EMAIL` / `ADMIN_PASSWORD` to choose them yourself.

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | HTTP port | `3000` |
| `DB_FILE` | SQLite file | `data/app.db` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first admin account | `admin@example.com`, random |
| `BRAND_NAME` | site name | `FieldLink` |
| `NODE_ENV=production` | enables `Secure` cookies (serve over HTTPS) and blocks `seed.js` | — |

## What's in it

**Clients:** dashboard stats, create/edit/publish/cancel work orders, task checklists, review bids and assign
a technician, message bidders, mark complete, leave a review, and a redesigned technician directory with keyword,
category, skill, work-order location, country/state, hourly-rate, availability and rating filters. Saved and blocked
profiles are accessible from the directory tabs. Technician profiles include a focused profile header, skills,
reviews, rates and privacy-aware contact details.

**Technicians:** profile (headline, bio, rate, location, skills), job board with filters, bid / withdraw,
assignments with task checklist, messaging, notifications.

**Admins:** verification queue, user list (verify / unverify / suspend / reactivate), all work orders, categories, and the full technician directory/search (same keyword, category, skill, country/state, rate, availability, and rating filters available to clients). Admin navigation and the global search now link to technician search. Admin work orders have refined filters for keywords/WO ID, status, client, technician, city, state, category, created-date range, and min/max rate/budget.

**Rules worth knowing**
- Imported directory records appear in client search even when the spreadsheet marks them unverified; those profiles are clearly labelled and cannot be invited/offered work until verified. New self-registered technicians remain hidden until admin verification.
- Contact details (email/phone) are hidden until a technician is assigned to the work order.
- A work order can only be completed when every task is done; one review per completed work order.
- Accepting a bid assigns the technician, sets the work order to *running*, declines the other bids and notifies everyone.

## Layout

```
server.js            entry point, wiring, first-admin bootstrap
lib/app.js           HTTP server: router, sessions, CSRF, static files, security headers
lib/db.js            SQLite schema + categories seed
lib/auth.js          password hashing, sessions, login throttling
lib/view.js          auto-escaping HTML templates and layout
routes/public.js     home, signup, login/logout
routes/workorders.js work orders, bids, tasks, messages, reviews
routes/people.js     technician search/profile, dashboards, inbox, alerts, admin
public/style.css     design system: tokens, components, motion, five themes
public/app.js        progressive enhancement: scroll reveal, drawer, quick view, theme sync
public/theme.js      applies the saved theme before first paint
test/e2e.js          end-to-end tests
seed.js              demo data (dev only)
```

## Design system

`public/style.css` is one token-driven file. All five themes (light, classic, dark black, navy blue, dark grey) only
redefine `:root` tokens; no component contains a hard-coded colour.

- **Type:** Archivo (display) and Instrument Sans (body), loaded from Google Fonts in `lib/view.js`. Metric-matched
  fallback faces keep layout shift near zero while they load. Sizes use `clamp()` tokens (`--fs-*`).
- **Motion:** only `transform` and `opacity` are ever animated. Hover highlights are overlay layers whose opacity fades in.
  Scroll reveals use `IntersectionObserver` and are staggered per batch. Hidden pre-reveal states exist only under the
  `.fl-js` class that `theme.js` adds, so pages stay fully visible without JavaScript.
  `prefers-reduced-motion: reduce` removes all movement.
- **Navigation:** the mobile drawer is a CSS checkbox (works without JS); `app.js` adds keyboard access, Escape to close and a focus trap.
- **CSP:** the policy in `lib/app.js` allows exactly two extra origins for the fonts: `fonts.googleapis.com` (styles) and
  `fonts.gstatic.com` (font files). To self-host the fonts instead, drop the font files in `public/`, add `@font-face`
  rules, remove the two `<link>` tags in `lib/view.js` and delete those two origins from the CSP.

## Design system

`public/style.css` is a single token-driven stylesheet ("Dispatch Board"): concrete surfaces, slate ink and a hi-vis orange accent. Five themes (light, classic, black, navy, grey) only change `:root` tokens.

- **Fonts:** Archivo (display) and Instrument Sans (body) load from Google Fonts via `lib/view.js`. The CSP in `lib/app.js` allows only `fonts.googleapis.com` (styles) and `fonts.gstatic.com` (font files). Metric-matched fallbacks keep layout shift near zero while they load; remove the two links and the CSP additions to go fully self-hosted.
- **Motion:** animations use `transform` and `opacity` only. Hidden "before reveal" states exist only under `.fl-js`, which `public/theme.js` sets, so pages work without JavaScript. `prefers-reduced-motion` disables all movement.
- **Navigation:** the mobile drawer is a CSS checkbox (works without JS); `public/app.js` adds keyboard access, Escape, a focus trap and scroll lock. The theme picker appears in the header, the drawer (phones) and the public footer (phones), each with its own id and the shared `.theme` class.

## Security notes

CSRF tokens on every POST; HttpOnly + SameSite=Lax session cookies (session id rotates on login);
scrypt password hashes; parameterized SQL only; all output HTML-escaped; login throttling; CSP and
other security headers; role and ownership checks on every route.

## Directory data limitations

The supplied workbook contains 7,331 rows and 11 columns: contractor ID, name, email, phone, job category (some rows contain a residential address instead),
hourly rate, verified flag, city, state, country and availability. It does not contain profile photos, review
history, a separate multi-skill list, applicable tools, latitude/longitude or a distance coordinate. FieldLink
therefore uses generated initials avatars when no photo exists, derives a directory category from the job category,
and does not invent reviews, tools or mileage. Selecting a work order narrows results to its city/state when those
fields are available. Exact radius filtering needs technician coordinates or a geocoding source.

## Not built yet (suggested next steps)

1. **Payments / escrow** — use Stripe Connect or similar rather than holding funds yourself.
2. Email notifications and password reset (needs an email provider).
3. Technician ID/background-check verification (today "verified" is a manual admin flag).
4. Schedule-change and budget-change requests on running work orders.
5. File uploads (photos, sign-off sheets) and document storage.
6. Moving to Postgres and a process manager / reverse proxy for production.


**Cleaned directory data:** Address-like values mistakenly placed in Job Category are separated into Address where recognizable. No biography column exists in the source, so biographies are left blank rather than being populated with address data. The directory pagination now uses numbered page links.

## Safe standalone copy

This delivered folder is a separate project copy. It does not include your original database file. On first run it creates a local `data/app.db` in this folder only. Keep the original project/database unchanged. Imported technician addresses are sensitive source data; review access controls before deploying publicly.


### Corrected location data
This ZIP contains the revised technician dataset with location fields normalized from the source workbook. Extract it to a **new folder** and start it there so the app uses a fresh database. Your previous project and database are not touched.


## Location data repair (v3)
The technician data has been normalized from the Excel source. Address-like values in Job Category were moved to Address, and state/region was extracted from those addresses when identifiable. Start this folder in a fresh location to avoid reusing an earlier local database.


## Updated location categorization
This version uses the residential-address text in the Excel `Job Category` column to extract state/region and cleanly separate address from technician category. Please extract into a new folder and use a fresh local database.


## Full location cleanup
This build reconstructs technician locations from the original Excel file and cleans Address, City, State/Region, Country, and Job Category. Import it in a fresh folder/database. See `IMPORT_REPORT.md` for counts and limitations.


## Full location cleanup
This build rebuilds technician location fields from the original Excel workbook, normalizing Address, City, State/Region, Country, and Job Category. Use a fresh folder and database. See `IMPORT_REPORT.md` for validated counts and source limitations.

## Client technician contact visibility update

Technician profile contact fields (phone and email) are now visible to signed-in clients on the technician profile, without requiring a prior work-order assignment. Admins continue to see them as before. Imported technicians show their imported contact email when available; registered technicians show their account email. Missing phone/email values display as not listed.

This change intentionally makes technicians' profile contact details available to all client accounts that can access the technician profile.

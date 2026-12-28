# Pahunch

Exact needs for NGOs, with proof. Surplus food moved to shelters while it is fresh.

Live: https://pahunch.rutvi-rupani-2024.workers.dev
Demo (no sign-up): https://pahunch.rutvi-rupani-2024.workers.dev/app#/demo

## Who it is for

- **NGOs, schools, shelters, old-age homes, community kitchens** that need specific things and want help moving surplus food.
- **Donors**: people, families, housing societies, colleges and company CSR teams.
- **Food donors**: caterers, banquet halls, wedding hosts, restaurants, office canteens.
- **Volunteers** with a bike, car or tempo.

## What it does

1. **Exact needs, with proof.** An NGO posts exactly what it needs ("12 school bags, class 5, Wada"). A donor pledges all or part, drops it off, sends it by courier or buys it from the NGO's own shopping list, and gets a pledge slip with a code. The NGO marks it received and adds a proof photo. The donor sees exactly where the gift went. Partial pledges add up and can never go over the quantity asked for, even when two people pledge the last items at the same moment.
2. **Surplus food within the pickup window.** A caterer posts "80 plates veg pulao, Andheri West, pickup by 11:30 pm" after a short safety checklist. Verified NGOs in that city that accept cooked food see it live and claim only what their kitchen can take; two shelters can share one post. A volunteer of the claiming NGO takes the pickup like a delivery job. Status moves live for everyone: posted, claimed, volunteer on the way, picked up, delivered with the number of people served, with photos. A countdown runs, and posts nobody could take close with a plain "No one could take it in time".
3. **Volunteers** join an NGO by invite link, set their area, vehicle and free time, see open pickups, accept, drop a pickup if they cannot go, and mark it done. The NGO admin sees who did what.
4. **Impact** for every NGO, donor and team: meals rescued, kg, items given, people fed, proof photos, a timeline, a printable report and a CSV export for CSR reports. Every NGO gets a public page with its needs and a QR code, made for sharing on WhatsApp.
5. **Team giving**: a company, society or college makes a team, members pledge under it, and the team gets one combined report.
6. **Platform review**: a reviewer checks each NGO from a queue (Darpan ID, 12A, 80G, phone). Unverified NGOs are clearly marked and cannot claim food. Suspended NGOs are hidden and their open food claims go back to other shelters.

Hindi, English and Gujarati throughout. Works on cheap Android phones and slow networks: no framework, the whole site is about 50 KB gzipped, the app shell stays on the phone, and a pledge slip opened once can be shown at the drop-off desk with no signal.

## Rules it keeps

- No money goes through Pahunch. Gifts of goods do not get 80G tax receipts, and the app says so.
- Child protection: every proof photo upload asks the person to confirm no child's face is shown unless a guardian agreed. Photos are private to the donor and the NGO unless the NGO makes them public. Phones re-encode photos before upload and the server strips JPEG location data.
- Contact phone numbers and full pickup addresses are shown only to the NGO that claimed the food and its volunteer.
- No email or SMS provider: an in-app inbox with live updates, phone notifications (web push, free), and WhatsApp share links for every slip, pickup and public page. A push carries no message; the phone fetches it through the signed-in API, so nothing private passes through the browser maker's push service.
- An NGO's shopping link is shown to donors only after a reviewer has verified the NGO. A demo NGO's page is seen only inside that visitor's demo.
- A pledge, food post, need, organisation or photo sent twice (a double tap, or a retry on a slow network) is saved once.
- Anyone can delete their account. Their open pledges are cancelled so the items count as needed again; gifts already received stay in the NGO's records without their name.

## Demo

`/app#/demo` gives each visitor their own sample space: a Mumbai night shelter, a Palghar village school, a community kitchen, a caterer with an open surplus post and a pickup already on the way, a donor in a housing society team, and a pending NGO in the review queue. Pick a role and switch any time. Everything in it is marked as a demo, is invented, and is deleted after 24 hours.

## How it is built

- **Cloudflare Workers** (free plan): static pages in `public/`, the API in `src/worker.js`.
- **Neon Postgres** over its HTTPS SQL endpoint with plain `fetch` (`src/db.js`). The Worker connects as `pahunch_app`, a least-privilege role (`migrations/002_app_role_grants.sql`).
- **Durable Objects** (SQLite-backed, free plan): `Hub` holds every live connection with the hibernation API and sends "this changed" nudges; `Vault` keeps photo bytes per organisation; `Hasher` runs scrypt for passwords; `Limiter` counts API requests per address (300 a minute) so a flood from one address is turned away before it reaches the database.
- **Web push** with VAPID (`src/push.js`): pushes go only to the browser makers' push services, never to an address a user supplies. Photos lose EXIF, XMP, text and location data on the server for JPEG, PNG and WebP (`src/image.js`).
- **Gemini** (optional) fills the post-a-need form from one sentence in any language. User text is passed as data; calls are limited per person and per address; without a key the form works as normal and says so.
- Auth: email and password with scrypt, HttpOnly SameSite cookies, a custom header on every write to stop cross-site requests, and a recovery code shown once at sign-up for password reset.
- Every row lives in a space (`main`, or one demo space per visitor), so demo data can never mix with real data.

## Run it yourself, free

1. Create a Neon project, run `migrations/001_init.sql` as the owner, create a login role `pahunch_app` with a password, then run the other files in `migrations/` in order.
2. In `wrangler.jsonc` set `APP_ORIGIN` to your address.
3. `npx wrangler@4.20.0 deploy`, then set secrets: `DATABASE_URL` (the `pahunch_app` connection string), `IP_SALT` (any long random text), and optionally `GEMINI_API_KEY` and `VAPID_PRIVATE_JWK` (a P-256 private key as JWK, for phone notifications).
4. Make a platform reviewer: sign up in the app, then run `update users set is_admin = true where email = 'you@example.com';` as the database owner.

## Business model (not built)

Free for NGOs and donors. Later: paid plans for companies (CSR dashboards, employee giving drives, audited impact reports) and sponsored food-rescue zones by city.

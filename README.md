# Pahunch

NGOs post exactly what they need and donors get a photo when it arrives. Extra cooked food goes to a verified shelter nearby while it is still fresh.

- Live: https://pahunch.rutvi-rupani-2024.workers.dev
- Try it without signing up: https://pahunch.rutvi-rupani-2024.workers.dev/app#/demo

## Who it is for

- **NGOs, schools, shelters, old-age homes and community kitchens** that need specific things and can use extra food.
- **Donors**: people, families, housing societies, colleges and company CSR teams.
- **Food donors**: caterers, banquet halls, wedding hosts, restaurants and office canteens.
- **Volunteers** with a bike, car or tempo.

Anyone can sign up. Every NGO and every giving team gets its own space; nothing is tied to one organisation.

## What it does

### Exact needs, with proof

1. An NGO posts exactly what it needs, for example "12 school bags, class 5, Wada". It can type one sentence in any language and have the form filled in for it.
2. A donor pledges all of it or part of it, and chooses drop-off, courier or the NGO's own shopping list.
3. The donor gets a pledge slip with a code. It can be printed or shared on WhatsApp, and once opened it also opens with no signal.
4. The NGO finds the pledge by its code, marks it received (fully or partly, or "did not arrive") and adds a proof photo.
5. The donor sees exactly where the gift went. The need closes by itself when everything has arrived.

Pledges add up and can never go over the quantity asked for, even when several people pledge the last items at the same moment.

### Extra food, while it is fresh

1. A caterer posts the food after a short safety checklist. Only food cooked in the last 4 hours can be posted, and pickup must end within 4 hours of cooking.
2. Verified NGOs in the same city that accept cooked food see it live and claim only what their kitchen can serve. Two shelters can share one post.
3. A volunteer of the claiming NGO takes the pickup like a delivery job, marks it picked up and delivered with photos, and records how many people ate.
4. Everyone sees each step live. Pickups nobody collected are marked "Missed", and posts nobody could take say "No one could take it in time".

Phone numbers and full addresses are shown only to the NGO that claimed the food and its volunteer.

### Also

- **Volunteers** join an NGO by invite link, set their vehicle, area and free time, and can drop a pickup they cannot do. The NGO admin sees who did what.
- **Impact pages** for every NGO, donor and team: items given, meals rescued, people fed, proof photos, a timeline, a printable report and a CSV export for CSR reports.
- **Public NGO page** at `/n/<name>` with open needs, a QR code and WhatsApp sharing.
- **Team giving**: a company, society or college makes a team, members pledge under it, and the team gets one combined report.
- **NGO review**: a reviewer checks each new NGO (Darpan ID, 12A, 80G, phone) and verifies, rejects with a reason, suspends or reinstates it. Unverified NGOs are clearly marked and cannot claim food. A suspended NGO is hidden, its food claims go back to other shelters, and its donors are asked to hold their items.
- **Inbox and phone notifications** for every step, in the person's language.
- **Accounts**: sign up, sign in, reset the password with a recovery code shown once at sign-up, sign out on other devices, and delete the account.

Hindi, English and Gujarati throughout. Made for cheap Android phones and slow networks: no framework, about 50 KB gzipped, and the app shell stays on the phone.

## Rules it keeps

- No money goes through Pahunch. Gifts of goods do not get 80G tax receipts, and the app says so.
- Child protection: every photo upload asks the person to confirm that no child's face is shown, or that a guardian agreed. Photos are private to the donor and the NGO unless the NGO makes one public. Location data is removed on the phone and again on the server.
- An NGO's shopping link is shown to donors only after a reviewer has verified the NGO.
- A pledge, food post, need, organisation or photo sent twice (a double tap, or a retry on a slow network) is saved once.
- Deleting an account cancels its open pledges, so the items count as needed again. Gifts already received stay in the NGO's records without the person's name.
- Every write needs a custom header and a same-origin check, so other sites cannot act for a signed-in person. Daily limits cover sign-up, sign-in, reset, pledges, food posts, claims, photos, invites, demos and AI, and a flood guard turns away more than 300 API requests a minute from one address.

## How the demo works

`/app#/demo` gives each visitor their own sample space with a Mumbai night shelter, a Palghar village school, a community kitchen, a caterer with an open food post and a pickup already on the way, a donor in a housing society team, and a new NGO waiting for review. Pick one of six roles (shelter, school, donor, caterer, volunteer, reviewer) and switch any time. Everything you do there is real inside your copy: claim the food, mark the pickup delivered, receive a pledge, verify the NGO.

Demo data is invented, marked as a demo on every screen, never mixed with real data, and deleted after 24 hours or when you leave the demo. A signed-in person who opens the demo goes back to their own account when they leave it.

## How it is built

- **Cloudflare Workers** (free plan): static pages in `public/`, the API in `src/worker.js`. Plain HTML, CSS and JavaScript with no build step and no runtime dependencies.
- **Neon Postgres** over its HTTPS SQL endpoint with plain `fetch` (`src/db.js`). The Worker connects as `pahunch_app`, a role that can read and write rows but cannot create or change tables (`migrations/002_app_role_grants.sql`).
- **Durable Objects** (SQLite-backed, free plan):
  - `Hub` holds the live WebSocket connections using the hibernation API and sends "this changed" nudges.
  - `Vault` keeps photo bytes, one per organisation.
  - `Hasher` runs scrypt for passwords.
  - `Limiter` counts API requests per address.
  - `Clock` sets an alarm for when the next food window closes, marks missed pickups and tells donors when no one could take their food, even if nobody has the app open.
- **Web push** with VAPID (`src/push.js`). A push carries no message; the phone fetches the newest inbox item through the signed-in API.
- **Gemini** (optional) fills the post-a-need form from one sentence. The sentence is treated as data, calls are limited per person and per address, and without a key the form works as normal and says so.
- Every row belongs to a space (`main`, or one space per demo visitor).

## Run it yourself, free

You need a free Cloudflare account and a free Neon project.

1. In Neon, run `migrations/001_init.sql` as the database owner.
2. Create the app's login role as the owner: `create role pahunch_app with login password '<a long random password>';`
3. Run `002_app_role_grants.sql`, `003_hardening.sql`, `004_push.sql` and `005_app_role_guards.sql`, in that order, as the owner.
4. In `wrangler.jsonc`, set `APP_ORIGIN` to your Worker's address. Change the `connect-src` address in `public/_headers` to match.
5. Deploy: `npx wrangler@4.20.0 deploy`
6. Set the secrets with `npx wrangler@4.20.0 secret put <NAME>`:
   - `DATABASE_URL`: the Neon connection string for `pahunch_app`.
   - `IP_SALT`: any long random text.
   - `GEMINI_API_KEY` (optional): for "Fill from one sentence".
   - `VAPID_PRIVATE_JWK` (optional): for phone notifications. Make one with
     `node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(k=>crypto.subtle.exportKey('jwk',k.privateKey)).then(j=>console.log(JSON.stringify(j)))"`
7. Make yourself a reviewer: sign up in the app, then run this as the database owner:
   `update users set is_admin = true where email = 'you@example.com';`
   Until someone is a reviewer, new NGOs wait in the queue as "Not verified yet".

Migrations are plain `.sql` files and only ever add things.

## Not built yet

- No map or address search. Distance shows only when a location was shared, and "nearby" means the same city.
- All live connections go through one Durable Object. That is fine for launch; split it by city if use grows.
- The members list shows the first 300 people.
- The Hindi and Gujarati wording still needs a read by a native speaker.

## Business model (not built)

Free for NGOs and donors. Later: paid plans for companies (CSR dashboards, employee giving drives, audited impact reports) and sponsored food rescue by city.

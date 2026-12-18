# Dhour Shweir Bungalows

The guest site offers stays at B1, B2, and B3. Guests check a time, submit a request, and follow up on WhatsApp. The owner confirms after receiving Whish payment. Supabase stores bookings and availability.

## Preview

Run `python -m http.server 3000` from the repository folder. Open http://localhost:3000/ for the guest site and http://localhost:3000/admin.html for the owner dashboard. Use HTTPS or localhost for browser-generated booking references.

## Hosting

Cloudflare Workers serves the site from the personal GitHub repository. Connect the main branch as the production branch and deploy with npx wrangler deploy. The repository uses static assets, so a build command is unnecessary. Only the files allowed in .assetsignore are deployed.

To update a cabin photo, replace its matching entrance image in the assets folder, then push the change to main. Workers Builds deploys the updated files without modifying the booking database.

## Connect Supabase

1. Apply the SQL migration in `supabase/migrations` to a dedicated project.
2. Set the project API URL and **publishable** API key in `booking-config.js`. Store database credentials and secret keys outside the repository.
3. In Supabase Auth, set up the owner's verified email and password account. Disable public sign-ups and add the approved email to `booking_private.owners` using the SQL editor. For example, `insert into booking_private.owners (email) values ('owner@example.com');`.
4. Sign in at `/admin.html`. Submit and confirm a test request. Check that the same bungalow and time becomes unavailable, then cancel the test booking to release its slot.

## Booking rules

- Times use Asia/Beirut. Overnight periods last 24 hours and day use lasts 8 hours. The guest selects the arrival time.
- B1 includes 2 guests; B2 and B3 include 4 each. Each additional guest costs $25 per booking year-round, for day use and overnight stays, subject to approval. Parties over the existing online request limit (2/4/6) are referred to WhatsApp.
- The database applies capacity and pricing rules. Confirmed stays and owner blocks reserve their slot. Pending requests can overlap until one is confirmed.
- Christmas Eve and New Year's Eve requests go through WhatsApp for a separate quote.
- Guest details stay in a private database schema. The guest receives a reference after Supabase accepts the request.
- The site offers WhatsApp when booking is unavailable. Supabase Free can pause after a week of low activity. Supabase paid plans prevent inactivity pausing. [Supabase project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)

## Owner guest records

Under Manage bookings, use Edit guest details on a booking. A guest correction preserves the agreed total, payment, status, dates and bungalow. If someone else updated the record, reopen it first. Blocks have no customer details.

Email and WhatsApp permission is recorded separately per contact, across stays. Record only explicit opt-ins. To withdraw permission, uncheck the channel and save while the original address or number is still on the booking. Changing an address does not revoke consent for the previous address. Use consistent international phone numbers.

Download customers & bookings creates a CSV on the device where you confirm the download. Use a trusted device. History contains one row per booking across all statuses, excluding blocks and private notes. Use the separate opt-in lists for offers. Import phone columns as text. The leading apostrophe protects spreadsheet values. Each opt-in list keeps the latest booking name for that contact. Re-export before use to pick up withdrawals.

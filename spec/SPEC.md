# CarKeptRight redesign spec

## Goal
Keep every household car maintained with the fewest taps. Built for the owner's family first, sellable later.
Version one is done when the family uses it for one month instead of their spreadsheet. Then: one paying stranger.

## Approach
Keep the existing engine (accounts, Supabase rules, Stripe test mode, VIN decode, reminders, receipt photos,
warranties on purchases, PDF, buyer links). Replace the screens and add what is below. No regressions.

## Users
- Owner: all cars, controls access.
- Family member: own login, only the cars granted to them, opens on their own car.

## Must haves (pass or fail)
1. Car screen with switcher. PASS: app opens on my own car; switching cars is one tap.
2. Due cards show last done (date and miles), next due (date and miles, whichever first), status in words.
   PASS: due soon within 500 mi or 30 days, overdue past either. Never logged shows "Last done?", not "Overdue".
3. Own targets. PASS: change oil from 7,500 to 5,000 mi; due point updates; card says "My target";
   one tap returns to "Standard".
4. Logging service or a fill up. PASS: saving updates odometer and every matching due card. Undo works.
5. Fill ups with MPG. PASS: MPG = miles since last fill / gallons; first fill shows no MPG.
6. History with search, edit and delete. PASS: searching "oil" finds an entry that logged oil with other work.
7. Costs and MPG screen. PASS: totals equal the sum of entries.
8. Tire life. PASS: 60,000 rated, installed at 40,000 shows due at 100,000 and miles left.
9. Tire pressure front and rear. PASS: shows a labeled default until a sticker value is saved.
10. Factory warranty end date and miles per car. PASS: warns 90 days or 3,000 mi before either limit.
11. Recall alerts from the free NHTSA recalls service by year, make and model. PASS: open recall shows on the
    car screen with "check your VIN with a dealer"; a failed lookup never says "no recalls".
12. Family access per person per car: None, View, Add, Manage. PASS with two test accounts:
    None sees nothing (also not through the database API); View cannot write; Add logs fill ups and service
    and edits only own entries; Manage edits targets and car details. Only the owner grants access or deletes a car.
13. AI scans (Premium): receipt, door sticker, owner's manual maintenance page. PASS: AI fills fields, nothing
    saves until confirmed; unreadable photo shows retake or type it in; a free account is refused by the SERVER;
    the AI key exists only as a Supabase function secret.
14. Import the existing Google Sheet as CSV. PASS: preview with row count, nothing saves until confirmed,
    importing twice does not duplicate.
15. Existing features still work: VIN add, email reminders, purchases and receipts, PDF, buyer link,
    account page, delete account.

## Plans
- Free: 1 car, manual logging, reminders, MPG, existing limits (10 receipt photos, 3 purchases).
- Premium: the existing "plus" plan renamed on screen. Adds AI scans, up to 5 cars, family sharing.
  Family members use the owner's plan; they do not pay.
- Keep current prices ($3.99 a month, $29.99 a year). Stripe stays in test mode.
- The owner's household is set to plus by a database change, not by paying.

## Data changes (new migration)
- vehicle_access(vehicle_id, email, user_id, level).
- Rows on a shared car keep user_id = car owner and add created_by = who logged it, so existing owner checks
  and plan limits keep working. Update access rules for every table AND receipt photo storage.
- fuel_logs table.
- schedule_items: custom_miles, custom_months (empty means standard).
- vehicles: psi_front, psi_rear, tire_installed_miles, tire_rated_miles, warranty_end, warranty_miles.

## AI scans
One Supabase Edge Function. Model claude-haiku-5-5 (reads images). Check login, plan and car access first.
Cap scans per account per month (start at 100). Return structured fields; flag unsure ones.

## Edge cases
- Odometer lower than last reading: warn, allow (never block).
- Two people log the same service: both kept, either can be deleted by someone allowed to.
- No signal: keep the typed form and say it did not save.
- Removing someone's access keeps their past entries on the car.
- Electric cars: no oil items.
- Reminders go to the owner and anyone with Add or Manage on that car.

## Not in version one
Text reminders, car diagnostics plug ins, shop booking, tread depth, App Store release and in app purchase,
trip tracking.

## Build order (stop after each)
1. New look, car switcher, due cards, item screen with own targets (items 1 to 4)
2. Fill ups, history, costs (5 to 7)
3. Tires, warranty, recalls (8 to 11)
4. Family access (12)
5. AI scans (13)
6. Sheet import and full regression (14, 15)

## Screens not drawn in the mockup
Recall banner, history search box, "Last done?" card, login, add car, account/plan. Follow DESIGN.md.

## Owner to do (only Mark can)
- Buy a domain and verify it in Resend before inviting family (their emails will not arrive otherwise).
- Before slice 5: create an Anthropic API key in the Claude Console and put it in .secrets.env himself.

## Open questions
- Export of the Google Sheet (needed for slice 6).

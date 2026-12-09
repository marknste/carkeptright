# How to run CarKeptRight

A plain English guide to your business: where everything lives, what it costs, how to update the app, and how to start taking real payments.

## 1. The big picture

CarKeptRight is a web app. People open it in their phone's browser and can add it to their home screen like a normal app. No app store is involved.

Four free services work together:

| Service | What it does | Where to log in |
|---|---|---|
| **GitHub Pages** | Hosts the app itself (the screens people see) | github.com, project `marknste/carkeptright` |
| **Supabase** | Stores accounts, cars, records and receipt photos. Runs the small server programs (payments, reminders, buyer links) | supabase.com, organization **CarKeptRight** |
| **Stripe** | Takes subscription payments | stripe.com, account **CarKeptRight** (currently the sandbox) |
| **Resend** | Sends reminder, signup and password reset emails | resend.com |

The free U.S. government NHTSA service decodes VINs. It needs no account.

**Live address:** https://marknste.github.io/carkeptright/

**Project folder on your Mac:** Desktop, then Claude Code, then `carkeptright`

## 2. What it costs

| Service | Free allowance | When you'd pay |
|---|---|---|
| GitHub Pages | Free for public projects | Never, for this app |
| Supabase | 500 MB database, 1 GB photo storage, 50,000 monthly users | Pro plan is $25/month. You'll need it when you pass about 1 GB of photos (a few thousand customers), or if you don't want the free project to pause (see below) |
| Stripe | No monthly fee | About 2.9% + 30¢ per payment, plus 0.7% for subscription billing. On a $29.99 yearly plan, you keep about $28.50 |
| Resend | 3,000 emails/month, 100/day | $20/month for 50,000 emails, once you have about 100+ daily reminder emails |
| Domain name | None | About $11/year for carkeptright.com |

**Today's running cost: $0.** Your first real cost should be the domain.

**Important:** a free Supabase project **pauses after 7 days with no activity**. Once real people use the app daily, that won't happen. Until then, open the app at least once a week. If it does pause, log in to Supabase and click **Restore project**.

## 3. Your plans and prices

| | Free | Plus | Business |
|---|---|---|---|
| Price | $0 | $3.99/month or $29.99/year | $12.99/month or $119/year |
| Vehicles | 1 | 5 | 25 |
| Maintenance schedule and email reminders | Yes | Yes | Yes |
| Receipt photos | 10 | Unlimited | Unlimited |
| Purchase and warranty records | 3 | Unlimited | Unlimited |
| Warranty expiry emails | No | Yes | Yes |
| PDF report | Yes, with "Made free with CarKeptRight" footer | Yes, no footer | Yes, no footer |
| Shareable buyer link | No | Yes | Yes |

**Why these prices:** CARFAX Car Care is free, so the free plan must be genuinely useful. Hobby apps charge $8 to $11 a year (Fuelly, My Car), but they mostly just remove ads. Your Plus plan sells something they don't: proof of care that helps a car sell for more. The yearly price is a 37% discount, to encourage yearly sign-ups. Business matches Drivvo's fleet plan at about $120 a year.

The limits are enforced by the database itself, so nobody can get around them by tinkering with the app.

## 4. Before real customers: three things to do

### a. Buy your domain (about $11/year)
1. Go to **porkbun.com** or **cloudflare.com** (both sell at cost) and buy **carkeptright.com**.
2. Tell Claude "connect my domain". It will set up the app to answer at carkeptright.com and point Stripe, Supabase and emails there.

### b. Let emails reach everyone
Right now, Resend only delivers emails to **your own Gmail**. That's a test limit. Signup confirmations, password resets and reminders to anyone else won't arrive until you finish this step.
1. Buy the domain (above).
2. In Resend, click **Domains**, then **Add Domain**, and enter `carkeptright.com`.
3. Resend shows a few "DNS records". Copy them into your domain seller's DNS settings, or ask Claude to walk you through it.
4. When Resend says **Verified**, tell Claude, and it will switch the sender to something like `reminders@carkeptright.com`.

### c. Review the legal pages
The Privacy Policy and Terms (`privacy.html` and `terms.html`) are plain, sensible starting points, but they weren't written by a lawyer. Have one review them before you take real money, especially if you'll have customers outside the U.S.

## 5. Switching Stripe to real payments

Stay in test mode until everything above is done and you've tried the app with a few friends.

1. In Stripe, click **Switch to live account** (top right) and answer the questions about your business: your name, address, bank account for payouts, and tax ID or Social Security number. This is where you **type your own personal and bank details. Claude can't and won't do this part.**
2. **Decide about sales tax.** Some U.S. states tax subscription apps. You have two choices:
   1. **Stripe Tax:** about 0.5% per sale, and Stripe calculates the tax. You still file the returns yourself.
   2. **Stripe Managed Payments:** Stripe becomes the "merchant of record" and handles tax filing for you, for a larger fee. Simplest, but costs more.

   An accountant can tell you which states require tax for you. Ask before you launch.
3. Once your live account is approved, go to **Developers**, then **API keys**, in **live** mode, and create a **restricted key** or copy the **secret key** (starts with `sk_live_`).
4. **Don't paste a live key into a chat.** Instead, ask Claude to "switch Stripe to live". It will tell you how to put the key into the private `.secrets.env` file yourself. The setup script will then create live prices and the payment webhook.
5. Do one real purchase yourself with your own card, then cancel and refund it in Stripe.

## 6. How to update the app

Open Claude in the `carkeptright` folder and describe the change in plain words, for example "add a field for tire pressure". Claude will make the change, test it, save a snapshot (called a **commit**) and upload it (called a **push**). The live site updates within a few minutes, and phones pick it up the next time the app is opened.

Things Claude can run for you:
1. **`python3 scripts/setup.py`** redoes the whole setup. It's safe to run again.
2. **`python3 scripts/setup.py functions`** re-uploads just the server programs.
3. **`python3 scripts/test_backend.py`** runs 28 automatic checks: security, plan limits, payments, buyer links and account deletion. Run it after every change.

To undo a bad change, tell Claude "roll back to the last working version". Every change is a saved snapshot on GitHub.

## 7. Where the secret keys live

All secret keys are in one hidden file: **`carkeptright/.secrets.env`**. It's blocked from ever uploading to GitHub, and only your Mac user can read it. It holds:
1. **Stripe test secret key.** It was pasted in chat, which is fine because test keys can't move money.
2. **Supabase access token** (`setup`, expires Jan 7, 2027). It lets Claude change your Supabase project. Delete it at supabase.com/dashboard/account/tokens once you're done building, and make a new one when you want changes.
3. **Resend key.** It can only send email.

Back this file up to your password manager (Bitwarden), because it isn't on GitHub.

## 8. Keeping customers' data safe

1. Passwords are handled by Supabase and stored scrambled. Nobody can read them, including you.
2. Every database table has rules so each person can only see their own records. The automatic checks prove this.
3. Receipt photos are private. Buyer links use temporary photo links that expire after an hour.
4. Buyer links hide the owner's name and email, and the end of the VIN. Owners can turn a link off at any time.
5. Card numbers never touch your app. Stripe handles them.
6. Customers can delete their account and everything in it from the Account page, which also cancels their subscription.

## 9. Known limits (honest list)

1. **Text message reminders aren't included.** Texts cost money with every provider and need a business registration (called "10DLC"). Twilio would run roughly $2 a month plus about 1¢ per text. Add them once paying customers ask.
2. **Schedules are typical manufacturer intervals**, adjusted for brand, year and engine type. They aren't an exact per-model factory schedule, because no free source for that exists. Owners can edit any interval.
3. **Mileage reminders use the last mileage the owner entered.** The app doesn't connect to the car.
4. **The PDF lists receipts but doesn't include the photos.** The buyer link shows the photos.
5. **Updates can take up to about 10 minutes** to reach phones, because of how GitHub Pages caches files.

## 10. Business name ideas (all .com names were unregistered when checked)

**Chosen:** CarKeptRight (carkeptright.com)

Others: GloveStash, DrivenRecord, ServiceStash, CarCareTrail, CarStoryApp, CarTrailBook, DashLogbook, TurnkeyLog, AutoDiaryApp, CarHistoryBook, KeptKar, CarProofLog, CarStampBook, MileMarkr.

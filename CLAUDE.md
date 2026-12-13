# CarKeptRight

Plain JavaScript web app (no build step) on GitHub Pages, with Supabase, Stripe and Resend.
Owner is not a developer: explain in plain words.

## Current work
Redesign. Read spec/SPEC.md, spec/DESIGN.md and open spec/mockup.html before changing anything.
BUSINESS-GUIDE.md explains the services, plans and scripts.

## Run and test
- Local: `python3 -m http.server 8000`, then http://localhost:8000
- Backend checks: `python3 scripts/test_backend.py` (run after every change)
- Server functions: `python3 scripts/setup.py functions`
- Mockup screens: spec/mockup.html?screen=car|welcome|item|manual|scan|log|fuel|service|tires|warranty|history|costs|family|report
  (scan also takes &step=review or &step=error)

## Rules
- Never open, print or commit .secrets.env. No secret keys in browser code.
- The local app and scripts talk to the LIVE Supabase project. Ask before any database change or function deploy.
- A push to main is a release. Never push without approval.
- New database changes go in a new file in supabase/migrations, never by editing 001_init.sql.
- When adding or renaming app files, update SHELL and the CACHE version in sw.js.

## Gotchas
- Resend only delivers to the owner's own email until a domain is verified, so family signup emails will not arrive.
- Free Supabase projects pause after 7 idle days.
- The mockup is a design reference with fake data. Do not copy its code.

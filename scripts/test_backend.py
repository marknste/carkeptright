#!/usr/bin/env python3
"""Automated checks of security rules, plan limits and server functions.
Creates two throwaway test accounts, runs the checks, then deletes them.
Usage: python3 scripts/test_backend.py [email-for-reminder-test]
"""
import json, os, secrets, sys, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
env = dict(l.strip().split("=", 1) for l in open(os.path.join(ROOT, ".secrets.env")) if "=" in l and not l.startswith("#"))
REF = env["SUPABASE_PROJECT_REF"]
BASE = f"https://{REF}.supabase.co"
mg = {"Authorization": f"Bearer {env['SUPABASE_ACCESS_TOKEN']}"}


def call(method, url, headers=None, body=None, raw=None, ctype="application/json"):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    h = {"User-Agent": "carkeptright-test", **(headers or {})}
    if data is not None:
        h["Content-Type"] = ctype
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            t = r.read().decode(); return r.status, (json.loads(t) if t.strip()[:1] in "[{" else t)
    except urllib.error.HTTPError as e:
        t = e.read().decode()
        try: return e.code, json.loads(t)
        except Exception: return e.code, t


keys = {k["name"]: k["api_key"] for k in call("GET", f"https://api.supabase.com/v1/projects/{REF}/api-keys?reveal=true", mg)[1]}
ANON, SERVICE = keys["anon"], keys["service_role"]
admin = {"apikey": SERVICE, "Authorization": f"Bearer {SERVICE}"}
results = []


def check(name, ok, detail=""):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail and not ok else ""))


def make_user(email):
    pw = secrets.token_urlsafe(16)
    s, u = call("POST", f"{BASE}/auth/v1/admin/users", admin, {"email": email, "password": pw, "email_confirm": True})
    assert s == 200, u
    s, tok = call("POST", f"{BASE}/auth/v1/token?grant_type=password", {"apikey": ANON}, {"email": email, "password": pw})
    assert s == 200, tok
    return u["id"], {"apikey": ANON, "Authorization": f"Bearer {tok['access_token']}"}


def rest(method, path, h, body=None, prefer="return=representation"):
    return call(method, f"{BASE}/rest/v1/{path}", {**h, "Prefer": prefer}, body)


reminder_email = sys.argv[1] if len(sys.argv) > 1 else None
a_email = reminder_email or f"test-a-{secrets.token_hex(4)}@example.com"
ida, A = make_user(a_email)
idb, B = make_user(f"test-b-{secrets.token_hex(4)}@example.com")
try:
    s, p = rest("GET", f"profiles?id=eq.{ida}", A)
    check("new account gets a free profile", s == 200 and p and p[0]["plan"] == "free", p)

    s, v = rest("POST", "vehicles", A, {"year": 2019, "make": "Toyota", "model": "Camry", "current_mileage": 42000, "purchase_mileage": 30000, "purchase_date": "2023-01-15"})
    check("can add first vehicle", s == 201, v); vid = v[0]["id"]
    s, r = rest("POST", "vehicles", A, {"year": 2020, "make": "Honda", "model": "Civic", "current_mileage": 1})
    check("free plan blocks a 2nd vehicle", s >= 400 and "PLAN_LIMIT" in json.dumps(r), r)

    s, items = rest("POST", "schedule_items", A, [{"vehicle_id": vid, "name": "Oil and filter change", "interval_miles": 10000, "interval_months": 12, "sort": 0}])
    check("can add schedule items", s == 201, items)

    s, r = rest("GET", "vehicles", B)
    check("another user sees none of A's vehicles", s == 200 and r == [], r)
    s, r = rest("POST", "services", B, {"vehicle_id": vid, "date": "2024-01-01", "title": "sneaky"})
    check("another user cannot add records to A's car", s >= 400, r)
    s, r = rest("PATCH", f"vehicles?id=eq.{vid}", B, {"make": "Hacked"})
    check("another user cannot edit A's car", s in (200, 204) and r in ([], ""), r)

    s, r = rest("PATCH", f"profiles?id=eq.{ida}", A, {"plan": "business"})
    check("user cannot give themselves a paid plan", s >= 400, r)
    s, r = rest("PATCH", f"profiles?id=eq.{ida}", A, {"reminder_email": True})
    check("user can change their reminder setting", s == 200, r)

    s, r = rest("POST", "share_links", A, {"vehicle_id": vid})
    check("free plan blocks share links", s >= 400 and "PLAN_LIMIT" in json.dumps(r), r)
    for n in range(3):
        s, r = rest("POST", "purchases", A, {"vehicle_id": vid, "description": f"Item {n}", "date": "2024-05-01"})
    check("free plan allows 3 purchases", s == 201, r)
    s, r = rest("POST", "purchases", A, {"vehicle_id": vid, "description": "Item 4", "date": "2024-05-01"})
    check("free plan blocks a 4th purchase", s >= 400 and "PLAN_LIMIT" in json.dumps(r), r)
    scan_img = "iVBORw0KGgo" + "A" * 200
    s, r = call("POST", f"{BASE}/functions/v1/ai-scan", A, {"vehicle_id": vid, "kind": "receipt", "image": scan_img, "media_type": "image/png"})
    check("free plan: the server refuses AI scans", s == 402 and "PLAN_LIMIT" in json.dumps(r), r)
    s, r = call("POST", f"{BASE}/functions/v1/ai-scan", B, {"vehicle_id": vid, "kind": "receipt", "image": scan_img})
    check("a stranger cannot scan for someone else's car", s == 404, r)

    png = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000")
    s, r = call("POST", f"{BASE}/storage/v1/object/receipts/{ida}/{vid}/t.png", A, raw=png, ctype="image/png")
    check("user can upload a receipt to their own folder", s == 200, r)
    s, r = call("POST", f"{BASE}/storage/v1/object/receipts/{ida}/{vid}/b.png", B, raw=png, ctype="image/png")
    check("another user cannot upload into A's folder", s >= 400, r)
    s, r = call("POST", f"{BASE}/storage/v1/object/sign/receipts/{ida}/{vid}/t.png", B, {"expiresIn": 60})
    check("another user cannot open A's receipt", s >= 400, r)

    s, r = rest("POST", "services", A, {"vehicle_id": vid, "date": "2024-06-01", "title": "Oil change", "mileage": 40000, "cost": 79.99, "receipt_paths": [f"{ida}/{vid}/t.png"]})
    check("can log a service with a receipt", s == 201, r)

    # Upgrade A to Plus the way the Stripe webhook would, then retry the share link
    rest("PATCH", f"profiles?id=eq.{ida}", admin, {"plan": "plus", "plan_status": "active"})
    s, link = rest("POST", "share_links", A, {"vehicle_id": vid})
    check("Plus plan can create a share link", s == 201, link)
    s, r = rest("POST", "vehicles", A, {"year": 2020, "make": "Honda", "model": "Civic", "current_mileage": 1})
    check("Plus plan allows a 2nd vehicle", s == 201, r)

    tok = link[0]["token"]
    s, r = call("GET", f"{BASE}/functions/v1/share-report?token={tok}", {"apikey": ANON})
    check("buyer link shows the report", s == 200 and r["vehicle"]["make"] == "Toyota" and len(r["services"]) == 1 and len(r["services"][0]["receipts"]) == 1, r)
    check("buyer link hides the owner's email", a_email not in json.dumps(r))
    s, r = call("GET", f"{BASE}/functions/v1/share-report?token={'0' * 36}", {"apikey": ANON})
    check("made up link is refused", s == 404, r)

    s, r = call("POST", f"{BASE}/functions/v1/create-checkout", A, {"plan": "plus", "interval": "year"})
    check("paid user cannot start a second subscription", s == 400 and "already" in json.dumps(r), r)  # A is already Plus
    s, r = call("POST", f"{BASE}/functions/v1/create-checkout", B, {"plan": "plus", "interval": "month"})
    check("Stripe checkout page is created for a free user", s == 200 and r.get("url", "").startswith("https://checkout.stripe.com"), r)
    s, r = call("POST", f"{BASE}/functions/v1/stripe-webhook", {}, {"type": "customer.subscription.updated"})
    check("fake Stripe notifications are rejected", s == 400, r)
    s, r = call("POST", f"{BASE}/functions/v1/send-reminders", {"x-cron-secret": "wrong"}, {})
    check("reminder job refuses a wrong secret", s == 401, r)

    if reminder_email:
        s, r = call("POST", f"{BASE}/functions/v1/send-reminders", A, {"test": True})
        check(f"test reminder email sent to {reminder_email}", s == 200 and r.get("ok"), r)

    # ---------- Redesign: own targets, logging, undo, fill ups ----------
    oil = items[0]["id"]
    s, r = rest("PATCH", f"schedule_items?id=eq.{oil}", A, {"custom_miles": 5000})
    check("owner can set their own target", s == 200 and r[0]["custom_miles"] == 5000, r)
    s, r = rest("PATCH", f"schedule_items?id=eq.{oil}", A, {"custom_miles": None, "custom_months": None})
    check("owner can go back to standard", s == 200 and r[0]["custom_miles"] is None, r)
    s, svc = rest("POST", "services", A, {"vehicle_id": vid, "date": "2026-11-01", "title": "Oil and filter change", "mileage": 43000, "schedule_item_ids": [oil]})
    check("logging a service saves", s == 201, svc)
    s, it = rest("GET", f"schedule_items?id=eq.{oil}", A); s, car = rest("GET", f"vehicles?id=eq.{vid}", A)
    check("logging marks the item done and moves the odometer", it[0]["last_done_date"] == "2026-11-01" and it[0]["last_done_mileage"] == 43000 and car[0]["current_mileage"] == 43000, (it, car))
    rest("DELETE", f"services?id=eq.{svc[0]['id']}", A)
    s, it = rest("GET", f"schedule_items?id=eq.{oil}", A); s, car = rest("GET", f"vehicles?id=eq.{vid}", A)
    check("undo puts the item and odometer back", it[0]["last_done_date"] is None and car[0]["current_mileage"] == 42000, (it, car))
    s, r = rest("POST", "services", A, {"vehicle_id": vid, "date": "2026-11-02", "title": "Wipers", "mileage": 100})
    s2, car = rest("GET", f"vehicles?id=eq.{vid}", A)
    check("a lower odometer is allowed but never lowers the car", s == 201 and car[0]["current_mileage"] == 42000, (r, car))
    s, f1 = rest("POST", "fuel_logs", A, {"vehicle_id": vid, "date": "2026-11-03", "odometer": 42300, "gallons": 10, "price_per_gallon": 3.1, "total_cost": 31})
    s2, car = rest("GET", f"vehicles?id=eq.{vid}", A)
    check("a fill up saves and moves the odometer", s == 201 and car[0]["current_mileage"] == 42300, (f1, car))
    rest("DELETE", f"fuel_logs?id=eq.{f1[0]['id']}", A)
    s2, car = rest("GET", f"vehicles?id=eq.{vid}", A)
    check("deleting a fill up puts the odometer back", car[0]["current_mileage"] == 42000, car)

    # ---------- Family access (A is on Plus here) ----------
    fam = {}
    for lvl in ("view", "add", "manage", "none"):
        em = f"test-{lvl}-{secrets.token_hex(4)}@example.com"
        uid, h = make_user(em); fam[lvl] = (uid, h, em)
    V, AD, M, N = fam["view"][1], fam["add"][1], fam["manage"][1], fam["none"][1]
    for lvl in ("view", "add", "manage"):
        s, r = rest("POST", "vehicle_access", A, {"vehicle_id": vid, "email": fam[lvl][2].upper(), "level": lvl})
        check(f"owner can grant {lvl}", s == 201, r)
    s, r = rest("POST", "vehicle_access", M, {"vehicle_id": vid, "email": fam["none"][2], "level": "view"})
    check("Manage cannot grant access (only the owner)", s >= 400, r)
    s, r = rest("POST", "fuel_logs", A, {"vehicle_id": vid, "date": "2026-11-05", "odometer": 42100, "gallons": 9})
    owner_fuel = r[0]["id"]

    for name, h in (("vehicles", N), ("schedule_items", N), ("services", N), ("fuel_logs", N), ("vehicle_access", N)):
        s, r = rest("GET", f"{name}?vehicle_id=eq.{vid}" if name != "vehicles" else f"vehicles?id=eq.{vid}", h)
        check(f"None sees nothing in {name}", s == 200 and r == [], r)
    s, r = call("POST", f"{BASE}/storage/v1/object/sign/receipts/{ida}/{vid}/t.png", N, {"expiresIn": 60})
    check("None cannot open the car's receipts", s >= 400, r)

    s, r = rest("GET", f"vehicles?id=eq.{vid}", V)
    check("View sees the car", s == 200 and len(r) == 1, r)
    s, r = rest("POST", "fuel_logs", V, {"vehicle_id": vid, "date": "2026-11-06", "odometer": 42200, "gallons": 9})
    check("View cannot log a fill up", s >= 400, r)
    s, r = rest("PATCH", f"vehicles?id=eq.{vid}", V, {"nickname": "nope"})
    check("View cannot edit the car", r in ([], ""), r)
    s, r = call("POST", f"{BASE}/storage/v1/object/sign/receipts/{ida}/{vid}/t.png", V, {"expiresIn": 60})
    check("View can open the car's receipts", s == 200, r)

    s, r = rest("POST", "fuel_logs", AD, {"vehicle_id": vid, "date": "2026-11-07", "odometer": 42500, "gallons": 9.5})
    check("Add can log a fill up (kept on the owner's car)", s == 201 and r[0]["user_id"] == ida and r[0]["created_by"] == fam["add"][0], r)
    add_fuel = r[0]["id"]
    s, r = rest("POST", "services", AD, {"vehicle_id": vid, "date": "2026-11-07", "title": "Tire rotation", "mileage": 42500})
    check("Add can log a service", s == 201, r)
    s, r = rest("PATCH", f"fuel_logs?id=eq.{add_fuel}", AD, {"notes": "mine"})
    check("Add can edit their own entry", s == 200 and len(r) == 1, r)
    s, r = rest("PATCH", f"fuel_logs?id=eq.{owner_fuel}", AD, {"notes": "not mine"})
    check("Add cannot edit someone else's entry", r == [], r)
    s, r = rest("DELETE", f"fuel_logs?id=eq.{owner_fuel}", AD)
    check("Add cannot delete someone else's entry", r == [], r)
    s, r = rest("PATCH", f"schedule_items?id=eq.{oil}", AD, {"custom_miles": 3000})
    check("Add cannot change targets", r == [], r)
    s, r = call("POST", f"{BASE}/storage/v1/object/receipts/{ida}/{vid}/add.png", AD, raw=png, ctype="image/png")
    check("Add can attach a receipt photo", s == 200, r)
    s, r = call("POST", f"{BASE}/functions/v1/ai-scan", AD, {"vehicle_id": vid, "kind": "manual", "image": scan_img})
    check("Add cannot scan an owner's manual (changes targets)", s == 403, r)

    s, r = rest("PATCH", f"schedule_items?id=eq.{oil}", M, {"custom_miles": 5000})
    check("Manage can change targets", s == 200 and len(r) == 1, r)
    s, r = rest("PATCH", f"vehicles?id=eq.{vid}", M, {"nickname": "Family car", "user_id": fam["manage"][0]})
    check("Manage can edit car details but not take the car", s == 200 and r[0]["nickname"] == "Family car" and r[0]["user_id"] == ida, r)
    s, r = rest("DELETE", f"vehicles?id=eq.{vid}", M)
    check("Manage cannot delete the car", r == [], r)

    s, r = rest("DELETE", f"vehicle_access?vehicle_id=eq.{vid}&email=eq.{fam['add'][2]}", A)
    s, r = rest("GET", f"fuel_logs?vehicle_id=eq.{vid}", AD)
    check("removed access sees nothing", r == [], r)
    s, r = rest("GET", f"fuel_logs?id=eq.{add_fuel}", A)
    check("removed person's past entries stay on the car", len(r) == 1, r)
    s, r = rest("POST", "vehicle_access", B, {"vehicle_id": vid, "email": "x@example.com", "level": "view"})
    check("a stranger cannot grant access to someone else's car", s >= 400, r)
    s, r = call("POST", f"{BASE}/rest/v1/rpc/my_cars", V, {})
    check("family member's car list shows their level and the owner's plan", s == 200 and r and r[0]["level"] == "view" and r[0]["plan"] == "plus", r)
    s, r = call("POST", f"{BASE}/functions/v1/ai-scan", V, {"vehicle_id": vid, "kind": "receipt", "image": scan_img})
    check("View cannot use AI scans", s == 403, r)
    s, r = call("POST", f"{BASE}/functions/v1/ai-scan", A, {"vehicle_id": vid, "kind": "receipt", "image": scan_img, "media_type": "image/png"})
    check("Premium scan reaches the reader (no key yet gives a clear message)", (s == 503 and "Type it in" in json.dumps(r)) or (s == 200 and ("unreadable" in r or r.get("ok"))), r)
    for lvl in fam:
        s, r = call("POST", f"{BASE}/functions/v1/delete-account", fam[lvl][1], {})
        check(f"family test account ({lvl}) deleted", s == 200, r)
    s, r = rest("GET", f"fuel_logs?id=eq.{add_fuel}", A)
    check("entries survive the family member deleting their account", len(r) == 1 and r[0]["created_by"] is None, r)
finally:
    for uid, h in ((ida, A), (idb, B)):
        s, r = call("POST", f"{BASE}/functions/v1/delete-account", h, {})
        check("delete account removes everything", s == 200, r)
    print(f"\n{sum(results)} of {len(results)} checks passed")

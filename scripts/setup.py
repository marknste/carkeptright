#!/usr/bin/env python3
"""One-step setup and redeploy for CarKeptRight.

Reads keys from .secrets.env (never committed), then:
  1. builds the database tables and security rules in Supabase
  2. creates the Stripe products, prices, billing portal and webhook (test mode)
  3. stores the secret keys inside Supabase and uploads the server functions
  4. schedules the daily reminder check
  5. writes the public Supabase address into js/config.js

Safe to run again: it reuses what already exists.
Usage: python3 scripts/setup.py            (everything)
       python3 scripts/setup.py functions  (just re-upload server functions)
       python3 scripts/setup.py db         (just apply the database files in supabase/migrations, in order)
"""
import json, os, secrets, sys, uuid, urllib.request, urllib.parse, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_FILE = os.path.join(ROOT, ".secrets.env")
FUNCTIONS = ["create-checkout", "customer-portal", "stripe-webhook", "share-report", "send-reminders", "delete-account", "ai-scan"]
PRICES = {  # lookup key: (product, cents, interval)
    "plus_month": ("plus", 399, "month"), "plus_year": ("plus", 2999, "year"),
    "business_month": ("business", 1299, "month"), "business_year": ("business", 11900, "year"),
}
PRODUCT_NAMES = {"plus": "CarKeptRight Plus", "business": "CarKeptRight Business"}


def load_env():
    env = {}
    if os.path.exists(ENV_FILE):
        for line in open(ENV_FILE):
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.strip().split("=", 1)
                env[k] = v
    return env


def save_env(env):
    with open(ENV_FILE, "w") as f:
        f.write("# Secret keys. Never share or commit this file.\n")
        for k, v in env.items():
            f.write(f"{k}={v}\n")
    os.chmod(ENV_FILE, 0o600)


def http(method, url, headers=None, data=None, form=None, raw=None):
    headers = dict(headers or {})
    headers.setdefault("User-Agent", "carkeptright-setup")
    body = None
    if data is not None:
        body = json.dumps(data).encode(); headers["Content-Type"] = "application/json"
    elif form is not None:
        body = urllib.parse.urlencode(form).encode(); headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif raw is not None:
        body = raw
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req) as r:
            txt = r.read().decode()
            return json.loads(txt) if txt.strip().startswith(("{", "[")) else txt
    except urllib.error.HTTPError as e:
        raise SystemExit(f"\nError from {url}\n{e.code}: {e.read().decode()[:800]}")


class Supa:
    def __init__(self, token, ref):
        self.h = {"Authorization": f"Bearer {token}"}
        self.base = f"https://api.supabase.com/v1/projects/{ref}"
        self.ref = ref

    def sql(self, query):
        return http("POST", f"{self.base}/database/query", self.h, data={"query": query})

    def keys(self):
        return http("GET", f"{self.base}/api-keys?reveal=false", self.h)

    def set_secrets(self, d):
        http("POST", f"{self.base}/secrets", self.h, data=[{"name": k, "value": v} for k, v in d.items()])

    def deploy(self, name):
        src = open(os.path.join(ROOT, "supabase", "functions", name, "index.ts"), "rb").read()
        boundary = uuid.uuid4().hex
        meta = json.dumps({"entrypoint_path": "index.ts", "name": name, "verify_jwt": False})
        parts = [
            f'--{boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n{meta}\r\n'.encode(),
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="index.ts"\r\nContent-Type: application/typescript\r\n\r\n'.encode() + src + b"\r\n",
            f"--{boundary}--\r\n".encode(),
        ]
        http("POST", f"{self.base}/functions/deploy?slug={name}", {**self.h, "Content-Type": f"multipart/form-data; boundary={boundary}"}, raw=b"".join(parts))

    def auth_config(self, d):
        http("PATCH", f"{self.base}/config/auth", self.h, data=d)


class Stripe:
    def __init__(self, key):
        if not key.startswith("sk_test_"):
            raise SystemExit("For safety this script only accepts a Stripe TEST secret key (starts with sk_test_).")
        self.h = {"Authorization": f"Bearer {key}"}

    def get(self, path, params=None):
        q = ("?" + urllib.parse.urlencode(params, doseq=True)) if params else ""
        return http("GET", f"https://api.stripe.com/v1/{path}{q}", self.h)

    def post(self, path, form):
        return http("POST", f"https://api.stripe.com/v1/{path}", self.h, form=form)

    def delete(self, path):
        return http("DELETE", f"https://api.stripe.com/v1/{path}", self.h)


def setup_stripe(st, env, fn_base, app_url):
    found = {p["lookup_key"]: p for p in st.get("prices", {"lookup_keys[]": list(PRICES), "limit": 10})["data"]}
    products = {}
    for p in st.get("products", {"limit": 100, "active": "true"})["data"]:
        if p["name"] in PRODUCT_NAMES.values():
            products[p["name"]] = p["id"]
    ids = {}
    for key, (prod, cents, interval) in PRICES.items():
        if key in found:
            ids[key] = found[key]["id"]; continue
        pname = PRODUCT_NAMES[prod]
        if pname not in products:
            products[pname] = st.post("products", {"name": pname})["id"]
        price = st.post("prices", {"product": products[pname], "unit_amount": cents, "currency": "usd",
                                   "recurring[interval]": interval, "lookup_key": key})
        ids[key] = price["id"]
        print(f"  created price {key}: ${cents/100:.2f}/{interval}")
    for key, pid in ids.items():
        env[f"PRICE_{key.upper()}"] = pid

    # Billing portal: lets customers switch between plans, update card, cancel.
    cfgs = st.get("billing_portal/configurations", {"limit": 10, "active": "true"})["data"]
    for pname in PRODUCT_NAMES.values():  # products may exist from an earlier run
        if pname not in products:
            products[pname] = st.get(f"prices/{ids[next(k for k in PRICES if PRODUCT_NAMES[PRICES[k][0]] == pname)]}")["product"]
    form = {
        "business_profile[headline]": "Manage your CarKeptRight subscription",
        "features[customer_update][enabled]": "true", "features[customer_update][allowed_updates][]": "email",
        "features[invoice_history][enabled]": "true", "features[payment_method_update][enabled]": "true",
        "features[subscription_cancel][enabled]": "true", "features[subscription_cancel][mode]": "at_period_end",
        "features[subscription_update][enabled]": "true",
        "features[subscription_update][default_allowed_updates][]": "price",
        "features[subscription_update][proration_behavior]": "create_prorations",
        "default_return_url": app_url,
    }
    for i, (prod, pname) in enumerate(PRODUCT_NAMES.items()):
        form[f"features[subscription_update][products][{i}][product]"] = products[pname]
        for j, key in enumerate(k for k in PRICES if PRICES[k][0] == prod):
            form[f"features[subscription_update][products][{i}][prices][{j}]"] = ids[key]
    default = next((c for c in cfgs if c.get("is_default")), None)
    if default:
        st.post(f"billing_portal/configurations/{default['id']}", form)
    else:
        st.post("billing_portal/configurations", form)
    print("  billing portal ready")

    # Webhook: Stripe tells our server when subscriptions change.
    url = f"{fn_base}/stripe-webhook"
    for w in st.get("webhook_endpoints", {"limit": 100})["data"]:
        if w["url"] == url and env.get("STRIPE_WEBHOOK_SECRET"):
            print("  webhook already set up"); return
        if w["url"] == url:
            st.delete(f"webhook_endpoints/{w['id']}")
    events = ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"]
    form = {"url": url}
    for i, e in enumerate(events):
        form[f"enabled_events[{i}]"] = e
    w = st.post("webhook_endpoints", form)
    env["STRIPE_WEBHOOK_SECRET"] = w["secret"]
    print("  webhook created")


def apply_migrations(supa):
    folder = os.path.join(ROOT, "supabase", "migrations")
    for name in sorted(f for f in os.listdir(folder) if f.endswith(".sql")):
        supa.sql(open(os.path.join(folder, name)).read())
        print(f"  applied {name}")


def main():
    env = load_env()
    need = ["SUPABASE_ACCESS_TOKEN", "SUPABASE_PROJECT_REF"]
    if not (len(sys.argv) > 1 and sys.argv[1] == "db"):
        need += ["STRIPE_SECRET_KEY", "RESEND_API_KEY", "APP_URL"]
    missing = [k for k in need if not env.get(k)]
    if missing:
        raise SystemExit(f"Missing in .secrets.env: {', '.join(missing)}")
    supa = Supa(env["SUPABASE_ACCESS_TOKEN"], env["SUPABASE_PROJECT_REF"])
    project_url = f"https://{supa.ref}.supabase.co"
    fn_base = f"{project_url}/functions/v1"
    app_url = env.get("APP_URL", "")
    only_functions = len(sys.argv) > 1 and sys.argv[1] == "functions"

    if not only_functions:
        print("1. Database")
        apply_migrations(supa)
        print("  tables, security rules and plan limits ready")
        if len(sys.argv) > 1 and sys.argv[1] == "db":
            return

        print("2. Stripe (test mode)")
        setup_stripe(Stripe(env["STRIPE_SECRET_KEY"]), env, fn_base, app_url)

        env.setdefault("CRON_SECRET", secrets.token_hex(24))
        save_env(env)

    print("3. Server secrets and functions")
    keep = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "RESEND_API_KEY", "APP_URL", "CRON_SECRET",
            "PRICE_PLUS_MONTH", "PRICE_PLUS_YEAR", "PRICE_BUSINESS_MONTH", "PRICE_BUSINESS_YEAR", "FROM_EMAIL",
            "ANTHROPIC_API_KEY", "AI_SCAN_MONTHLY_CAP"]
    supa.set_secrets({k: env[k] for k in keep if env.get(k)})
    for name in FUNCTIONS:
        supa.deploy(name); print(f"  uploaded {name}")

    if only_functions:
        return

    print("4. Daily reminders (9am US Eastern)")
    supa.sql("create extension if not exists pg_cron; create extension if not exists pg_net;")
    supa.sql("select cron.unschedule('daily-reminders') where exists (select 1 from cron.job where jobname = 'daily-reminders');")
    supa.sql(f"""select cron.schedule('daily-reminders', '0 14 * * *', $$
      select net.http_post(url := '{fn_base}/send-reminders',
        headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','{env["CRON_SECRET"]}'),
        body := '{{}}'::jsonb, timeout_milliseconds := 60000);
    $$);""")
    print("  scheduled")

    print("5. Sign-in settings and app config")
    supa.auth_config({"site_url": app_url, "uri_allow_list": f"{app_url},{app_url}**",
                      "password_min_length": 8, "mailer_otp_exp": 3600,
                      # Signup and password reset emails go out through Resend.
                      "smtp_host": "smtp.resend.com", "smtp_port": "465", "smtp_user": "resend",
                      "smtp_pass": env["RESEND_API_KEY"], "smtp_sender_name": "CarKeptRight",
                      "smtp_admin_email": env.get("FROM_ADDRESS", "onboarding@resend.dev"),
                      "mailer_subjects_confirmation": "Confirm your CarKeptRight account",
                      "mailer_subjects_recovery": "Reset your CarKeptRight password"})
    keys = supa.keys()
    anon = next((k["api_key"] for k in keys if k.get("name") == "anon"), None) or \
           next((k["api_key"] for k in keys if k.get("type") == "publishable"), None)
    cfg_path = os.path.join(ROOT, "js", "config.js")
    cfg = open(cfg_path).read()
    import re
    cfg = re.sub(r"SUPABASE_URL = '.*?'", f"SUPABASE_URL = '{project_url}'", cfg)
    cfg = re.sub(r"SUPABASE_ANON_KEY = '.*?'", f"SUPABASE_ANON_KEY = '{anon}'", cfg)
    open(cfg_path, "w").write(cfg)
    print("  js/config.js updated\n\nAll done.")


if __name__ == "__main__":
    main()

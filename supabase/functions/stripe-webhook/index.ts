// Stripe calls this whenever a subscription starts, changes or ends. It updates the person's plan.
// The signature check proves the message really came from Stripe.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const enc = new TextEncoder();

async function verify(payload: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  const t = parts["t"];
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.includes(hex);
}

async function stripeGet(path: string) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${Deno.env.get("STRIPE_SECRET_KEY")}` },
  });
  return await r.json();
}

function planForPrice(priceId: string): { plan: string; interval: string } | null {
  for (const plan of ["plus", "business"]) {
    for (const interval of ["month", "year"]) {
      if (Deno.env.get(`PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`) === priceId) return { plan, interval };
    }
  }
  return null;
}

Deno.serve(async (req) => {
  const body = await req.text();
  const ok = await verify(body, req.headers.get("stripe-signature") || "", Deno.env.get("STRIPE_WEBHOOK_SECRET")!);
  if (!ok) return new Response("Bad signature", { status: 400 });

  const event = JSON.parse(body);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  let sub: any = null;
  if (event.type === "checkout.session.completed" && event.data.object.subscription) {
    sub = await stripeGet(`subscriptions/${event.data.object.subscription}`);
  } else if (event.type.startsWith("customer.subscription.")) {
    sub = event.data.object;
  }
  if (!sub) return new Response("ignored");

  const info = planForPrice(sub.items?.data?.[0]?.price?.id);
  const ended = ["canceled", "incomplete_expired", "unpaid"].includes(sub.status) || event.type === "customer.subscription.deleted";
  const periodEnd = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  const update = {
    plan: ended || !info ? "free" : info.plan,
    plan_interval: info?.interval ?? null,
    plan_status: sub.status,
    stripe_subscription_id: ended ? null : sub.id,
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
  };
  const { error } = await admin.from("profiles").update(update).eq("stripe_customer_id", sub.customer);
  if (error) return new Response(error.message, { status: 500 });
  return new Response("ok");
});

// Starts a Stripe Checkout page so a signed-in person can subscribe.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

async function stripe(path: string, params: Record<string, string>) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("STRIPE_SECRET_KEY")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error?.message || "Stripe error");
  return d;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "Please sign in again." }, 401);

    const { plan, interval } = await req.json();
    const key = `PRICE_${String(plan).toUpperCase()}_${String(interval).toUpperCase()}`;
    const price = Deno.env.get(key);
    if (!price) return json({ error: "Unknown plan." }, 400);

    const { data: profile } = await admin.from("profiles").select("*").eq("id", user.id).single();
    let customer = profile?.stripe_customer_id;
    if (!customer) {
      const c = await stripe("customers", { email: user.email!, "metadata[user_id]": user.id });
      customer = c.id;
      await admin.from("profiles").update({ stripe_customer_id: customer }).eq("id", user.id);
    }
    // Never let someone with a live paid plan start a second subscription (no double billing).
    if (profile && (profile.stripe_subscription_id || profile.plan !== "free") && ["active", "trialing", "past_due"].includes(profile.plan_status)) {
      return json({ error: "You already have a subscription. Use Manage billing to change it." }, 400);
    }
    const app = Deno.env.get("APP_URL")!;
    const session = await stripe("checkout/sessions", {
      mode: "subscription",
      customer,
      client_reference_id: user.id,
      "line_items[0][price]": price,
      "line_items[0][quantity]": "1",
      "subscription_data[metadata][user_id]": user.id,
      allow_promotion_codes: "true",
      success_url: `${app}#/account?upgraded=1`,
      cancel_url: `${app}#/account`,
    });
    return json({ url: session.url });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

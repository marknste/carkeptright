// Permanently deletes the signed-in person's account, cars, records, photos and any subscription.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "Please sign in again." }, 401);

    const { data: profile } = await admin.from("profiles").select("stripe_subscription_id").eq("id", user.id).single();
    if (profile?.stripe_subscription_id) {
      await fetch(`https://api.stripe.com/v1/subscriptions/${profile.stripe_subscription_id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${Deno.env.get("STRIPE_SECRET_KEY")}` },
      });
    }
    // Remove every receipt photo in this person's folder.
    const bucket = admin.storage.from("receipts");
    const { data: folders } = await bucket.list(user.id, { limit: 1000 });
    for (const f of folders || []) {
      const { data: files } = await bucket.list(`${user.id}/${f.name}`, { limit: 1000 });
      const paths = (files || []).map((x) => `${user.id}/${f.name}/${x.name}`);
      if (paths.length) await bucket.remove(paths);
    }
    const { error } = await admin.auth.admin.deleteUser(user.id); // cascades to all their rows
    if (error) throw error;
    return json({ ok: true });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

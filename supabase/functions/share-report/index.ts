// Public: returns one vehicle's history for a buyer who has the secret share link.
// Only works for links the owner created and has not turned off. Never returns the owner's email.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const token = new URL(req.url).searchParams.get("token") || "";
  if (!/^[a-f0-9]{36}$/.test(token)) return json({ error: "This link is not valid." }, 404);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: link } = await admin.from("share_links").select("*").eq("token", token).eq("revoked", false).maybeSingle();
  if (!link) return json({ error: "This link has been turned off or does not exist." }, 404);

  const vid = link.vehicle_id;
  const [v, s, p, sch] = await Promise.all([
    admin.from("vehicles").select("year,make,model,trim,vin,fuel_type,purchase_date,purchase_mileage,current_mileage,mileage_updated_at").eq("id", vid).single(),
    admin.from("services").select("date,mileage,title,shop,cost,notes,receipt_paths").eq("vehicle_id", vid).order("date", { ascending: false }),
    admin.from("purchases").select("category,description,brand,date,mileage,cost,vendor,warranty_expires,warranty_miles,warranty_notes,receipt_paths").eq("vehicle_id", vid).order("date", { ascending: false }),
    admin.from("schedule_items").select("name,interval_miles,interval_months,last_done_date,last_done_mileage").eq("vehicle_id", vid).order("sort"),
  ]);
  if (!v.data) return json({ error: "Vehicle not found." }, 404);

  // Mask the middle of the VIN for privacy; buyers can ask the seller for the full number.
  const vin = v.data.vin ? v.data.vin.slice(0, 11) + "******" : null;

  async function sign(paths: string[]) {
    if (!paths?.length) return [];
    const { data } = await admin.storage.from("receipts").createSignedUrls(paths, 3600);
    return (data || []).map((d) => d.signedUrl).filter(Boolean);
  }
  const services = await Promise.all((s.data || []).map(async (r) => ({ ...r, receipts: await sign(r.receipt_paths), receipt_paths: undefined })));
  const purchases = await Promise.all((p.data || []).map(async (r) => ({ ...r, receipts: await sign(r.receipt_paths), receipt_paths: undefined })));

  return json({ vehicle: { ...v.data, vin }, services, purchases, schedule: sch.data || [], created_at: link.created_at });
});

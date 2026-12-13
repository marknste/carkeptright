// AI scans (Premium): reads a photo of a receipt, a door sticker, or an owner's manual maintenance page
// and returns the fields it found. It never saves anything: the app shows the fields for the person to check.
// Checks login, car access and the car owner's plan first, and caps scans per account per month.
// The Anthropic key exists only as a Supabase function secret (ANTHROPIC_API_KEY).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import Anthropic from "npm:@anthropic-ai/sdk";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const MODEL = "claude-haiku-5-5";
const NEEDS = { receipt: ["owner", "manage", "add"], sticker: ["owner", "manage"], manual: ["owner", "manage"] } as Record<string, string[]>;
const str = { anyOf: [{ type: "string" }, { type: "null" }] };
const numb = { anyOf: [{ type: "number" }, { type: "null" }] };
const intg = { anyOf: [{ type: "integer" }, { type: "null" }] };
const unsure = (fields: string[]) => ({ type: "array", items: { type: "string", enum: fields } });

function schemaFor(kind: string) {
  if (kind === "receipt") return {
    type: "object", additionalProperties: false,
    required: ["readable", "shop", "date", "total", "odometer", "work", "other_work", "unsure"],
    properties: {
      readable: { type: "boolean" }, shop: str, date: str, total: numb, odometer: intg,
      work: { type: "array", items: { type: "string" } }, other_work: str,
      unsure: unsure(["shop", "date", "total", "odometer", "work"]),
    },
  };
  if (kind === "sticker") return {
    type: "object", additionalProperties: false, required: ["readable", "psi_front", "psi_rear", "unsure"],
    properties: { readable: { type: "boolean" }, psi_front: numb, psi_rear: numb, unsure: unsure(["psi_front", "psi_rear"]) },
  };
  return {
    type: "object", additionalProperties: false, required: ["readable", "items", "unsure"],
    properties: {
      readable: { type: "boolean" },
      items: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "match", "miles", "months"],
        properties: { name: { type: "string" }, match: str, miles: intg, months: intg } } },
      unsure: { type: "array", items: { type: "string" } },
    },
  };
}

function promptFor(kind: string, itemNames: string[], year: number) {
  const list = itemNames.map((n) => `- ${n}`).join("\n");
  const common = 'If the photo is too blurry, dark or cut off to read, set readable to false and leave the other fields null or empty. Never guess a value you cannot see: use null. List any field you are not confident about in "unsure".';
  if (kind === "receipt") return `This is a photo of a car service or repair receipt. Extract:
- shop: the business name
- date: the service date as YYYY-MM-DD${year ? "" : ""}
- total: the final amount paid, as a number
- odometer: the mileage written on the receipt, as a whole number (often labeled "odometer", "mileage", "miles in")
- work: which of these maintenance items were done. Use the exact names from this list, and only ones the receipt clearly shows:
${list}
- other_work: any other work on the receipt that is not in the list, as a short comma separated phrase, or null
${common}`;
  if (kind === "sticker") return `This is a photo of a car's tire and loading information placard (usually on the driver's door jamb). Extract the recommended COLD tire pressure in PSI for the front tires (psi_front) and rear tires (psi_rear). Ignore the spare tire and the maximum pressure on the tire sidewall. If the sticker shows kPa and PSI, use PSI. ${common}`;
  return `This is a photo of a maintenance schedule page from a car owner's manual. List each maintenance task on the page with its interval for normal driving conditions:
- name: the task as written
- match: the closest name from this list if it is the same task, otherwise null:
${list}
- miles: the interval in miles as a whole number, or null if not given
- months: the interval in months as a whole number, or null if not given
Only include tasks with an interval. If the page gives both normal and severe schedules, use normal. ${common}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "Please sign in again." }, 401);

    const { vehicle_id, kind, image, media_type } = await req.json().catch(() => ({}));
    if (!NEEDS[kind]) return json({ error: "Unknown scan type." }, 400);
    if (typeof image !== "string" || image.length < 100) return json({ error: "No photo was sent." }, 400);
    if (image.length > 7_000_000) return json({ error: "That photo is too large. Try again with a smaller photo." }, 413);
    const mt = ["image/jpeg", "image/png", "image/webp"].includes(media_type) ? media_type : "image/jpeg";

    // Car access: owner, or a family member the owner added (confirmed email only).
    const { data: car } = await admin.from("vehicles").select("id,user_id,year").eq("id", vehicle_id).maybeSingle();
    if (!car) return json({ error: "Car not found." }, 404);
    let level: string | null = car.user_id === user.id ? "owner" : null;
    if (!level && user.email && user.email_confirmed_at) {
      const { data: acc } = await admin.from("vehicle_access").select("level").eq("vehicle_id", car.id).eq("email", user.email.toLowerCase());
      const rank = ["manage", "add", "view"];
      level = (acc || []).map((a) => a.level).sort((a, b) => rank.indexOf(a) - rank.indexOf(b))[0] || null;
    }
    if (!level) return json({ error: "Car not found." }, 404);
    if (!NEEDS[kind].includes(level)) return json({ error: "You do not have permission to do that on this car." }, 403);

    // Plan: the car owner's. Family members use the owner's plan.
    const { data: plan } = await admin.rpc("plan_of", { uid: car.user_id });
    if (!plan || plan === "free") return json({ error: "PLAN_LIMIT: AI scans are part of Premium." }, 402);

    const cap = Number(Deno.env.get("AI_SCAN_MONTHLY_CAP") || 100);
    const start = new Date(); start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
    const { count } = await admin.from("ai_scans").select("id", { count: "exact", head: true }).eq("owner_id", car.user_id).gte("created_at", start.toISOString());
    if ((count ?? 0) >= cap) return json({ error: `This account has used its ${cap} AI scans for this month. You can still type entries in.` }, 429);

    const key = Deno.env.get("ANTHROPIC_API_KEY");
    if (!key) return json({ error: "AI scanning is not set up yet. Type it in instead." }, 503);

    const { data: items } = await admin.from("schedule_items").select("name").eq("vehicle_id", car.id).order("sort");
    const names = (items || []).map((i) => i.name);
    await admin.from("ai_scans").insert({ owner_id: car.user_id, user_id: user.id, vehicle_id: car.id, kind });

    const client = new Anthropic({ apiKey: key });
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "low", format: { type: "json_schema", schema: schemaFor(kind) } },
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: mt, data: image } },
        { type: "text", text: promptFor(kind, names, car.year) },
      ] }],
    } as any);
    if (response.stop_reason === "refusal") return json({ unreadable: true });
    const text = response.content.find((b: any) => b.type === "text") as any;
    let fields: any;
    try { fields = JSON.parse(text?.text || ""); } catch { return json({ unreadable: true }); }
    if (!fields.readable) return json({ unreadable: true });

    // Keep only item names that really exist on this car.
    if (kind === "receipt") fields.work = (fields.work || []).filter((w: string) => names.includes(w));
    if (kind === "manual") fields.items = (fields.items || []).filter((i: any) => i.miles || i.months).map((i: any) => ({ ...i, match: names.includes(i.match) ? i.match : null }));
    return json({ ok: true, kind, fields });
  } catch (e) {
    const err = e as any;
    if (err?.status === 401) return json({ error: "AI scanning is not set up correctly. Type it in instead." }, 503);
    return json({ error: "The scan did not work this time. Try again or type it in." }, 500);
  }
});

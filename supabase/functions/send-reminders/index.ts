// Sends "service due" emails.
// 1) Once a day, the database's scheduler calls this with a secret header and it emails everyone who has something due.
// 2) A signed-in person can tap "Send me a test reminder" to get their own email right away.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const SOON_MILES = 500, SOON_DAYS = 30, REPEAT_DAYS = 14;

function addMonths(d: Date, m: number) { const x = new Date(d); x.setMonth(x.getMonth() + m); return x; }

// Same rules as the app: your own target wins over the standard one, and count from the last time it was done.
// Never logged: the app asks "Last done?" instead of guessing, so no email.
function dueInfo(item: any, v: any) {
  if (!item.last_done_date && item.last_done_mileage == null) return { overdue: false, soon: false, dueDate: null, dueMiles: null, key: "" };
  const custom = item.custom_miles != null || item.custom_months != null;
  const iMiles = custom ? item.custom_miles : item.interval_miles;
  const iMonths = custom ? item.custom_months : item.interval_months;
  const baseDate = item.last_done_date;
  const baseMiles = item.last_done_mileage;
  const dueDate = iMonths && baseDate ? addMonths(new Date(baseDate), iMonths) : null;
  const dueMiles = iMiles && baseMiles != null ? baseMiles + iMiles : null;
  const daysLeft = dueDate ? Math.round((dueDate.getTime() - Date.now()) / 864e5) : null;
  const milesLeft = dueMiles != null && v.current_mileage != null ? dueMiles - v.current_mileage : null;
  const overdue = (daysLeft != null && daysLeft < 0) || (milesLeft != null && milesLeft < 0);
  const soon = !overdue && ((daysLeft != null && daysLeft <= SOON_DAYS) || (milesLeft != null && milesLeft <= SOON_MILES));
  return { overdue, soon, dueDate, dueMiles, key: `${item.id}:${baseDate}:${baseMiles}:${iMiles}:${iMonths}` };
}

const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

async function sendEmail(to: string, subject: string, html: string) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: Deno.env.get("FROM_EMAIL") || "CarKeptRight <onboarding@resend.dev>", to, subject, html }),
  });
  if (!r.ok) throw new Error(`Email failed: ${await r.text()}`);
}

// Paid plans that count (same rule as the database's plan_of).
const paid = (p: any) => p && p.plan !== "free" && ["active", "trialing", "past_due"].includes(p.plan_status);

// Cars this person gets reminders for: their own, plus cars shared with them at Add or Manage on a paid owner's plan.
async function carsFor(admin: any, userId: string, email: string) {
  const { data: own } = await admin.from("vehicles").select("*").eq("user_id", userId);
  const cars = [...(own || [])];
  if (email) {
    const { data: acc } = await admin.from("vehicle_access").select("vehicle_id,owner_id")
      .eq("email", email.toLowerCase()).in("level", ["add", "manage"]);
    const owners = [...new Set((acc || []).map((a: any) => a.owner_id))];
    if (owners.length) {
      const { data: profs } = await admin.from("profiles").select("id,plan,plan_status").in("id", owners);
      const ok = new Set((profs || []).filter(paid).map((p: any) => p.id));
      const ids = (acc || []).filter((a: any) => ok.has(a.owner_id)).map((a: any) => a.vehicle_id);
      if (ids.length) {
        const { data: shared } = await admin.from("vehicles").select("*").in("id", ids);
        for (const v of shared || []) if (!cars.some((c) => c.id === v.id)) cars.push(v);
      }
    }
  }
  return cars;
}

async function buildFor(admin: any, userId: string, email: string, plan: string, force: boolean) {
  const vehicles = await carsFor(admin, userId, email);
  const ids = vehicles.map((v: any) => v.id);
  const { data: items } = ids.length ? await admin.from("schedule_items").select("*").in("vehicle_id", ids) : { data: [] };
  const { data: sent } = await admin.from("reminder_log").select("item_key,sent_at").eq("user_id", userId)
    .gte("sent_at", new Date(Date.now() - REPEAT_DAYS * 864e5).toISOString());
  const recent = new Set((sent || []).map((r: any) => r.item_key));
  const lines: string[] = [], keys: string[] = [];
  for (const v of vehicles || []) {
    const name = v.nickname || `${v.year ?? ""} ${v.make} ${v.model}`.trim();
    for (const it of (items || []).filter((i: any) => i.vehicle_id === v.id)) {
      const d = dueInfo(it, v);
      if (!d.overdue && !d.soon) continue;
      if (!force && recent.has(d.key)) continue;
      const when = [d.dueMiles ? `${d.dueMiles.toLocaleString()} mi` : "", d.dueDate ? d.dueDate.toDateString() : ""].filter(Boolean).join(" or ");
      lines.push(`<li><b>${esc(name)}</b>: ${esc(it.name)} ${d.overdue ? "<b style='color:#b42318'>is overdue</b>" : "is due soon"} (${esc(when)})</li>`);
      keys.push(d.key);
    }
  }
  if (plan !== "free") {
    const { data: buys } = await admin.from("purchases").select("*").eq("user_id", userId).not("warranty_expires", "is", null);
    for (const b of buys || []) {
      const days = Math.round((new Date(b.warranty_expires).getTime() - Date.now()) / 864e5);
      const key = `w:${b.id}:${b.warranty_expires}`;
      if (days < 0 || days > SOON_DAYS || (!force && recent.has(key))) continue;
      lines.push(`<li>Warranty on <b>${esc(b.description)}</b> ends ${esc(b.warranty_expires)} (in ${days} days)</li>`);
      keys.push(key);
    }
  }
  return { lines, keys };
}

function emailHtml(lines: string[]) {
  const app = Deno.env.get("APP_URL");
  return `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#111">
  <h2 style="margin:0 0 12px">Service reminder</h2>
  <ul>${lines.join("")}</ul>
  <p><a href="${app}" style="background:#0b5cff;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;display:inline-block">Open CarKeptRight</a></p>
  <p style="color:#555;font-size:13px">Mileage-based dates use the last mileage you entered. Update it in the app for better timing.
  You can turn these emails off on the Account page.</p></div>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    // Daily run from the scheduler
    const cron = req.headers.get("x-cron-secret");
    if (cron && cron === Deno.env.get("CRON_SECRET")) {
      const { data: people } = await admin.from("profiles").select("id,email,plan,plan_status").eq("reminder_email", true);
      let sent = 0;
      for (const p of people || []) {
        const plan = paid(p) ? p.plan : "free";
        const { lines, keys } = await buildFor(admin, p.id, p.email, plan, false);
        if (!lines.length || !p.email) continue;
        try {
          await sendEmail(p.email, `Car service due: ${lines.length} item${lines.length > 1 ? "s" : ""}`, emailHtml(lines));
          await admin.from("reminder_log").insert(keys.map((k) => ({ user_id: p.id, item_key: k })));
          sent++;
        } catch (e) { console.error(p.id, (e as Error).message); }
      }
      return json({ sent });
    }

    // "Send me a test reminder" from the app
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "Please sign in again." }, 401);
    const { data: prof } = await admin.from("profiles").select("plan,plan_status").eq("id", user.id).single();
    const { lines } = await buildFor(admin, user.id, user.email || "", paid(prof) ? prof.plan : "free", true);
    const body = lines.length ? lines : ["<li>Nothing is due in the next 30 days or 500 miles. Nice work!</li>"];
    await sendEmail(user.email!, "CarKeptRight: your service reminder", emailHtml(body));
    return json({ ok: true, items: lines.length });
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

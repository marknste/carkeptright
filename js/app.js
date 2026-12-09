import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, APP_NAME, PLANS } from './config.js';
import { buildSchedule, dueInfo } from './schedule.js';
import { makePdf } from './pdf.js';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
const app = document.getElementById('app');
const APP_URL = location.origin + location.pathname;
let session = null, profile = null, recovering = false;

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = app) => root.querySelector(sel);
// Today's date on the person's own clock (not London time), as YYYY-MM-DD.
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const miles = (n) => (n == null || n === '' ? '' : Number(n).toLocaleString() + ' mi');
const money = (n) => (n == null || n === '' ? '' : '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const fmtDate = (d) => (d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/[^0-9.]/g, '')));
const vName = (v) => v.nickname || `${v.year ?? ''} ${v.make} ${v.model}`.trim();
const vFull = (v) => `${v.year ?? ''} ${v.make} ${v.model}${v.trim ? ' ' + v.trim : ''}`.trim();
function toast(msg, ms = 2600) { const t = document.getElementById('toast'); t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), ms); }
function render(html) { app.innerHTML = html; window.scrollTo(0, 0); }
function planOf() { const p = profile?.plan || 'free'; return p !== 'free' && ['active', 'trialing', 'past_due'].includes(profile?.plan_status) ? p : 'free'; }
function friendly(err) {
  const m = err?.message || String(err);
  if (m.includes('PLAN_LIMIT')) return m.split('PLAN_LIMIT:')[1].trim();
  if (m.includes('Invalid login')) return 'That email and password do not match.';
  return m;
}
function showError(form, err) {
  const box = form.querySelector('.err') || form.appendChild(Object.assign(document.createElement('p'), { className: 'err' }));
  const m = friendly(err);
  box.innerHTML = esc(m) + (String(err?.message).includes('PLAN_LIMIT') ? ' <a href="#/account">See plans</a>' : '');
}
async function busy(btn, fn) { const old = btn.textContent; btn.disabled = true; btn.textContent = 'Saving…'; try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; } }
async function callFn(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) { let msg = error.message; try { msg = (await error.context.json()).error || msg; } catch {} throw new Error(msg); }
  if (data?.error) throw new Error(data.error);
  return data;
}

// Shrinks photos before upload so they load fast and use little storage.
async function compress(file) {
  if (!file.type.startsWith('image/') || file.type === 'image/heic') return file;
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) return file;
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.8));
}
async function uploadPhotos(vehicleId, files) {
  const paths = [];
  for (const f of files) {
    const blob = await compress(f);
    const ext = blob.type === 'application/pdf' ? 'pdf' : blob.type === 'image/heic' ? 'heic' : 'jpg';
    const path = `${session.user.id}/${vehicleId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await sb.storage.from('receipts').upload(path, blob, { contentType: blob.type || 'image/jpeg' });
    if (error) throw error;
    paths.push(path);
  }
  return paths;
}
async function signed(paths) {
  if (!paths?.length) return [];
  const { data } = await sb.storage.from('receipts').createSignedUrls(paths, 3600);
  return (data || []).map((d, i) => ({ path: paths[i], url: d.signedUrl }));
}
function thumbsHtml(list, removable = false) {
  return `<div class="thumbs">${list.map((p) => {
    const isPdf = p.path.endsWith('.pdf');
    const inner = isPdf ? '<span class="center small" style="display:flex;height:100%;align-items:center;justify-content:center">PDF</span>' : `<img src="${esc(p.url)}" alt="Receipt photo" loading="lazy">`;
    return removable
      ? `<div class="t">${inner}<button type="button" class="x" data-remove="${esc(p.path)}" aria-label="Remove photo">×</button></div>`
      : `<a href="${esc(p.url)}" target="_blank" rel="noopener">${inner}</a>`;
  }).join('')}</div>`;
}
function photoInput() {
  return `<label for="photos">Receipt photos</label>
    <input id="photos" name="photos" type="file" accept="image/*,application/pdf" multiple>
    <p class="hint">Take a picture of the receipt or pick one from your photos.</p>`;
}

// ---------- data ----------
async function loadProfile() {
  const { data } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
  profile = data;
}
async function getVehicle(id) {
  const { data, error } = await sb.from('vehicles').select('*').eq('id', id).single();
  if (error) throw error; return data;
}

// ---------- router ----------
const routes = [
  [/^#\/share\/([a-f0-9]+)$/, viewShare, false],
  [/^#\/login$/, viewLogin, false],
  [/^#\/signup$/, viewSignup, false],
  [/^#\/forgot$/, viewForgot, false],
  [/^#\/reset$/, viewReset, true],
  [/^#\/?$/, viewGarage, true],
  [/^#\/add$/, viewAddVehicle, true],
  [/^#\/account$/, viewAccount, true],
  [/^#\/v\/([\w-]+)\/edit$/, viewEditVehicle, true],
  [/^#\/v\/([\w-]+)\/item\/(new|[\w-]+)$/, viewItem, true],
  [/^#\/v\/([\w-]+)\/service\/(new|[\w-]+)$/, viewService, true],
  [/^#\/v\/([\w-]+)\/purchase\/(new|[\w-]+)$/, viewPurchase, true],
  [/^#\/v\/([\w-]+)(?:\/(schedule|history|purchases|report))?$/, viewVehicle, true],
];
async function route() {
  const raw = location.hash || '#/';
  if (raw.startsWith('#access_token') || raw.startsWith('#error')) return; // Supabase handles these
  if (recovering && raw !== '#/reset') { location.hash = '#/reset'; return; }
  const [hash, query] = raw.split('?');
  const params = new URLSearchParams(query || '');
  document.getElementById('accountBtn').hidden = !session;
  for (const [re, fn, needsAuth] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    if (needsAuth && !session) { location.hash = '#/login'; return; }
    if (!needsAuth && session && ['#/login', '#/signup'].includes(hash)) { location.hash = '#/'; return; }
    try { await fn(...m.slice(1), params); } catch (e) { render(`<div class="card"><p class="err">${esc(friendly(e))}</p><a class="btn secondary" href="#/">Back to garage</a></div>`); }
    return;
  }
  location.hash = '#/';
}

// ---------- auth screens ----------
function authShell(title, body, foot = '') {
  render(`<h1>${title}</h1><form class="card" id="f" novalidate>${body}<p class="err" hidden></p></form>${foot}
    <p class="footer-links"><a href="privacy.html">Privacy</a> · <a href="terms.html">Terms</a></p>`);
  return $('#f');
}
function viewLogin() {
  const f = authShell('Welcome back', `
    <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
    <label for="pw">Password</label><input id="pw" name="pw" type="password" autocomplete="current-password" required>
    <p></p><button class="btn">Log in</button>`,
    `<a class="btn secondary" href="#/signup">Create a free account</a><p class="center"><a href="#/forgot" class="back">Forgot your password?</a></p>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    await busy(f.querySelector('button'), async () => {
      const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.pw.value });
      if (error) showError(f, error);
    });
  };
}
function viewSignup() {
  const f = authShell('Create your free account', `
    <p class="muted">Track maintenance, get reminders, and build a service history that helps you sell for more.</p>
    <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
    <label for="pw">Password</label><input id="pw" name="pw" type="password" autocomplete="new-password" minlength="8" required>
    <p class="hint">At least 8 characters.</p>
    <label class="check"><input type="checkbox" name="agree" required> I agree to the <a href="terms.html" target="_blank">Terms</a> and <a href="privacy.html" target="_blank">Privacy Policy</a></label>
    <button class="btn">Create account</button>`,
    `<p class="center">Already have an account? <a href="#/login" class="back">Log in</a></p>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (f.pw.value.length < 8) return showError(f, 'Please use at least 8 characters for your password.');
    if (!f.agree.checked) return showError(f, 'Please agree to the Terms and Privacy Policy.');
    await busy(f.querySelector('button'), async () => {
      const { data, error } = await sb.auth.signUp({ email: f.email.value.trim(), password: f.pw.value, options: { emailRedirectTo: APP_URL } });
      if (error) return showError(f, error);
      if (!data.session) render(`<div class="card stack"><h1>Check your email</h1><p>We sent a confirmation link to <b>${esc(f.email.value)}</b>. Tap it to finish signing up.</p><a class="btn secondary" href="#/login">Back to log in</a></div>`);
    });
  };
}
function viewForgot() {
  const f = authShell('Reset your password', `
    <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
    <p></p><button class="btn">Email me a reset link</button>`, `<p class="center"><a href="#/login" class="back">Back to log in</a></p>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    await busy(f.querySelector('button'), async () => {
      const { error } = await sb.auth.resetPasswordForEmail(f.email.value.trim(), { redirectTo: APP_URL });
      if (error) return showError(f, error);
      render(`<div class="card stack"><h1>Check your email</h1><p>If an account exists for that address, a reset link is on its way.</p><a class="btn secondary" href="#/login">Back to log in</a></div>`);
    });
  };
}
function viewReset() {
  const f = authShell('Choose a new password', `
    <label for="pw">New password</label><input id="pw" name="pw" type="password" autocomplete="new-password" minlength="8" required>
    <p></p><button class="btn">Save new password</button>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (f.pw.value.length < 8) return showError(f, 'Please use at least 8 characters.');
    await busy(f.querySelector('button'), async () => {
      const { error } = await sb.auth.updateUser({ password: f.pw.value });
      if (error) return showError(f, error);
      recovering = false; toast('Password updated'); location.hash = '#/';
    });
  };
}

// ---------- garage ----------
async function viewGarage() {
  const [{ data: vehicles }, { data: items }] = await Promise.all([
    sb.from('vehicles').select('*').order('created_at'),
    sb.from('schedule_items').select('*'),
  ]);
  const plan = planOf();
  const cards = (vehicles || []).map((v) => {
    const st = (items || []).filter((i) => i.vehicle_id === v.id).map((i) => dueInfo(i, v).status);
    const over = st.filter((s) => s === 'overdue').length, soon = st.filter((s) => s === 'soon').length, unk = st.filter((s) => s === 'unknown').length;
    const pill = over ? `<span class="pill overdue">${over} overdue</span>` : soon ? `<span class="pill soon">${soon} due soon</span>` : unk ? `<span class="pill unknown">${unk} to fill in</span>` : '<span class="pill ok">All good</span>';
    return `<a class="card row" href="#/v/${v.id}"><div class="grow"><b>${esc(vName(v))}</b><div class="muted small">${esc(vFull(v))}${v.current_mileage != null ? ' · ' + miles(v.current_mileage) : ''}</div></div>${pill}</a>`;
  }).join('');
  render(`
    <div class="row"><h1 class="grow">My garage</h1><span class="pill plan">${PLANS[plan].name}</span></div>
    ${cards || `<div class="card stack center"><p><b>Add your first car</b></p><p class="muted">Enter the VIN or the year, make and model. We'll build its maintenance schedule automatically.</p></div>`}
    <a class="btn" href="#/add">+ Add a vehicle</a>
    <p class="hint center">${PLANS[plan].name} plan: ${(vehicles || []).length} of ${PLANS[plan].vehicles} vehicle${PLANS[plan].vehicles > 1 ? 's' : ''} used</p>`);
}

// ---------- add / edit vehicle ----------
const MAKES = ['Acura','Alfa Romeo','Audi','BMW','Buick','Cadillac','Chevrolet','Chrysler','Dodge','Fiat','Ford','Genesis','GMC','Honda','Hyundai','Infiniti','Jaguar','Jeep','Kia','Land Rover','Lexus','Lincoln','Mazda','Mercedes-Benz','Mini','Mitsubishi','Nissan','Polestar','Porsche','Ram','Rivian','Subaru','Tesla','Toyota','Volkswagen','Volvo'];
function fuelFrom(r) {
  const e = (r.ElectrificationLevel || '').toLowerCase(), f = (r.FuelTypePrimary || '').toLowerCase();
  if (e.includes('bev') || f === 'electric') return 'electric';
  if (e.includes('hev') || e.includes('hybrid')) return 'hybrid';
  if (f.includes('diesel')) return 'diesel';
  return 'gas';
}
function vehicleFields(v = {}) {
  const yr = new Date().getFullYear() + 1;
  return `
    <label for="year">Year</label>
    <select id="year" name="year" required><option value="">Choose year</option>${Array.from({ length: yr - 1979 }, (_, i) => yr - i).map((y) => `<option ${v.year == y ? 'selected' : ''}>${y}</option>`).join('')}</select>
    <label for="make">Make</label>
    <input id="make" name="make" list="makes" value="${esc(v.make)}" placeholder="e.g. Toyota" required autocomplete="off">
    <datalist id="makes">${MAKES.map((m) => `<option value="${m}">`).join('')}</datalist>
    <label for="model">Model</label>
    <input id="model" name="model" list="models" value="${esc(v.model)}" placeholder="e.g. Camry" required autocomplete="off">
    <datalist id="models"></datalist>
    <label for="trim">Trim (optional)</label><input id="trim" name="trim" value="${esc(v.trim)}">
    <label for="fuel_type">Engine type</label>
    <select id="fuel_type" name="fuel_type">${[['gas', 'Gas'], ['hybrid', 'Hybrid'], ['diesel', 'Diesel'], ['electric', 'Electric']].map(([k, l]) => `<option value="${k}" ${v.fuel_type === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <label for="nickname">Nickname (optional)</label><input id="nickname" name="nickname" value="${esc(v.nickname)}" placeholder="e.g. Mom's car">
    <label for="purchase_date">When did you get it?</label><input id="purchase_date" name="purchase_date" type="date" max="${today()}" value="${esc(v.purchase_date)}">
    <label for="purchase_mileage">Mileage when you got it</label><input id="purchase_mileage" name="purchase_mileage" inputmode="numeric" value="${v.purchase_mileage ?? ''}">
    <label for="current_mileage">Current mileage</label><input id="current_mileage" name="current_mileage" inputmode="numeric" value="${v.current_mileage ?? ''}" required>`;
}
function wireModels(f) {
  const load = async () => {
    const make = f.make.value.trim(), year = f.year.value;
    if (!make || !year) return;
    try {
      const r = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMakeYear/make/${encodeURIComponent(make)}/modelyear/${year}?format=json`);
      const d = await r.json();
      const names = [...new Set((d.Results || []).map((x) => x.Model_Name))].sort();
      $('#models', f).innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('');
    } catch {}
  };
  f.make.addEventListener('change', load); f.year.addEventListener('change', load);
}
function readVehicle(f) {
  return {
    year: num(f.year.value), make: f.make.value.trim(), model: f.model.value.trim(), trim: f.trim.value.trim() || null,
    fuel_type: f.fuel_type.value, nickname: f.nickname.value.trim() || null, purchase_date: f.purchase_date.value || null,
    purchase_mileage: num(f.purchase_mileage.value), current_mileage: num(f.current_mileage.value),
  };
}
function viewAddVehicle() {
  render(`<a class="back" href="#/">‹ Garage</a><h1>Add a vehicle</h1>
    <form class="card" id="vinf"><label for="vin">Have the VIN? (fastest)</label>
      <input id="vin" name="vin" maxlength="17" autocapitalize="characters" placeholder="17 characters" autocomplete="off">
      <p class="hint">It's on your registration, insurance card, or the driver's side dashboard.</p>
      <p></p><button class="btn secondary">Look up VIN</button><p class="err" hidden></p></form>
    <form class="card" id="f" novalidate>${vehicleFields({ fuel_type: 'gas' })}<input type="hidden" name="vin"><p></p><button class="btn">Save vehicle</button></form>`);
  const vf = $('#vinf'), f = $('#f');
  wireModels(f);
  vf.onsubmit = async (e) => {
    e.preventDefault();
    const vin = vf.vin.value.trim().toUpperCase();
    const err = vf.querySelector('.err');
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) { err.hidden = false; err.textContent = 'A VIN has 17 letters and numbers (never I, O or Q).'; return; }
    await busy(vf.querySelector('button'), async () => {
      try {
        const r = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`);
        const d = (await r.json()).Results[0];
        if (!d.Make) throw new Error('not found');
        f.year.value = d.ModelYear; f.make.value = d.Make.charAt(0) + d.Make.slice(1).toLowerCase();
        f.model.value = d.Model; f.trim.value = d.Trim || ''; f.fuel_type.value = fuelFrom(d); f.vin.value = vin;
        err.hidden = true; toast(`Found: ${d.ModelYear} ${d.Make} ${d.Model}`); f.current_mileage.focus();
      } catch { err.hidden = false; err.textContent = "We couldn't decode that VIN. Please fill in the details below."; }
    });
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = { ...readVehicle(f), vin: f.vin.value || null };
    if (!v.year || !v.make || !v.model || v.current_mileage == null) return showError(f, 'Please fill in year, make, model and current mileage.');
    await busy(f.querySelector('button'), async () => {
      const { data, error } = await sb.from('vehicles').insert(v).select().single();
      if (error) return showError(f, error);
      const items = buildSchedule(v).map((i) => ({ ...i, vehicle_id: data.id }));
      const { error: e2 } = await sb.from('schedule_items').insert(items);
      if (e2) return showError(f, e2);
      toast('Vehicle added with its maintenance schedule');
      location.hash = `#/v/${data.id}`;
    });
  };
}
async function viewEditVehicle(id) {
  const v = await getVehicle(id);
  render(`<a class="back" href="#/v/${id}">‹ Back</a><h1>Edit vehicle</h1>
    <form class="card" id="f" novalidate>${vehicleFields(v)}
    <label for="vin">VIN</label><input id="vin" name="vin" maxlength="17" value="${esc(v.vin)}" autocapitalize="characters">
    <p></p><button class="btn">Save changes</button></form>
    <button class="btn danger" id="del">Delete this vehicle</button>
    <p class="hint center">Deleting removes its schedule, history, purchases and share links.</p>`);
  const f = $('#f'); wireModels(f);
  f.onsubmit = async (e) => {
    e.preventDefault();
    await busy(f.querySelector('button'), async () => {
      const { error } = await sb.from('vehicles').update({ ...readVehicle(f), vin: f.vin.value.trim().toUpperCase() || null, mileage_updated_at: new Date().toISOString() }).eq('id', id);
      if (error) return showError(f, error);
      toast('Saved'); location.hash = `#/v/${id}`;
    });
  };
  $('#del').onclick = async () => {
    if (!confirm(`Delete ${vName(v)} and all of its records? This cannot be undone.`)) return;
    const [{ data: s }, { data: p }] = await Promise.all([sb.from('services').select('receipt_paths').eq('vehicle_id', id), sb.from('purchases').select('receipt_paths').eq('vehicle_id', id)]);
    const paths = [...(s || []), ...(p || [])].flatMap((r) => r.receipt_paths);
    if (paths.length) await sb.storage.from('receipts').remove(paths);
    const { error } = await sb.from('vehicles').delete().eq('id', id);
    if (error) return toast(friendly(error));
    toast('Vehicle deleted'); location.hash = '#/';
  };
}

// ---------- vehicle detail ----------
async function viewVehicle(id, tab = 'schedule') {
  const v = await getVehicle(id);
  const tabs = ['schedule', 'history', 'purchases', 'report'].map((t) => `<a href="#/v/${id}/${t}" class="${t === tab ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</a>`).join('');
  const head = `<a class="back" href="#/">‹ Garage</a>
    <div class="row"><div class="grow"><h1>${esc(vName(v))}</h1><div class="muted">${esc(vFull(v))}</div></div><a class="btn small secondary" href="#/v/${id}/edit">Edit</a></div>
    <form class="card row" id="mf" style="margin-top:12px"><div class="grow"><label for="cm" style="margin:0 0 4px">Current mileage</label>
      <input id="cm" name="cm" inputmode="numeric" value="${v.current_mileage ?? ''}"></div><button class="btn small" style="align-self:flex-end">Update</button></form>
    <nav class="tabs">${tabs}</nav>`;
  let body = '';
  if (tab === 'schedule') body = await scheduleTab(v);
  if (tab === 'history') body = await historyTab(v);
  if (tab === 'purchases') body = await purchasesTab(v);
  if (tab === 'report') body = await reportTab(v);
  render(head + body);
  const mf = $('#mf');
  mf.onsubmit = async (e) => {
    e.preventDefault();
    const n = num(mf.cm.value);
    if (n == null) return;
    const { error } = await sb.from('vehicles').update({ current_mileage: n, mileage_updated_at: new Date().toISOString() }).eq('id', id);
    if (error) return toast(friendly(error));
    toast('Mileage updated'); route();
  };
  if (tab === 'report') wireReport(v);
}

async function scheduleTab(v) {
  const { data: items } = await sb.from('schedule_items').select('*').eq('vehicle_id', v.id).order('sort');
  const order = { overdue: 0, soon: 1, unknown: 2, ok: 3 };
  const rows = (items || []).map((i) => ({ i, d: dueInfo(i, v) })).sort((a, b) => order[a.d.status] - order[b.d.status]);
  const label = { overdue: 'Overdue', soon: 'Due soon', ok: 'OK', unknown: 'Last done?' };
  const unknown = rows.filter((r) => r.d.status === 'unknown').length;
  return `${unknown ? `<p class="banner">${unknown} item${unknown > 1 ? 's' : ''} need${unknown > 1 ? '' : 's'} a "last done" date. Tap one and enter roughly when it was last done (a guess is fine), or tap Log it if you just had it done.</p>` : ''}
  <div class="card">${rows.map(({ i, d }) => {
    const due = [d.dueMiles ? miles(d.dueMiles) : '', d.dueDate ? fmtDate(d.dueDate.toISOString().slice(0, 10)) : ''].filter(Boolean).join(' or ');
    const last = i.last_done_date ? `Last done ${fmtDate(i.last_done_date)}${i.last_done_mileage ? ' at ' + miles(i.last_done_mileage) : ''}` : 'Not logged yet';
    const line = d.status === 'unknown' ? `Every ${[i.interval_miles ? miles(i.interval_miles) : '', i.interval_months ? i.interval_months + ' months' : ''].filter(Boolean).join(' or ')}<br>Tap to add when it was last done` : `Due ${esc(due)}<br>${esc(last)}`;
    return `<div class="item"><a class="grow" href="#/v/${v.id}/item/${i.id}" style="color:inherit;text-decoration:none"><b>${esc(i.name)}</b>
      <span class="small muted">${line}</span></a>
      <div style="text-align:right"><span class="pill ${d.status}">${label[d.status]}</span><br>
      <a class="btn small secondary" style="margin-top:6px" href="#/v/${v.id}/service/new?item=${i.id}">Log it</a></div></div>`;
  }).join('') || '<p class="muted">No schedule items.</p>'}</div>
  <a class="btn secondary" href="#/v/${v.id}/item/new">+ Add a custom item</a>
  <p class="hint">Schedules follow typical manufacturer intervals for your brand, year and engine type. Tap any item to change its interval to match your owner's manual.</p>`;
}

async function historyTab(v) {
  const { data } = await sb.from('services').select('*').eq('vehicle_id', v.id).order('date', { ascending: false });
  const rows = await Promise.all((data || []).map(async (s) => {
    const ph = await signed(s.receipt_paths);
    return `<div class="item" style="display:block"><a href="#/v/${v.id}/service/${s.id}" class="row" style="color:inherit;text-decoration:none">
      <div class="grow"><b>${esc(s.title)}</b><span class="small muted">${fmtDate(s.date)}${s.mileage ? ' · ' + miles(s.mileage) : ''}${s.shop ? ' · ' + esc(s.shop) : ''}</span></div>
      <b>${money(s.cost)}</b></a>${ph.length ? thumbsHtml(ph) : ''}</div>`;
  }));
  const total = (data || []).reduce((a, s) => a + Number(s.cost || 0), 0);
  return `<a class="btn" href="#/v/${v.id}/service/new">+ Log a service</a><p></p>
    <div class="card">${rows.join('') || '<p class="muted">No services logged yet. Add past services too: a complete history helps at resale.</p>'}</div>
    ${data?.length ? `<p class="muted center">${data.length} service${data.length === 1 ? '' : 's'} · ${money(total)} total</p>` : ''}`;
}

function warrantyStatus(p) {
  if (!p.warranty_expires) return '';
  const days = Math.round((new Date(p.warranty_expires + 'T12:00:00') - Date.now()) / 864e5);
  if (days < 0) return '<span class="pill overdue">Warranty ended</span>';
  if (days <= 30) return `<span class="pill soon">Warranty ends in ${days} days</span>`;
  return `<span class="pill ok">Warranty until ${fmtDate(p.warranty_expires)}</span>`;
}
async function purchasesTab(v) {
  const { data } = await sb.from('purchases').select('*').eq('vehicle_id', v.id).order('date', { ascending: false });
  const rows = await Promise.all((data || []).map(async (p) => {
    const ph = await signed(p.receipt_paths);
    return `<div class="item" style="display:block"><a href="#/v/${v.id}/purchase/${p.id}" class="row" style="color:inherit;text-decoration:none">
      <div class="grow"><b>${esc(p.description)}</b><span class="small muted">${esc(cap(p.category))} · ${fmtDate(p.date)}${p.vendor ? ' · ' + esc(p.vendor) : ''}</span></div><b>${money(p.cost)}</b></a>
      <div style="margin-top:6px">${warrantyStatus(p)}</div>${ph.length ? thumbsHtml(ph) : ''}</div>`;
  }));
  return `<a class="btn" href="#/v/${v.id}/purchase/new">+ Add a purchase</a><p></p>
    <div class="card">${rows.join('') || '<p class="muted">Track tires, batteries and parts with their receipts and warranties.</p>'}</div>
    ${planOf() === 'free' ? '<p class="hint center">Free plan: 3 purchase records. Plus adds unlimited records and warranty expiry emails.</p>' : ''}`;
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

async function reportTab(v) {
  const [{ data: s }, { data: p }, { data: links }] = await Promise.all([
    sb.from('services').select('cost').eq('vehicle_id', v.id),
    sb.from('purchases').select('cost').eq('vehicle_id', v.id),
    sb.from('share_links').select('*').eq('vehicle_id', v.id).eq('revoked', false).order('created_at', { ascending: false }).limit(1),
  ]);
  const total = [...(s || []), ...(p || [])].reduce((a, r) => a + Number(r.cost || 0), 0);
  const link = links?.[0];
  const url = link ? `${APP_URL}#/share/${link.token}` : '';
  const free = planOf() === 'free';
  return `<div class="card"><div class="stat"><div><b>${s?.length || 0}</b>services</div><div><b>${p?.length || 0}</b>purchases</div><div><b>${money(total).replace('.00', '')}</b>invested</div></div></div>
    <div class="card stack"><h2 style="margin-top:0">PDF report</h2><p class="muted">A clean, printable history of everything done to this car. Great to hand a buyer or keep with your records.</p>
      <button class="btn" id="pdf">Download PDF report</button></div>
    <div class="card stack"><h2 style="margin-top:0">Shareable buyer link</h2>
      <p class="muted">A private web link buyers can open on any phone to see the full history with receipt photos. Your name and email are never shown, and the VIN is partly hidden.</p>
      ${free ? '<p class="banner">Shareable links are part of Plus.</p><a class="btn" href="#/account">See plans</a>'
      : link ? `<div class="linkbox" id="lnk">${esc(url)}</div><div class="btnrow"><button class="btn" id="copy">Copy link</button><a class="btn secondary" href="${esc(url)}" target="_blank" rel="noopener">Preview</a></div>
        <button class="btn danger" id="revoke">Turn off this link</button>`
      : '<button class="btn" id="mk">Create share link</button>'}</div>`;
}
function wireReport(v) {
  $('#pdf').onclick = (e) => busy(e.target, async () => {
    const data = await loadReportData(v);
    await makePdf(data, planOf() === 'free');
  });
  $('#mk') && ($('#mk').onclick = async () => {
    const { error } = await sb.from('share_links').insert({ vehicle_id: v.id });
    if (error) return toast(friendly(error));
    route();
  });
  $('#copy') && ($('#copy').onclick = async () => {
    const text = $('#lnk').textContent;
    try { if (navigator.share) await navigator.share({ title: `${vFull(v)} service history`, url: text }); else { await navigator.clipboard.writeText(text); toast('Link copied'); } }
    catch { try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch {} }
  });
  $('#revoke') && ($('#revoke').onclick = async () => {
    if (!confirm('Turn off this link? Anyone who has it will no longer be able to see the report.')) return;
    await sb.from('share_links').update({ revoked: true }).eq('vehicle_id', v.id);
    toast('Link turned off'); route();
  });
}
async function loadReportData(v) {
  const [{ data: services }, { data: purchases }, { data: schedule }] = await Promise.all([
    sb.from('services').select('*').eq('vehicle_id', v.id).order('date', { ascending: false }),
    sb.from('purchases').select('*').eq('vehicle_id', v.id).order('date', { ascending: false }),
    sb.from('schedule_items').select('*').eq('vehicle_id', v.id).order('sort'),
  ]);
  return { vehicle: v, services: services || [], purchases: purchases || [], schedule: schedule || [] };
}

// ---------- schedule item edit ----------
async function viewItem(vid, iid) {
  const v = await getVehicle(vid);
  const it = iid === 'new' ? { name: '', interval_miles: null, interval_months: 12 } : (await sb.from('schedule_items').select('*').eq('id', iid).single()).data;
  render(`<a class="back" href="#/v/${vid}">‹ Back</a><h1>${iid === 'new' ? 'Add schedule item' : esc(it.name)}</h1>
    <form class="card" id="f" novalidate>
      <label for="name">Name</label><input id="name" name="name" value="${esc(it.name)}" required>
      <label for="mi">Every how many miles? (leave blank if not mileage based)</label><input id="mi" name="mi" inputmode="numeric" value="${it.interval_miles ?? ''}">
      <label for="mo">Every how many months? (leave blank if not time based)</label><input id="mo" name="mo" inputmode="numeric" value="${it.interval_months ?? ''}">
      <label for="ld">Last done (date)</label><input id="ld" name="ld" type="date" max="${today()}" value="${esc(it.last_done_date)}">
      <label for="lm">Last done (mileage)</label><input id="lm" name="lm" inputmode="numeric" value="${it.last_done_mileage ?? ''}">
      <p class="hint">${esc(it.notes || '')}</p>
      <button class="btn">Save</button></form>
    ${iid !== 'new' ? '<button class="btn danger" id="del">Remove from schedule</button>' : ''}`);
  const f = $('#f');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const row = { name: f.name.value.trim(), interval_miles: num(f.mi.value) || null, interval_months: num(f.mo.value) || null, last_done_date: f.ld.value || null, last_done_mileage: num(f.lm.value) };
    if (!row.name || (!row.interval_miles && !row.interval_months)) return showError(f, 'Please give it a name and a miles or months interval.');
    await busy(f.querySelector('button'), async () => {
      const q = iid === 'new' ? sb.from('schedule_items').insert({ ...row, vehicle_id: vid, sort: 99 }) : sb.from('schedule_items').update(row).eq('id', iid);
      const { error } = await q; if (error) return showError(f, error);
      toast('Saved'); location.hash = `#/v/${vid}/schedule`;
    });
  };
  $('#del') && ($('#del').onclick = async () => {
    if (!confirm(`Remove "${it.name}" from ${vName(v)}'s schedule?`)) return;
    await sb.from('schedule_items').delete().eq('id', iid); location.hash = `#/v/${vid}/schedule`;
  });
}

// ---------- service log ----------
async function viewService(vid, sid, params) {
  const v = await getVehicle(vid);
  const { data: items } = await sb.from('schedule_items').select('*').eq('vehicle_id', vid).order('sort');
  const isNew = sid === 'new';
  const s = isNew ? { date: today(), mileage: v.current_mileage, schedule_item_ids: params.get('item') ? [params.get('item')] : [], receipt_paths: [] }
    : (await sb.from('services').select('*').eq('id', sid).single()).data;
  let keep = [...s.receipt_paths];
  const existing = await signed(keep);
  render(`<a class="back" href="#/v/${vid}/history">‹ Back</a><h1>${isNew ? 'Log a service' : 'Edit service'}</h1>
    <form class="card" id="f" novalidate>
      <label>What was done?</label>
      ${(items || []).map((i) => `<label class="check"><input type="checkbox" name="it" value="${i.id}" ${s.schedule_item_ids?.includes(i.id) ? 'checked' : ''}> ${esc(i.name)}</label>`).join('')}
      <label for="title">Other work or description</label><input id="title" name="title" value="${esc(isNew ? '' : s.title)}" placeholder="e.g. Replaced headlight bulb">
      <label for="date">Date</label><input id="date" name="date" type="date" max="${today()}" value="${esc(s.date)}" required>
      <label for="mileage">Mileage</label><input id="mileage" name="mileage" inputmode="numeric" value="${s.mileage ?? ''}">
      <label for="shop">Shop (or "Did it myself")</label><input id="shop" name="shop" value="${esc(s.shop)}">
      <label for="cost">Total cost</label><input id="cost" name="cost" inputmode="decimal" value="${s.cost ?? ''}" placeholder="0.00">
      <label for="notes">Notes</label><textarea id="notes" name="notes">${esc(s.notes)}</textarea>
      <div id="existing">${existing.length ? thumbsHtml(existing, true) : ''}</div>
      ${photoInput()}
      <p></p><button class="btn">${isNew ? 'Save service' : 'Save changes'}</button></form>
    ${isNew ? '' : '<button class="btn danger" id="del">Delete this service</button>'}`);
  const f = $('#f');
  const removed = [];
  $('#existing').onclick = (e) => { const p = e.target.dataset?.remove; if (!p) return; keep = keep.filter((x) => x !== p); removed.push(p); e.target.parentElement.remove(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const ids = [...f.querySelectorAll('input[name=it]:checked')].map((x) => x.value);
    const names = (items || []).filter((i) => ids.includes(i.id)).map((i) => i.name);
    const title = [...names, f.title.value.trim()].filter(Boolean).join(', ');
    if (!title) return showError(f, 'Tick what was done or describe it.');
    if (!f.date.value) return showError(f, 'Please add the date.');
    await busy(f.querySelector('button'), async () => {
      try {
        const added = await uploadPhotos(vid, [...f.photos.files]);
        const row = { title, schedule_item_ids: ids, date: f.date.value, mileage: num(f.mileage.value), shop: f.shop.value.trim() || null, cost: num(f.cost.value), notes: f.notes.value.trim() || null, receipt_paths: [...keep, ...added] };
        const { error } = isNew ? await sb.from('services').insert({ ...row, vehicle_id: vid }) : await sb.from('services').update(row).eq('id', sid);
        if (error) { if (added.length) await sb.storage.from('receipts').remove(added); throw error; }
        if (removed.length) await sb.storage.from('receipts').remove(removed);
        // Mark the ticked schedule items as done (if this is their most recent service)
        for (const i of (items || []).filter((x) => ids.includes(x.id))) {
          if (!i.last_done_date || i.last_done_date <= row.date) await sb.from('schedule_items').update({ last_done_date: row.date, last_done_mileage: row.mileage ?? i.last_done_mileage }).eq('id', i.id);
        }
        if (row.mileage && (v.current_mileage == null || row.mileage > v.current_mileage)) await sb.from('vehicles').update({ current_mileage: row.mileage, mileage_updated_at: new Date().toISOString() }).eq('id', vid);
        toast('Service saved'); location.hash = `#/v/${vid}/history`;
      } catch (err) { showError(f, err); }
    });
  };
  $('#del') && ($('#del').onclick = async () => {
    if (!confirm('Delete this service record and its photos? This cannot be undone.')) return;
    if (s.receipt_paths.length) await sb.storage.from('receipts').remove(s.receipt_paths);
    await sb.from('services').delete().eq('id', sid); toast('Deleted'); location.hash = `#/v/${vid}/history`;
  });
}

// ---------- purchases ----------
const CATS = ['tires', 'battery', 'brakes', 'wipers', 'parts', 'accessories', 'other'];
async function viewPurchase(vid, pid) {
  const v = await getVehicle(vid);
  const isNew = pid === 'new';
  const p = isNew ? { category: 'tires', date: today(), mileage: v.current_mileage, receipt_paths: [] } : (await sb.from('purchases').select('*').eq('id', pid).single()).data;
  let keep = [...p.receipt_paths];
  const existing = await signed(keep);
  render(`<a class="back" href="#/v/${vid}/purchases">‹ Back</a><h1>${isNew ? 'Add a purchase' : 'Edit purchase'}</h1>
    <form class="card" id="f" novalidate>
      <label for="category">Type</label><select id="category" name="category">${CATS.map((c) => `<option value="${c}" ${p.category === c ? 'selected' : ''}>${cap(c)}</option>`).join('')}</select>
      <label for="description">What did you buy?</label><input id="description" name="description" value="${esc(p.description)}" placeholder="e.g. 4 all-season tires" required>
      <label for="brand">Brand and model</label><input id="brand" name="brand" value="${esc(p.brand)}" placeholder="e.g. Michelin Defender2">
      <label for="date">Date</label><input id="date" name="date" type="date" max="${today()}" value="${esc(p.date)}">
      <label for="mileage">Mileage</label><input id="mileage" name="mileage" inputmode="numeric" value="${p.mileage ?? ''}">
      <label for="cost">Cost</label><input id="cost" name="cost" inputmode="decimal" value="${p.cost ?? ''}" placeholder="0.00">
      <label for="vendor">Where from</label><input id="vendor" name="vendor" value="${esc(p.vendor)}">
      <h2>Warranty</h2>
      <label for="wl">Warranty length</label>
      <select id="wl" name="wl"><option value="">No warranty / pick a date below</option>${[[12, '1 year'], [24, '2 years'], [36, '3 years'], [48, '4 years'], [60, '5 years'], [72, '6 years']].map(([m, l]) => `<option value="${m}">${l}</option>`).join('')}</select>
      <label for="we">Warranty ends</label><input id="we" name="we" type="date" value="${esc(p.warranty_expires)}">
      <label for="wm">Warranty miles (optional)</label><input id="wm" name="wm" inputmode="numeric" value="${p.warranty_miles ?? ''}" placeholder="e.g. 60000">
      <label for="wn">Warranty details</label><textarea id="wn" name="wn" placeholder="e.g. Road hazard included, keep receipt">${esc(p.warranty_notes)}</textarea>
      <div id="existing">${existing.length ? thumbsHtml(existing, true) : ''}</div>
      ${photoInput()}
      <p></p><button class="btn">${isNew ? 'Save purchase' : 'Save changes'}</button></form>
    ${isNew ? '' : '<button class="btn danger" id="del">Delete this purchase</button>'}`);
  const f = $('#f');
  const removed = [];
  const setEnd = () => { const m = num(f.wl.value); if (!m || !f.date.value) return; const d = new Date(f.date.value + 'T12:00:00'); d.setMonth(d.getMonth() + m); f.we.value = d.toISOString().slice(0, 10); };
  f.wl.onchange = setEnd; f.date.addEventListener('change', () => f.wl.value && setEnd());
  $('#existing').onclick = (e) => { const x = e.target.dataset?.remove; if (!x) return; keep = keep.filter((y) => y !== x); removed.push(x); e.target.parentElement.remove(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (!f.description.value.trim() || !f.date.value) return showError(f, 'Please say what you bought and the date.');
    await busy(f.querySelector('button'), async () => {
      try {
        const added = await uploadPhotos(vid, [...f.photos.files]);
        const row = { category: f.category.value, description: f.description.value.trim(), brand: f.brand.value.trim() || null, date: f.date.value, mileage: num(f.mileage.value), cost: num(f.cost.value), vendor: f.vendor.value.trim() || null, warranty_expires: f.we.value || null, warranty_miles: num(f.wm.value), warranty_notes: f.wn.value.trim() || null, receipt_paths: [...keep, ...added] };
        const { error } = isNew ? await sb.from('purchases').insert({ ...row, vehicle_id: vid }) : await sb.from('purchases').update(row).eq('id', pid);
        if (error) { if (added.length) await sb.storage.from('receipts').remove(added); throw error; }
        if (removed.length) await sb.storage.from('receipts').remove(removed);
        toast('Purchase saved'); location.hash = `#/v/${vid}/purchases`;
      } catch (err) { showError(f, err); }
    });
  };
  $('#del') && ($('#del').onclick = async () => {
    if (!confirm('Delete this purchase and its photos? This cannot be undone.')) return;
    if (p.receipt_paths.length) await sb.storage.from('receipts').remove(p.receipt_paths);
    await sb.from('purchases').delete().eq('id', pid); toast('Deleted'); location.hash = `#/v/${vid}/purchases`;
  });
}

// ---------- account and plans ----------
async function viewAccount(params) {
  await loadProfile();
  const plan = planOf();
  const subscribed = plan !== 'free';
  const feat = {
    free: ['1 vehicle', 'Automatic maintenance schedule', 'Email reminders', 'Service log', '10 receipt photos', '3 purchase records', 'PDF report'],
    plus: ['Up to 5 vehicles (great for families)', 'Unlimited receipt photos and purchases', 'Warranty expiry reminders', 'Shareable buyer link', 'PDF report without our branding'],
    business: ['Up to 25 vehicles', 'Everything in Plus', 'Built for small fleets and work trucks'],
  };
  const planCard = (k) => `<div class="card plan-card ${plan === k ? 'current' : ''}"><div class="row"><h2 class="grow" style="margin:0">${PLANS[k].name}</h2>${plan === k ? '<span class="pill ok">Your plan</span>' : ''}</div>
    <p style="margin:4px 0">${k === 'free' ? '<b>$0</b> forever' : `<b>${PLANS[k].month}</b>/month or <b>${PLANS[k].year}</b>/year`}</p>
    <ul>${feat[k].map((x) => `<li>${x}</li>`).join('')}</ul>
    ${k !== 'free' && !subscribed ? `<div class="btnrow"><button class="btn" data-plan="${k}" data-int="year">Yearly</button><button class="btn secondary" data-plan="${k}" data-int="month">Monthly</button></div>` : ''}</div>`;
  render(`<h1>Account</h1>
    ${params.get('upgraded') ? (subscribed ? '<p class="banner good">Thanks! Your upgrade is active.</p>' : '<p class="banner">Payment received. Your plan will update in a few seconds… <a href="#/account">Refresh</a></p>') : ''}
    <div class="card"><p style="margin:0">Signed in as <b>${esc(session.user.email)}</b></p>
      ${subscribed ? `<p class="muted small">${PLANS[plan].name} · ${profile.plan_interval === 'year' ? 'yearly' : 'monthly'}${profile.current_period_end ? ' · renews ' + fmtDate(profile.current_period_end.slice(0, 10)) : ''}</p>` : ''}</div>
    ${subscribed ? '<button class="btn secondary" id="portal">Manage billing, switch or cancel</button>' : ''}
    <h2>Plans</h2>${['free', 'plus', 'business'].map(planCard).join('')}
    <p class="hint">Payments are handled securely by Stripe. We never see or store your card number.</p>
    <h2>Reminders</h2>
    <div class="card"><label class="check"><input type="checkbox" id="rem" ${profile?.reminder_email ? 'checked' : ''}> Email me when service is due</label>
      <p class="hint">We check every morning and email you when something is due within 30 days or 500 miles.</p>
      <button class="btn secondary" id="test">Send me a reminder now</button></div>
    <h2>Install on your phone</h2>
    <div class="card small"><p><b>iPhone:</b> open this site in Safari, tap the Share button, then "Add to Home Screen".</p><p><b>Android:</b> in Chrome, tap the ⋮ menu, then "Install app".</p></div>
    <button class="btn secondary" id="out">Log out</button><p></p>
    <button class="btn danger" id="delacct">Delete my account</button>
    <p class="footer-links"><a href="privacy.html">Privacy</a> · <a href="terms.html">Terms</a></p>`);
  if (params.get('upgraded') && !subscribed) setTimeout(() => location.hash === '#/account?upgraded=1' && route(), 4000);
  app.querySelectorAll('[data-plan]').forEach((b) => (b.onclick = () => busy(b, async () => {
    try { const { url } = await callFn('create-checkout', { plan: b.dataset.plan, interval: b.dataset.int }); location.href = url; } catch (e) { toast(friendly(e), 5000); }
  })));
  $('#portal') && ($('#portal').onclick = (e) => busy(e.target, async () => {
    try { const { url } = await callFn('customer-portal', {}); location.href = url; } catch (err) { toast(friendly(err), 5000); }
  }));
  $('#rem').onchange = async (e) => { const { error } = await sb.from('profiles').update({ reminder_email: e.target.checked }).eq('id', session.user.id); toast(error ? friendly(error) : 'Saved'); };
  $('#test').onclick = (e) => busy(e.target, async () => {
    try { await callFn('send-reminders', { test: true }); toast(`Reminder sent to ${session.user.email}`, 4000); } catch (err) { toast(friendly(err), 6000); }
  });
  $('#out').onclick = async () => { await sb.auth.signOut(); location.hash = '#/login'; };
  $('#delacct').onclick = (e) => {
    const typed = prompt('This permanently deletes your account, every vehicle, record and photo, and cancels any subscription. Type DELETE to confirm.');
    if (typed !== 'DELETE') return;
    busy(e.target, async () => {
      try { await callFn('delete-account', {}); await sb.auth.signOut(); toast('Your account was deleted'); location.hash = '#/signup'; } catch (err) { toast(friendly(err), 6000); }
    });
  };
}

// ---------- public share page ----------
async function viewShare(token) {
  render('<p class="center muted pad">Loading report…</p>');
  const r = await fetch(`${SUPABASE_URL}/functions/v1/share-report?token=${token}`, { headers: { apikey: SUPABASE_ANON_KEY } });
  const d = await r.json();
  if (!r.ok) return render(`<div class="card"><h1>Report unavailable</h1><p>${esc(d.error || 'Not found')}</p></div>`);
  const v = d.vehicle;
  const total = [...d.services, ...d.purchases].reduce((a, x) => a + Number(x.cost || 0), 0);
  const list = (arr, fn) => arr.map(fn).join('') || '<p class="muted">None recorded.</p>';
  render(`<p class="banner good">Shared service history · created with ${APP_NAME}</p>
    <h1>${esc(vFull(v))}</h1>
    <div class="card small">${v.vin ? `<div>VIN: ${esc(v.vin)}</div>` : ''}${v.current_mileage ? `<div>Mileage: ${miles(v.current_mileage)} (updated ${fmtDate(v.mileage_updated_at?.slice(0, 10))})</div>` : ''}
      ${v.purchase_date ? `<div>Current owner since ${fmtDate(v.purchase_date)}${v.purchase_mileage ? ' at ' + miles(v.purchase_mileage) : ''}</div>` : ''}</div>
    <div class="card"><div class="stat"><div><b>${d.services.length}</b>services</div><div><b>${d.purchases.length}</b>purchases</div><div><b>${money(total).replace('.00', '')}</b>invested</div></div></div>
    <h2>Service history</h2><div class="card">${list(d.services, (s) => `<div class="item" style="display:block"><div class="row"><div class="grow"><b>${esc(s.title)}</b><span class="small muted">${fmtDate(s.date)}${s.mileage ? ' · ' + miles(s.mileage) : ''}${s.shop ? ' · ' + esc(s.shop) : ''}</span></div><b>${money(s.cost)}</b></div>${s.notes ? `<p class="small">${esc(s.notes)}</p>` : ''}${s.receipts.length ? thumbsHtml(s.receipts.map((u) => ({ url: u, path: u.split('?')[0] }))) : ''}</div>`)}</div>
    <h2>Parts and purchases</h2><div class="card">${list(d.purchases, (p) => `<div class="item" style="display:block"><div class="row"><div class="grow"><b>${esc(p.description)}</b><span class="small muted">${esc(cap(p.category))}${p.brand ? ' · ' + esc(p.brand) : ''} · ${fmtDate(p.date)}</span></div><b>${money(p.cost)}</b></div><div style="margin-top:6px">${warrantyStatus(p)}</div>${p.receipts.length ? thumbsHtml(p.receipts.map((u) => ({ url: u, path: u.split('?')[0] }))) : ''}</div>`)}</div>
    <button class="btn secondary" id="pdf">Download as PDF</button>
    <p class="hint center">Records are entered by the owner and include their receipt photos. ${APP_NAME} does not independently verify them.</p>
    <p class="center"><a class="back" href="#/signup">Track your own car free</a></p>`);
  $('#pdf').onclick = (e) => busy(e.target, () => makePdf({ vehicle: v, services: d.services, purchases: d.purchases, schedule: d.schedule }, false));
}

// ---------- start ----------
sb.auth.onAuthStateChange((event, s) => {
  const hadSession = !!session;
  session = s;
  // Deferred so we never call the database from inside the auth callback.
  setTimeout(async () => {
    if (event === 'PASSWORD_RECOVERY') { recovering = true; location.hash = '#/reset'; route(); return; }
    // Only redraw when someone actually signs in, so returning from the camera never wipes a half-filled form.
    if (event === 'SIGNED_IN' && !hadSession) {
      await loadProfile();
      if (['', '#/', '#/login', '#/signup'].includes(location.hash) || location.hash.startsWith('#access_token')) { location.hash = '#/'; route(); } else route();
    }
    if (event === 'SIGNED_OUT') { profile = null; route(); }
  }, 0);
});
(async () => {
  const { data } = await sb.auth.getSession();
  session = data.session;
  if (session) await loadProfile();
  if ((location.hash || '').startsWith('#access_token')) return; // wait for the auth event
  route();
})();
window.addEventListener('hashchange', route);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

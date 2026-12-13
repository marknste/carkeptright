// CarKeptRight: routing, sign in, welcome, add and edit car, account, and the public buyer page.
// Screens live in car.js, records.js, family.js, scan.js and importer.js.
import { SUPABASE_URL, SUPABASE_ANON_KEY, APP_NAME, PLANS } from './config.js';
import {
  sb, S, app, APP_URL, esc, $, q, today, miles, money, fmtDate, num, int, vName, vFull, cap, render, toast, friendly, showError, busy,
  callFn, page, titleRow, loadCars, loadProfile, currentCar, setCurrent, getCar, myPlan, planName, isOwner, canManage, thumbsHtml,
} from './core.js';
import { buildSchedule } from './schedule.js';
import { makePdf } from './pdf.js';
import { viewCar, viewItem, viewLog, viewService, viewFuel, viewOdometer, viewTires, viewWarranty } from './car.js';
import { viewHistory, viewCosts, viewReport, viewPurchase, warrantyStatus } from './records.js';
import { viewFamily } from './family.js';
import { viewScan } from './scan.js';
import { viewImport } from './importer.js';

// ---------- router ----------
const routes = [
  [/^#\/share\/([a-f0-9]+)$/, viewShare, false],
  [/^#\/login$/, viewLogin, false],
  [/^#\/signup$/, viewSignup, false],
  [/^#\/forgot$/, viewForgot, false],
  [/^#\/reset$/, viewReset, true],
  [/^#\/?$/, viewHome, true],
  [/^#\/add$/, viewAddVehicle, true],
  [/^#\/import$/, viewImport, true],
  [/^#\/account$/, viewAccount, true],
  [/^#\/family$/, viewFamily, true],
  [/^#\/v\/([\w-]+)$/, viewCar, true],
  [/^#\/v\/([\w-]+)\/edit$/, viewEditVehicle, true],
  [/^#\/v\/([\w-]+)\/item\/(new|[\w-]+)$/, viewItem, true],
  [/^#\/v\/([\w-]+)\/log$/, viewLog, true],
  [/^#\/v\/([\w-]+)\/service\/(new|[\w-]+)$/, viewService, true],
  [/^#\/v\/([\w-]+)\/fuel\/(new|[\w-]+)$/, viewFuel, true],
  [/^#\/v\/([\w-]+)\/purchase\/(new|[\w-]+)$/, viewPurchase, true],
  [/^#\/v\/([\w-]+)\/odometer$/, viewOdometer, true],
  [/^#\/v\/([\w-]+)\/tires$/, viewTires, true],
  [/^#\/v\/([\w-]+)\/warranty$/, viewWarranty, true],
  [/^#\/v\/([\w-]+)\/history$/, viewHistory, true],
  [/^#\/v\/([\w-]+)\/costs$/, viewCosts, true],
  [/^#\/v\/([\w-]+)\/report$/, viewReport, true],
  [/^#\/v\/([\w-]+)\/scan\/(receipt|sticker|manual)$/, viewScan, true],
];
let loaded = false;
async function route() {
  const raw = location.hash || '#/';
  if (raw.startsWith('#access_token') || raw.startsWith('#error')) return; // Supabase handles these
  if (S.recovering && raw !== '#/reset') { location.hash = '#/reset'; return; }
  const [hash, query] = raw.split('?');
  const params = new URLSearchParams(query || '');
  for (const [re, fn, needsAuth] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    if (needsAuth && !S.session) { location.hash = '#/login'; return; }
    if (!needsAuth && S.session && ['#/login', '#/signup'].includes(hash)) { location.hash = '#/'; return; }
    try {
      if (S.session && !loaded) { await loadCars(); loaded = true; }
      await fn(...m.slice(1), params);
    } catch (e) {
      page(`<h1>Something went wrong</h1><p class="err">${esc(friendly(e))}</p><a class="btn" href="#/">Back to my car</a>`);
    }
    return;
  }
  location.hash = '#/';
}

// Opens on your own car (the last one you looked at), or the welcome screen if there are none.
async function viewHome() {
  await loadCars();
  const car = currentCar();
  if (car) { location.replace(`#/v/${car.id}`); return; }
  render(`<div class="screen"><div class="big">Keep every car right.</div>
    <p class="soft">Add a car and we'll tell you what's due and when.</p>
    <a class="btn primary" href="#/add?vin=1">Add a car by VIN</a>
    <a class="btn" href="#/import">Import my spreadsheet</a>
    <a class="btn" href="#/add">Enter year, make and model</a>
    <p class="hint center" style="margin-top:12px">Has someone shared a car with you? Ask them to add ${esc(S.session.user.email)} in their Family screen.</p>
    <p class="center"><a class="linkbtn" href="#/account">Account</a></p></div>`);
  document.body.classList.remove('has-tabs');
}

// ---------- auth screens ----------
function authShell(title, sub, body, foot = '') {
  render(`<div class="screen"><div class="big" style="margin-top:32px">${title}</div>${sub ? `<p class="soft">${sub}</p>` : ''}
    <form id="f" novalidate>${body}</form>${foot}
    <p class="footer-links"><a href="privacy.html">Privacy</a> · <a href="terms.html">Terms</a></p></div>`);
  document.body.classList.remove('has-tabs');
  return $('#f');
}
function viewLogin() {
  const f = authShell('Welcome back', 'Sign in to see what your cars need.', `
    <label>Email<input name="email" type="email" autocomplete="email" required></label>
    <label>Password<input name="pw" type="password" autocomplete="current-password" required></label>
    <button class="btn primary">Log in</button>`,
    `<a class="btn" href="#/signup">Create a free account</a><p class="center"><a href="#/forgot" class="linkbtn">Forgot your password?</a></p>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    await busy(f.querySelector('button'), async () => {
      const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.pw.value });
      if (error) showError(f, error);
    });
  };
}
function viewSignup() {
  const f = authShell('Keep every car right.', 'Track what is due, fill ups and costs. Free for one car.', `
    <label>Email<input name="email" type="email" autocomplete="email" required></label>
    <label>Password<input name="pw" type="password" autocomplete="new-password" minlength="8" required></label>
    <p class="hint">At least 8 characters. Family members: use the email your family added.</p>
    <label class="check"><input type="checkbox" name="agree" required> <span>I agree to the <a href="terms.html" target="_blank">Terms</a> and <a href="privacy.html" target="_blank">Privacy Policy</a></span></label>
    <button class="btn primary">Create account</button>`,
    `<p class="center">Already have an account? <a href="#/login" class="linkbtn">Log in</a></p>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (f.pw.value.length < 8) return showError(f, 'Please use at least 8 characters for your password.');
    if (!f.agree.checked) return showError(f, 'Please agree to the Terms and Privacy Policy.');
    await busy(f.querySelector('button'), async () => {
      const { data, error } = await sb.auth.signUp({ email: f.email.value.trim(), password: f.pw.value, options: { emailRedirectTo: APP_URL } });
      if (error) return showError(f, error);
      if (!data.session) render(`<div class="screen"><div class="big">Check your email</div><p>We sent a confirmation link to <b>${esc(f.email.value)}</b>. Tap it to finish signing up.</p><a class="btn" href="#/login">Back to log in</a></div>`);
    });
  };
}
function viewForgot() {
  const f = authShell('Reset your password', '', `
    <label>Email<input name="email" type="email" autocomplete="email" required></label>
    <button class="btn primary">Email me a reset link</button>`, `<p class="center"><a href="#/login" class="linkbtn">Back to log in</a></p>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    await busy(f.querySelector('button'), async () => {
      const { error } = await sb.auth.resetPasswordForEmail(f.email.value.trim(), { redirectTo: APP_URL });
      if (error) return showError(f, error);
      render(`<div class="screen"><div class="big">Check your email</div><p>If an account exists for that address, a reset link is on its way.</p><a class="btn" href="#/login">Back to log in</a></div>`);
    });
  };
}
function viewReset() {
  const f = authShell('Choose a new password', '', `
    <label>New password<input name="pw" type="password" autocomplete="new-password" minlength="8" required></label>
    <button class="btn primary">Save new password</button>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (f.pw.value.length < 8) return showError(f, 'Please use at least 8 characters.');
    await busy(f.querySelector('button'), async () => {
      const { error } = await sb.auth.updateUser({ password: f.pw.value });
      if (error) return showError(f, error);
      S.recovering = false; toast('Password updated'); location.hash = '#/';
    });
  };
}

// ---------- add / edit car ----------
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
    <div class="grid2"><label>Year<select name="year" required><option value="">Year</option>${Array.from({ length: yr - 1979 }, (_, i) => yr - i).map((y) => `<option ${v.year == y ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
      <label>Make<input name="make" list="makes" value="${esc(v.make)}" placeholder="Toyota" required autocomplete="off"></label></div>
    <datalist id="makes">${MAKES.map((m) => `<option value="${m}">`).join('')}</datalist>
    <div class="grid2"><label>Model<input name="model" list="models" value="${esc(v.model)}" placeholder="Camry" required autocomplete="off"></label>
      <label>Trim (optional)<input name="trim" value="${esc(v.trim)}"></label></div>
    <datalist id="models"></datalist>
    <div class="grid2"><label>Engine<select name="fuel_type">${[['gas', 'Gas'], ['hybrid', 'Hybrid'], ['diesel', 'Diesel'], ['electric', 'Electric']].map(([k, l]) => `<option value="${k}" ${v.fuel_type === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Nickname<input name="nickname" value="${esc(v.nickname)}" placeholder="Mom's car"></label></div>
    <label>Current miles<input name="current_mileage" inputmode="numeric" value="${v.current_mileage ?? ''}" required></label>
    <details class="more"><summary>When you got it (optional)</summary><div>
      <div class="grid2"><label>Date<input name="purchase_date" type="date" max="${today()}" value="${esc(v.purchase_date)}"></label>
      <label>Miles then<input name="purchase_mileage" inputmode="numeric" value="${v.purchase_mileage ?? ''}"></label></div></div></details>`;
}
function wireModels(f) {
  const load = async () => {
    const make = f.make.value.trim(), year = f.year.value;
    if (!make || !year) return;
    try {
      const r = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMakeYear/make/${encodeURIComponent(make)}/modelyear/${year}?format=json`);
      const d = await r.json();
      $('#models', f).innerHTML = [...new Set((d.Results || []).map((x) => x.Model_Name))].sort().map((n) => `<option value="${esc(n)}">`).join('');
    } catch {}
  };
  f.make.addEventListener('change', load); f.year.addEventListener('change', load);
}
function readVehicle(f) {
  return {
    year: num(f.year.value), make: f.make.value.trim(), model: f.model.value.trim(), trim: f.trim.value.trim() || null,
    fuel_type: f.fuel_type.value, nickname: f.nickname.value.trim() || null, purchase_date: f.purchase_date.value || null,
    purchase_mileage: int(f.purchase_mileage.value), current_mileage: int(f.current_mileage.value),
  };
}
async function viewAddVehicle(params) {
  const back = S.cars.length ? `#/v/${currentCar().id}` : '#/';
  page(`${titleRow('Add a car', back)}
    <form id="vinf" novalidate><label>VIN (fastest)<input name="vin" maxlength="17" autocapitalize="characters" placeholder="17 letters and numbers" autocomplete="off"></label>
      <p class="hint">On your registration, insurance card, or the driver's side of the dashboard.</p>
      <button class="btn">Look up VIN</button></form>
    <form id="f" novalidate>${vehicleFields({ fuel_type: 'gas' })}<input type="hidden" name="vin"><button class="btn primary">Save car</button></form>`);
  const vf = $('#vinf'), f = $('#f');
  if (params.get('vin')) vf.vin.focus();
  wireModels(f);
  vf.onsubmit = async (e) => {
    e.preventDefault();
    const vin = vf.vin.value.trim().toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return showError(vf, 'A VIN has 17 letters and numbers (never I, O or Q).');
    await busy(vf.querySelector('button'), async () => {
      try {
        const r = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`);
        const d = (await r.json()).Results[0];
        if (!d.Make) throw new Error('not found');
        f.year.value = d.ModelYear; f.make.value = d.Make.charAt(0) + d.Make.slice(1).toLowerCase();
        f.model.value = d.Model; f.trim.value = d.Trim || ''; f.fuel_type.value = fuelFrom(d); f.vin.value = vin;
        vf.querySelector('.err')?.remove();
        toast(`Found: ${d.ModelYear} ${d.Make} ${d.Model}`); f.current_mileage.focus();
      } catch { showError(vf, "We couldn't decode that VIN. Please fill in the details below."); }
    });
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = { ...readVehicle(f), vin: f.vin.value || null };
    if (!v.year || !v.make || !v.model || v.current_mileage == null) return showError(f, 'Please fill in year, make, model and current miles.');
    await busy(f.querySelector('button'), async () => {
      try {
        const car = await addVehicle(v);
        toast('Car added with its maintenance list'); location.hash = `#/v/${car.id}`;
      } catch (err) { showError(f, err); }
    });
  };
}
export async function addVehicle(v) {
  const data = await q(sb.from('vehicles').insert(v).select().single());
  await q(sb.from('schedule_items').insert(buildSchedule(v).map((i) => ({ ...i, vehicle_id: data.id }))));
  await loadCars(); setCurrent(data.id);
  return data;
}
async function viewEditVehicle(id) {
  const v = await getCar(id);
  if (!canManage(v)) { location.hash = `#/v/${id}`; return; }
  page(`${titleRow('Car details', `#/v/${id}`)}
    <form id="f" novalidate>${vehicleFields(v)}
    <label>VIN<input name="vin" maxlength="17" value="${esc(v.vin)}" autocapitalize="characters"></label>
    <button class="btn primary">Save changes</button></form>
    ${isOwner(v) ? '<button class="btn danger" id="del">Delete this car</button><p class="hint center">Deleting removes its history, receipts and share links for everyone.</p>' : ''}`);
  const f = $('#f'); wireModels(f);
  f.onsubmit = async (e) => {
    e.preventDefault();
    await busy(f.querySelector('button'), async () => {
      try {
        const row = { ...readVehicle(f), vin: f.vin.value.trim().toUpperCase() || null };
        if (row.current_mileage !== v.current_mileage) row.mileage_updated_at = new Date().toISOString();
        await q(sb.from('vehicles').update(row).eq('id', id));
        await loadCars(); toast('Saved'); location.hash = `#/v/${id}`;
      } catch (err) { showError(f, err); }
    });
  };
  $('#del') && ($('#del').onclick = async () => {
    if (!confirm(`Delete ${vName(v)} and all of its records for everyone? This cannot be undone.`)) return;
    try {
      const [s, p] = await Promise.all([q(sb.from('services').select('receipt_paths').eq('vehicle_id', id)), q(sb.from('purchases').select('receipt_paths').eq('vehicle_id', id))]);
      const paths = [...s, ...p].flatMap((r) => r.receipt_paths);
      if (paths.length) await sb.storage.from('receipts').remove(paths);
      await q(sb.from('vehicles').delete().eq('id', id));
      localStorage.removeItem('ckr-car'); await loadCars();
      toast('Car deleted'); location.hash = '#/';
    } catch (err) { toast(friendly(err)); }
  });
}

// ---------- account and plan ----------
async function viewAccount(params) {
  await loadProfile();
  const plan = myPlan();
  const subscribed = plan !== 'free';
  const paid = subscribed && S.profile?.stripe_subscription_id;
  const owned = S.cars.filter(isOwner).length, shared = S.cars.length - owned;
  const feat = {
    free: ['1 car', 'What is due and when', 'Email reminders', 'Fill ups, MPG and costs', '10 receipt photos, 3 purchase records', 'PDF report'],
    plus: ['Up to 5 cars', 'Family sharing (they do not pay)', 'AI scans: receipts, door sticker, owner\'s manual', 'Unlimited receipt photos and purchases', 'Shareable buyer link'],
    business: ['Up to 25 cars', 'Everything in Premium'],
  };
  const shown = plan === 'business' ? ['free', 'plus', 'business'] : ['free', 'plus'];
  const planCard = (k) => `<div class="card stack" style="gap:6px;${plan === k ? 'border-color:var(--primary)' : ''}"><div class="between"><h2 style="margin:0">${PLANS[k].name}</h2>${plan === k ? '<span class="tag">YOUR PLAN</span>' : ''}</div>
    <p class="small">${k === 'free' ? '<b>$0</b> forever' : `<b>${PLANS[k].month}</b> a month or <b>${PLANS[k].year}</b> a year`}</p>
    <ul class="small soft" style="margin:0;padding-left:18px">${feat[k].map((x) => `<li>${x}</li>`).join('')}</ul>
    ${k !== 'free' && !subscribed ? `<div class="grid2"><button class="btn primary" data-plan="${k}" data-int="year">Yearly</button><button class="btn" data-plan="${k}" data-int="month">Monthly</button></div>` : ''}</div>`;
  page(`${titleRow('Account', S.cars.length ? `#/v/${currentCar().id}` : '#/')}
    ${params.get('upgraded') ? (subscribed ? '<p class="banner info">Thanks! Premium is active.</p>' : '<p class="banner warn">Payment received. Your plan will update in a few seconds… <a href="#/account">Refresh</a></p>') : ''}
    <div class="card small">Signed in as <b>${esc(S.session.user.email)}</b><br><span class="muted">${planName(plan)} plan · ${owned} car${owned === 1 ? '' : 's'} of your own${shared ? ` · ${shared} shared with you (they use the owner's plan)` : ''}</span>
      ${paid && S.profile.current_period_end ? `<br><span class="muted">${S.profile.plan_interval === 'year' ? 'Yearly' : 'Monthly'}, renews ${fmtDate(S.profile.current_period_end.slice(0, 10))}</span>` : ''}</div>
    ${paid ? '<button class="btn" id="portal">Manage billing, switch or cancel</button>' : ''}
    ${shown.map(planCard).join('')}
    <p class="hint">Payments are handled by Stripe. We never see your card number.</p>
    <h2>Reminders</h2>
    <div class="card stack"><label class="check"><input type="checkbox" id="rem" ${S.profile?.reminder_email ? 'checked' : ''}> <span>Email me when service is due</span></label>
      <p class="hint">We check every morning and email you when something is due within 30 days or 500 miles, on your cars and cars shared with you where you can log.</p>
      <button class="btn" id="test">Send me a reminder now</button></div>
    ${owned ? '<a class="btn" href="#/import">Import my spreadsheet</a>' : ''}
    <h2>Install on your phone</h2>
    <div class="card small soft"><p><b>iPhone:</b> open this site in Safari, tap Share, then "Add to Home Screen".</p><p style="margin-top:6px"><b>Android:</b> in Chrome, tap the menu, then "Install app".</p></div>
    <button class="btn" id="out">Log out</button>
    <button class="btn danger" id="delacct">Delete my account</button>
    <p class="footer-links"><a href="privacy.html">Privacy</a> · <a href="terms.html">Terms</a></p>`);
  if (params.get('upgraded') && !subscribed) setTimeout(() => location.hash === '#/account?upgraded=1' && route(), 4000);
  app.querySelectorAll('[data-plan]').forEach((b) => (b.onclick = () => busy(b, async () => {
    try { const { url } = await callFn('create-checkout', { plan: b.dataset.plan, interval: b.dataset.int }); location.href = url; } catch (e) { toast(friendly(e), { ms: 5000 }); }
  })));
  $('#portal') && ($('#portal').onclick = (e) => busy(e.target, async () => {
    try { const { url } = await callFn('customer-portal', {}); location.href = url; } catch (err) { toast(friendly(err), { ms: 5000 }); }
  }));
  $('#rem').onchange = async (e) => { const { error } = await sb.from('profiles').update({ reminder_email: e.target.checked }).eq('id', S.session.user.id); toast(error ? friendly(error) : 'Saved'); };
  $('#test').onclick = (e) => busy(e.target, async () => {
    try { await callFn('send-reminders', { test: true }); toast(`Reminder sent to ${S.session.user.email}`, { ms: 4000 }); } catch (err) { toast(friendly(err), { ms: 6000 }); }
  });
  $('#out').onclick = async () => { await sb.auth.signOut(); location.hash = '#/login'; };
  $('#delacct').onclick = (e) => {
    const typed = prompt('This permanently deletes your account, every car you own with its records and photos, and cancels any subscription. Cars shared with you are not affected. Type DELETE to confirm.');
    if (typed !== 'DELETE') return;
    busy(e.target, async () => {
      try { await callFn('delete-account', {}); await sb.auth.signOut(); localStorage.removeItem('ckr-car'); toast('Your account was deleted'); location.hash = '#/signup'; } catch (err) { toast(friendly(err), { ms: 6000 }); }
    });
  };
}

// ---------- public buyer page ----------
async function viewShare(token) {
  render('<p class="center muted pad">Loading report…</p>');
  document.body.classList.remove('has-tabs');
  const r = await fetch(`${SUPABASE_URL}/functions/v1/share-report?token=${token}`, { headers: { apikey: SUPABASE_ANON_KEY } });
  const d = await r.json();
  if (!r.ok) return render(`<div class="screen"><h1>Report unavailable</h1><p>${esc(d.error || 'Not found')}</p></div>`);
  const v = d.vehicle;
  const total = [...d.services, ...d.purchases].reduce((a, x) => a + Number(x.cost || 0), 0);
  const list = (arr, fn) => arr.map(fn).join('') || '<p class="muted">None recorded.</p>';
  const ph = (urls) => (urls.length ? thumbsHtml(urls.map((u) => ({ url: u, path: u.split('?')[0] }))) : '');
  render(`<div class="screen"><p class="tag" style="align-self:flex-start">SHARED SERVICE HISTORY · ${APP_NAME.toUpperCase()}</p>
    <h1>${esc(vFull(v))}</h1>
    <div class="card small soft">${v.vin ? `<div>VIN: ${esc(v.vin)}</div>` : ''}${v.current_mileage ? `<div>Mileage: ${miles(v.current_mileage)} (updated ${fmtDate(v.mileage_updated_at?.slice(0, 10))})</div>` : ''}
      ${v.purchase_date ? `<div>Current owner since ${fmtDate(v.purchase_date)}${v.purchase_mileage ? ' at ' + miles(v.purchase_mileage) : ''}</div>` : ''}</div>
    <div class="stat2"><div class="stat"><b>${d.services.length}</b><span>services</span></div><div class="stat"><b>${money(total).replace(/\.00$/, '')}</b><span>invested</span></div></div>
    <h2>Service history</h2>${list(d.services, (s) => `<div class="card stack" style="gap:6px"><div class="between"><div><b>${esc(s.title)}</b><div class="small muted">${fmtDate(s.date)}${s.mileage ? ' · ' + miles(s.mileage) : ''}${s.shop ? ' · ' + esc(s.shop) : ''}</div></div><b>${money(s.cost)}</b></div>${s.notes ? `<p class="small">${esc(s.notes)}</p>` : ''}${ph(s.receipts)}</div>`)}
    <h2>Parts and purchases</h2>${list(d.purchases, (p) => `<div class="card stack" style="gap:6px"><div class="between"><div><b>${esc(p.description)}</b><div class="small muted">${esc(cap(p.category))}${p.brand ? ' · ' + esc(p.brand) : ''} · ${fmtDate(p.date)}</div></div><b>${money(p.cost)}</b></div><div class="small">${warrantyStatus(p)}</div>${ph(p.receipts)}</div>`)}
    <button class="btn" id="pdf">Download as PDF</button>
    <p class="hint center">Records are entered by the owner and include their receipt photos. ${APP_NAME} does not independently verify them.</p>
    <p class="center"><a class="linkbtn" href="#/signup">Track your own car free</a></p></div>`);
  $('#pdf').onclick = (e) => busy(e.target, () => makePdf({ vehicle: v, services: d.services, purchases: d.purchases, schedule: d.schedule }, false));
}

// ---------- start ----------
sb.auth.onAuthStateChange((event, s) => {
  const hadSession = !!S.session;
  S.session = s;
  // Deferred so we never call the database from inside the auth callback.
  setTimeout(async () => {
    if (event === 'PASSWORD_RECOVERY') { S.recovering = true; location.hash = '#/reset'; route(); return; }
    // Only redraw when someone actually signs in, so returning from the camera never wipes a half filled form.
    if (event === 'SIGNED_IN' && !hadSession) {
      await loadProfile(); loaded = false;
      if (['', '#/', '#/login', '#/signup'].includes(location.hash) || location.hash.startsWith('#access_token')) { location.hash = '#/'; route(); } else route();
    }
    if (event === 'SIGNED_OUT') { S.profile = null; S.cars = []; loaded = false; route(); }
  }, 0);
});
(async () => {
  const { data } = await sb.auth.getSession();
  S.session = data.session;
  if (S.session) await loadProfile();
  if ((location.hash || '').startsWith('#access_token')) return; // wait for the auth event
  route();
})();
window.addEventListener('hashchange', route);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

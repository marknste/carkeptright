// Shared pieces every screen uses: the Supabase connection, small helpers, and who can do what.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, PLANS } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
export const app = document.getElementById('app');
export const APP_URL = location.origin + location.pathname;
// Shared state: the signed in session, their profile, and the cars they can open.
export const S = { session: null, profile: null, cars: [], recovering: false };

// ---------- small helpers ----------
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = app) => root.querySelector(sel);
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const fmtNum = (n) => Number(n).toLocaleString('en-US');
export const miles = (n) => (n == null || n === '' ? '' : fmtNum(n) + ' mi');
export const money = (n) => (n == null || n === '' ? '' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const asDate = (d) => (d instanceof Date ? d : new Date(String(d).length === 10 ? d + 'T12:00:00' : d));
// "Mar 3 2026", the style used in the design.
export const fmtDate = (d) => { if (!d) return ''; const x = asDate(d); return `${x.toLocaleDateString('en-US', { month: 'short' })} ${x.getDate()} ${x.getFullYear()}`; };
export const fmtShort = (d) => { if (!d) return ''; const x = asDate(d); return `${x.toLocaleDateString('en-US', { month: 'short' })} ${x.getDate()}`; };
export const fmtMonth = (d) => { if (!d) return ''; const x = asDate(d); return `${x.toLocaleDateString('en-US', { month: 'short' })} ${x.getFullYear()}`; };
export const num = (v) => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/[^0-9.]/g, '')); return Number.isFinite(n) && String(v).match(/\d/) ? n : null; };
export const int = (v) => { const n = num(v); return n == null ? null : Math.round(n); };
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
export const vName = (v) => v.nickname || v.model || v.make;
export const vFull = (v) => `${v.year ?? ''} ${v.make} ${v.model}${v.trim ? ' ' + v.trim : ''}`.trim();

export function render(html) { app.innerHTML = html; window.scrollTo(0, 0); }

// A short message at the bottom. Pass an action (like Undo) to show a button with it.
export function toast(msg, opts = {}) {
  const t = document.getElementById('toast');
  t.innerHTML = `<span>${esc(msg)}</span>${opts.action ? `<button type="button">${esc(opts.action)}</button>` : ''}`;
  t.hidden = false; clearTimeout(t._h);
  if (opts.action) t.querySelector('button').onclick = () => { t.hidden = true; opts.onAction(); };
  t._h = setTimeout(() => (t.hidden = true), opts.ms || (opts.action ? 8000 : 2600));
}

export function friendly(err) {
  const m = err?.message || String(err);
  if (m.includes('PLAN_LIMIT')) return m.split('PLAN_LIMIT:')[1].trim().replace(/\bplus\b/g, 'Premium');
  if (m.includes('Invalid login')) return 'That email and password do not match.';
  if (m.includes('Failed to fetch') || m.includes('NetworkError') || m.includes('Load failed') || !navigator.onLine)
    return 'No connection, so this did not save. Your entries are still here; try again when you have signal.';
  if (m.includes('row-level security') || m.includes('42501')) return 'You do not have permission to do that on this car.';
  return m;
}
export function showError(form, err) {
  const box = form.querySelector('.err') || form.appendChild(Object.assign(document.createElement('p'), { className: 'err' }));
  box.hidden = false;
  box.innerHTML = esc(friendly(err)) + (String(err?.message || err).includes('PLAN_LIMIT') ? ' <a href="#/account">See Premium</a>' : '');
}
export async function busy(btn, fn) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = 'Saving…';
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
}
export async function callFn(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) { let msg = error.message; try { msg = (await error.context.json()).error || msg; } catch {} throw new Error(msg); }
  if (data?.error) throw new Error(data.error);
  return data;
}
// Supabase answers with { data, error }; this throws the error so callers can use try/catch.
export async function q(p) { const { data, error } = await p; if (error) throw error; return data; }

// ---------- plans and access ----------
export function myPlan() {
  const p = S.profile?.plan || 'free';
  return p !== 'free' && ['active', 'trialing', 'past_due'].includes(S.profile?.plan_status) ? p : 'free';
}
export const planName = (p) => PLANS[p]?.name || 'Free';
export const isPremium = (car) => (car?.plan || 'free') !== 'free';
export const canAdd = (car) => ['owner', 'manage', 'add'].includes(car?.level);
export const canManage = (car) => ['owner', 'manage'].includes(car?.level);
export const isOwner = (car) => car?.level === 'owner';
// Can this person edit or delete a logged entry? Add may only touch their own.
export const canEditEntry = (car, row) => canManage(car) || (car?.level === 'add' && row.created_by === S.session?.user.id);
export const ownsAnyCar = () => S.cars.some((c) => c.level === 'owner');

// Loads every car the person can open, with their level and the owner's plan.
export async function loadCars() {
  const [vehicles, access] = await Promise.all([
    q(sb.from('vehicles').select('*').order('created_at')),
    q(sb.rpc('my_cars')),
  ]);
  const lv = new Map(access.map((a) => [a.vehicle_id, a]));
  const rank = { owner: 0, manage: 1, add: 2, view: 3 };
  S.cars = vehicles.map((v) => ({ ...v, level: lv.get(v.id)?.level || 'owner', plan: lv.get(v.id)?.plan || myPlan() }))
    .sort((a, b) => rank[a.level] - rank[b.level] || a.created_at.localeCompare(b.created_at));
  return S.cars;
}
export async function loadProfile() {
  S.profile = await q(sb.from('profiles').select('*').eq('id', S.session.user.id).maybeSingle());
}
// The car the app opens on: the last one you looked at, otherwise your own first car.
export function currentCar() {
  const id = localStorage.getItem('ckr-car');
  return S.cars.find((c) => c.id === id) || S.cars[0] || null;
}
export function setCurrent(id) { localStorage.setItem('ckr-car', id); }
export async function getCar(id) {
  let car = S.cars.find((c) => c.id === id);
  if (!car) { await loadCars(); car = S.cars.find((c) => c.id === id); }
  if (!car) throw new Error('This car is not available to you.');
  return car;
}
// Re-read one car (odometer and other fields change after logging).
export async function refreshCar(id) {
  const v = await q(sb.from('vehicles').select('*').eq('id', id).single());
  const i = S.cars.findIndex((c) => c.id === id);
  if (i >= 0) S.cars[i] = { ...S.cars[i], ...v };
  return S.cars[i];
}

// ---------- photos ----------
// Shrinks photos before upload so they load fast and use little storage.
export async function compress(file, max = 1600) {
  if (!file.type.startsWith('image/') || file.type === 'image/heic') return file;
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) return file;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.8));
}
// Receipts live in the car owner's folder, so everyone with access to the car can see them.
export async function uploadPhotos(car, files) {
  const paths = [];
  for (const f of files) {
    const blob = await compress(f);
    const ext = blob.type === 'application/pdf' ? 'pdf' : blob.type === 'image/heic' ? 'heic' : 'jpg';
    const path = `${car.user_id}/${car.id}/${crypto.randomUUID()}.${ext}`;
    const { error } = await sb.storage.from('receipts').upload(path, blob, { contentType: blob.type || 'image/jpeg' });
    if (error) throw error;
    paths.push(path);
  }
  return paths;
}
export async function signed(paths) {
  if (!paths?.length) return [];
  const { data } = await sb.storage.from('receipts').createSignedUrls(paths, 3600);
  return (data || []).map((d, i) => ({ path: paths[i], url: d.signedUrl }));
}
export function thumbsHtml(list, removable = false) {
  return `<div class="thumbs">${list.map((p) => {
    const isPdf = p.path.endsWith('.pdf');
    const inner = isPdf ? '<span class="pdf">PDF</span>' : `<img src="${esc(p.url)}" alt="Receipt photo" loading="lazy">`;
    return removable
      ? `<div class="t">${inner}<button type="button" class="x" data-remove="${esc(p.path)}" aria-label="Remove photo">×</button></div>`
      : `<a href="${esc(p.url)}" target="_blank" rel="noopener">${inner}</a>`;
  }).join('')}</div>`;
}

// ---------- page pieces ----------
export const backBtn = (href) => `<a class="iconbtn" href="${href}" aria-label="Back">‹</a>`;
export const titleRow = (title, back) => `<div class="titlerow">${back ? backBtn(back) : ''}<h1>${title}</h1></div>`;
export const premiumTag = '<span class="tag">PREMIUM</span>';
// Bottom tabs: Car, History, + Log, Costs, Family (Family only for people who own a car).
export function tabs(active) {
  const car = currentCar();
  const id = car?.id;
  const t = [
    ['car', 'Car', id ? `#/v/${id}` : '#/'],
    ['history', 'History', id ? `#/v/${id}/history` : '#/'],
    ['log', '+ Log', id ? `#/v/${id}/log` : '#/'],
    ['costs', 'Costs', id ? `#/v/${id}/costs` : '#/'],
  ];
  if (ownsAnyCar()) t.push(['family', 'Family', '#/family']);
  if (id && !canAdd(car)) t.splice(2, 1);
  return `<nav class="tabbar" aria-label="Main">${t.map(([k, l, h]) => `<a href="${h}" class="${k === 'log' ? 'logtab' : ''} ${k === active ? 'on' : ''}" ${k === active ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
}
export function page(html, active) {
  render(`<div class="screen">${html}</div>${active !== undefined ? tabs(active) : ''}`);
  document.body.classList.toggle('has-tabs', active !== undefined);
}

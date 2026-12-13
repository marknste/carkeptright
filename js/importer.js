// Import the family spreadsheet (saved as CSV). Shows a preview with row counts; nothing saves until confirmed.
// Every row gets an import key, so importing the same file twice adds nothing new.

// ---------- pure helpers (tested in tests/logic.html) ----------
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row.map((x) => x.trim()));
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row.map((x) => x.trim()));
  return rows;
}

export const FIELDS = [
  ['car', 'Car', /^(car|vehicle|auto)/i],
  ['date', 'Date', /date|when|day/i],
  ['mileage', 'Odometer', /odo|mile|mileage|km/i],
  ['title', 'Work done', /service|work|item|description|what|job|maint/i],
  ['cost', 'Cost', /cost|price|total|amount|\$|paid/i],
  ['shop', 'Where', /shop|where|vendor|place|store|station/i],
  ['gallons', 'Gallons (fill ups)', /gal/i],
  ['notes', 'Notes', /note|comment/i],
];
export function guessColumns(header) {
  const g = {};
  for (const [k, , re] of FIELDS) {
    const i = header.findIndex((h, n) => re.test(h) && !Object.values(g).includes(n));
    g[k] = i >= 0 ? i : null;
  }
  return g;
}
// Short fingerprint of a row (two 32 bit FNV hashes). Same row, same key.
export function importKey(values) {
  const s = values.map((v) => String(v ?? '').trim().toLowerCase()).join('|');
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822519); }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
export function parseDate(s) {
  s = String(s || '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/))) return iso(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  const d = new Date(s);
  return s && !isNaN(d) ? iso(d.getFullYear(), d.getMonth() + 1, d.getDate()) : null;
}
const iso = (y, mo, d) => (y > 1950 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
const n = (v) => { const x = String(v ?? '').replace(/[^0-9.]/g, ''); return x && !isNaN(Number(x)) ? Number(x) : null; };

// Which of the car's maintenance items a free text line mentions ("Oil change and tire rotation").
const WORDS = [[/oil/i, /oil/i], [/rotat/i, /rotat/i], [/cabin/i, /cabin/i], [/engine air/i, /engine air|air filter(?!.*cabin)/i], [/brake fluid/i, /brake fluid/i],
  [/brake insp/i, /brake/i], [/coolant/i, /coolant|antifreeze/i], [/spark/i, /spark/i], [/transmission/i, /trans/i], [/wiper/i, /wiper/i], [/battery/i, /battery/i]];
export function matchItems(title, items) {
  return items.filter((i) => {
    const w = WORDS.find(([re]) => re.test(i.name));
    return w ? w[1].test(title) : title.toLowerCase().includes(i.name.toLowerCase());
  }).map((i) => i.id);
}

// ---------- screen ----------
import { sb, S, esc, $, q, miles, money, fmtDate, vFull, toast, friendly, showError, busy, page, titleRow, loadCars, isOwner } from './core.js';

export async function viewImport() {
  await loadCars();
  const owned = S.cars.filter(isOwner);
  page(`${titleRow('Import my spreadsheet', owned.length ? `#/v/${owned[0].id}` : '#/')}
    <div class="card small soft stack" style="gap:6px"><p>In Google Sheets choose <b>File, Download, Comma separated values (.csv)</b>, then pick that file here.</p>
      <p>Columns can be in any order. We look for car, date, odometer, work done, cost, where, and gallons (for fill ups). You check everything before it saves.</p></div>
    <label>CSV file<input id="file" type="file" accept=".csv,text/csv"></label><div id="step"></div>`);
  $('#file').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const rows = parseCsv(await file.text());
    if (rows.length < 2) { $('#step').innerHTML = '<p class="err">That file has no rows to import.</p>'; return; }
    mapping(rows, owned);
  };
}

function mapping(rows, owned) {
  const header = rows[0], body = rows.slice(1);
  const g = guessColumns(header);
  const opts = (sel) => `<option value="">(none)</option>${header.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h || 'Column ' + (i + 1))}</option>`).join('')}`;
  $('#step').innerHTML = `<form id="mf" class="stack"><h2>Match the columns</h2>
    ${FIELDS.map(([k, l]) => `<label>${l}<select name="${k}">${opts(g[k])}</select></label>`).join('')}
    <div id="cars"></div><div id="prev"></div></form>`;
  const mf = $('#mf');
  const carsBox = () => {
    const ci = mf.car.value === '' ? null : Number(mf.car.value);
    const names = ci == null ? ['(all rows)'] : [...new Set(body.map((r) => r[ci]).filter(Boolean))];
    const guess = (nm) => owned.find((c) => [c.nickname, c.model, vFull(c)].filter(Boolean).some((x) => nm.toLowerCase().includes(x.toLowerCase()) || x.toLowerCase().includes(nm.toLowerCase())));
    $('#cars').innerHTML = `<h2>Which car is which</h2>${names.map((nm, i) => `<label>${esc(nm)}<select name="car_${i}" data-name="${esc(nm)}">
      ${owned.map((c) => `<option value="${c.id}" ${guess(nm)?.id === c.id ? 'selected' : ''}>${esc(vFull(c))}</option>`).join('')}
      ${ci == null ? '' : `<option value="new" ${guess(nm) || !owned.length ? '' : 'selected'}>Add as a new car</option>`}<option value="skip" ${!owned.length && ci == null ? 'selected' : ''}>Skip these rows</option></select></label>`).join('')}`;
    if (ci != null && !owned.length) $('#cars').querySelectorAll('select').forEach((s) => (s.value = 'new'));
    preview();
  };
  const preview = () => {
    const plan = build(mf, body);
    $('#prev').innerHTML = `<div class="card stack" style="gap:6px"><b>${plan.rows.length} record${plan.rows.length === 1 ? '' : 's'} found: ${plan.services} service${plan.services === 1 ? '' : 's'} and ${plan.fuel} fill up${plan.fuel === 1 ? '' : 's'}, for ${plan.cars} car${plan.cars === 1 ? '' : 's'}.</b>
      ${plan.skipped ? `<span class="small warnline">${plan.skipped} row${plan.skipped === 1 ? '' : 's'} will be skipped (no date, nothing done, or a skipped car).</span>` : ''}
      ${plan.rows.slice(0, 5).map((r) => `<div class="small"><b>${esc(r.kind === 'fuel' ? `Fill up · ${r.gallons} gal` : r.title)}</b> <span class="muted">${fmtDate(r.date)}${r.mileage ? ' · ' + miles(r.mileage) : ''}${r.cost != null ? ' · ' + money(r.cost) : ''} · ${esc(r.carLabel)}</span></div>`).join('')}
      <p class="hint">Nothing is saved yet. Importing the same file again will not create duplicates.</p></div>
      <button class="btn primary" id="go" ${plan.rows.length ? '' : 'disabled'}>Looks right, import</button>`;
    $('#go').onclick = (e) => { e.preventDefault(); run(mf, body, e.target); };
  };
  mf.onchange = (e) => (e.target.name === 'car' ? carsBox() : preview());
  carsBox();
}

function build(mf, body) {
  const col = (k) => (mf[k].value === '' ? null : Number(mf[k].value));
  const ci = col('car');
  const carFor = {};
  mf.querySelectorAll('#cars select').forEach((s) => (carFor[s.dataset.name] = { pick: s.value, label: s.selectedOptions[0]?.textContent || '' }));
  const rows = []; let skipped = 0;
  for (const r of body) {
    const name = ci == null ? '(all rows)' : r[ci];
    const target = carFor[name];
    const v = (k) => (col(k) == null ? '' : r[col(k)] ?? '');
    const date = parseDate(v('date'));
    const gallons = n(v('gallons'));
    const title = v('title');
    const isFuel = (gallons && gallons > 0) || /^(gas|fuel|fill)/i.test(title);
    if (!target || target.pick === 'skip' || !date || (!isFuel && !title)) { skipped++; continue; }
    if (isFuel && (!gallons || n(v('mileage')) == null)) { if (!title) { skipped++; continue; } }
    const fuel = isFuel && gallons && n(v('mileage')) != null;
    rows.push({ kind: fuel ? 'fuel' : 'service', car: name, carPick: target.pick, carLabel: target.pick === 'new' ? `new car: ${name}` : target.label,
      date, mileage: n(v('mileage')) != null ? Math.round(n(v('mileage'))) : null, cost: n(v('cost')), gallons, title: title || 'Service', shop: v('shop') || null, notes: v('notes') || null,
      key: importKey(r) });
  }
  const cars = new Set(rows.map((r) => (r.carPick === 'new' ? 'new:' + r.car : r.carPick))).size;
  return { rows, skipped, cars, services: rows.filter((r) => r.kind === 'service').length, fuel: rows.filter((r) => r.kind === 'fuel').length };
}

// "2015 Honda Odyssey" becomes a car; anything else becomes the model with the make left to fix later.
function carFromName(name) {
  const m = name.match(/^(\d{4})\s+(\S+)\s+(.+)$/);
  return m ? { year: +m[1], make: m[2], model: m[3], nickname: null } : { year: null, make: name, model: name, nickname: name };
}

async function run(mf, body, btn) {
  const plan = build(mf, body);
  await busy(btn, async () => {
    try {
      const { addVehicle } = await import('./app.js');
      const ids = {};
      for (const r of plan.rows) {
        if (r.carPick !== 'new') { ids[r.car] = r.carPick; continue; }
        if (ids[r.car]) continue;
        const existing = S.cars.find((c) => isOwner(c) && c.nickname === r.car);
        const odo = Math.max(0, ...plan.rows.filter((x) => x.car === r.car && x.mileage).map((x) => x.mileage));
        ids[r.car] = existing ? existing.id : (await addVehicle({ ...carFromName(r.car), fuel_type: 'gas', current_mileage: odo || 0 })).id;
      }
      let added = 0;
      const itemsBy = {};
      for (const vid of new Set(Object.values(ids))) itemsBy[vid] = await q(sb.from('schedule_items').select('id,name').eq('vehicle_id', vid));
      const services = plan.rows.filter((r) => r.kind === 'service').sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({ vehicle_id: ids[r.car], date: r.date, mileage: r.mileage, title: r.title, cost: r.cost, shop: r.shop, notes: r.notes,
        schedule_item_ids: matchItems(r.title, itemsBy[ids[r.car]]), import_key: r.key }));
      const fuel = plan.rows.filter((r) => r.kind === 'fuel').map((r) => ({ vehicle_id: ids[r.car], date: r.date, odometer: r.mileage, gallons: r.gallons, total_cost: r.cost, price_per_gallon: r.cost && r.gallons ? Math.round((r.cost / r.gallons) * 1000) / 1000 : null, notes: r.notes, import_key: r.key }));
      for (const [table, list] of [['services', services], ['fuel_logs', fuel]]) {
        for (let i = 0; i < list.length; i += 200) {
          const got = await q(sb.from(table).upsert(list.slice(i, i + 200), { onConflict: 'vehicle_id,import_key', ignoreDuplicates: true }).select('id'));
          added += got.length;
        }
      }
      await loadCars();
      const dup = plan.rows.length - added;
      $('#step').innerHTML = `<div class="card stack"><b>Imported ${added} new record${added === 1 ? '' : 's'}.</b>${dup ? `<div class="small muted">${dup} were already in CarKeptRight, so they were not added again.</div>` : ''}
        <a class="btn primary" href="#/v/${Object.values(ids)[0]}">See my car</a></div>`;
      toast('Import finished');
    } catch (err) { showError($('#mf'), err); }
  });
}

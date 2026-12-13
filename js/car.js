// Car screen, item (own targets), log menu, service and fill up forms, odometer, tires, warranty, recalls.
import {
  sb, S, esc, $, q, today, miles, money, fmtDate, fmtMonth, fmtNum, num, int, vName, vFull, toast, friendly, showError, busy,
  page, titleRow, premiumTag, getCar, refreshCar, setCurrent, canAdd, canManage, isOwner, isPremium, canEditEntry,
  uploadPhotos, signed, thumbsHtml, currentCar,
} from './core.js';
import { dueInfo, statusText, intervals, tireInfo, warrantyInfo, mpgFor } from './schedule.js';

const LEVEL_TEXT = { owner: 'your car', manage: 'you manage', add: 'you can log', view: 'view only' };
const ORDER = { overdue: 0, soon: 1, unknown: 2, ok: 3 };
const every = (m, mo) => [m ? fmtNum(m) + ' mi' : '', mo ? mo + ' mo' : ''].filter(Boolean).join(' or ');
const nextText = (d) => [d.dueMiles != null ? miles(d.dueMiles) : '', d.dueDate ? fmtDate(d.dueDate) : ''].filter(Boolean).join(' or ');
const lastText = (i) => (i.last_done_date ? fmtDate(i.last_done_date) + (i.last_done_mileage != null ? ' at ' + miles(i.last_done_mileage) : '') : i.last_done_mileage != null ? 'at ' + miles(i.last_done_mileage) : 'not logged yet');
const tagText = (d) => `${d.custom ? 'My target' : 'Standard'}: ${every(d.iMiles, d.iMonths)}`;

export async function loadItems(vid) {
  return q(sb.from('schedule_items').select('*').eq('vehicle_id', vid).order('sort'));
}

// ---------- car screen ----------
export async function viewCar(vid) {
  const car = await getCar(vid);
  setCurrent(car.id);
  const items = await loadItems(car.id);
  const rows = items.map((i) => ({ i, d: dueInfo(i, car) })).sort((a, b) => ORDER[a.d.status] - ORDER[b.d.status] || (a.i.sort ?? 0) - (b.i.sort ?? 0));
  const switcher = `<div class="chips" role="list">${S.cars.map((c) => `<a role="listitem" class="chip ${c.id === car.id ? 'on' : ''}" href="#/v/${c.id}" ${c.id === car.id ? 'aria-current="true"' : ''}>${esc(vName(c))}</a>`).join('')}
    ${S.cars.some(isOwner) || !S.cars.length ? '<a class="chip add" href="#/add" aria-label="Add a car">+ Car</a>' : ''}</div>`;
  const cards = rows.map(({ i, d }) => `<a class="card due" href="#/v/${car.id}/item/${i.id}">
      <span class="top"><span>${esc(i.name)}</span><span class="${d.status}">${statusText(d)}</span></span>
      <span class="bar" aria-hidden="true"><span class="${d.status}" style="width:${d.status === 'overdue' ? 100 : Math.round(d.used * 100)}%"></span></span>
      ${d.neverLogged ? `<span class="last">Last: not logged yet. Tap to add when it was done.</span><span class="next">Due: every ${esc(every(d.iMiles, d.iMonths))}</span>`
      : `<span class="last">Last: ${esc(lastText(i))}</span><span class="next">Due: ${esc(nextText(d)) || '—'}</span>`}
      <span class="target">${esc(tagText(d))}</span></a>`).join('');
  const w = warrantyInfo(car), t = tireInfo(car);
  const wText = warrantyLine(car, w);
  const premium = isPremium(car);
  page(`${switcher}
    <div class="between"><div class="grow"><h1>${esc(vFull(car))}</h1><div class="small muted">${car.current_mileage != null ? miles(car.current_mileage) + ' · ' : ''}${LEVEL_TEXT[car.level]}</div></div>
      <a class="btn small" href="#/v/${car.id}/report">Resale report</a></div>
    <div id="recall"></div>
    ${canAdd(car) ? (premium ? `<a class="btn primary" href="#/v/${car.id}/scan/receipt">Scan a receipt</a>` : `<a class="btn primary" href="#/v/${car.id}/service/new">Log a service</a>`) : ''}
    ${cards || '<div class="card muted">No maintenance items yet.</div>'}
    <a class="card due" href="#/v/${car.id}/tires"><span class="top"><span>Tires</span>${t ? `<span class="${t.status}">${t.left == null ? '' : t.left < 0 ? 'Replace now' : fmtNum(t.left) + ' mi left'}</span>` : '<span class="unknown">Add tire life</span>'}</span>
      ${t ? `<span class="bar" aria-hidden="true"><span class="${t.status}" style="width:${Math.round(t.used * 100)}%"></span></span>` : ''}
      <span class="last">Pressure: ${car.psi_front ? `front ${car.psi_front}, rear ${car.psi_rear ?? car.psi_front} PSI` : 'default only, check your door sticker'}</span></a>
    <a class="card" href="#/v/${car.id}/warranty"><b>Factory warranty</b>${w && w.status !== 'ok' ? ` <span class="${w.status}">· ${w.status === 'ended' ? 'Ended' : 'Ends soon'}</span>` : ''}<div class="small muted" style="margin-top:4px">${esc(wText)}</div></a>
    <div class="row" style="flex-wrap:wrap;column-gap:18px">${canManage(car) ? `<a class="linkbtn" href="#/v/${car.id}/item/new">+ Add your own item</a><a class="linkbtn" href="#/v/${car.id}/edit">Car details</a>` : ''}<a class="linkbtn" href="#/account">Account</a></div>`, 'car');
  loadRecalls(car);
}

export function warrantyLine(car, w = warrantyInfo(car)) {
  if (!w) return 'Not set. Add the end date and miles from your warranty booklet.';
  const ends = [car.warranty_end ? fmtMonth(car.warranty_end) : '', car.warranty_miles ? miles(car.warranty_miles) : ''].filter(Boolean).join(' or ');
  if (w.status === 'ended') return `Ended (${ends}).`;
  const left = [w.milesLeft != null ? fmtNum(w.milesLeft) + ' mi' : '', w.daysLeft != null ? (w.daysLeft > 60 ? Math.round(w.daysLeft / 30.44) + ' months' : w.daysLeft + ' days') : ''].filter(Boolean).join(' or ');
  return `${w.status === 'soon' ? 'Ends soon: ' : 'Ends '}${ends}, ${left} left.`;
}

// Recalls from the free government (NHTSA) service, by year, make and model.
// A failed lookup says so; it never says "no recalls".
async function loadRecalls(car) {
  const box = $('#recall');
  if (!box || !car.year || !car.make || !car.model) return;
  const key = `ckr-recall-${car.year}-${car.make}-${car.model}`.toLowerCase();
  let list;
  try {
    const cached = JSON.parse(localStorage.getItem(key) || 'null');
    if (cached && Date.now() - cached.at < 864e5) list = cached.list;
    else {
      const r = await fetch(`https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(car.make)}&model=${encodeURIComponent(car.model)}&modelYear=${car.year}`);
      // This service answers 400 when a model simply has no recalls, so trust the message, not the status.
      const d = await r.json();
      if (!Array.isArray(d.results) || !/success/i.test(d.Message || '')) throw new Error('lookup failed');
      list = d.results.map((x) => ({ id: x.NHTSACampaignNumber, part: x.Component, summary: x.Summary, date: x.ReportReceivedDate }));
      localStorage.setItem(key, JSON.stringify({ at: Date.now(), list }));
    }
  } catch {
    if (document.body.contains(box)) box.innerHTML = '<p class="small muted">Could not check for recalls right now. We will try again next time.</p>';
    return;
  }
  if (!list.length || !document.body.contains(box)) return;
  box.innerHTML = `<div class="banner recall"><details><summary><b>${list.length} recall${list.length > 1 ? 's' : ''} for the ${esc(vFull(car))}</b>
    Check your VIN with a dealer (free) to see if yours still needs the fix. Tap for details.</summary>
    <ul>${list.slice(0, 10).map((r) => `<li><b style="display:inline">${esc(cap(r.part))}</b> (${esc(r.id)}): ${esc((r.summary || '').slice(0, 220))}${(r.summary || '').length > 220 ? '…' : ''}</li>`).join('')}</ul>
    <p class="small" style="margin-top:8px"><a href="https://www.nhtsa.gov/recalls" target="_blank" rel="noopener">Check your VIN at nhtsa.gov/recalls</a></p></details></div>`;
}
const cap = (s) => (s ? s.charAt(0) + s.slice(1).toLowerCase() : '');

// ---------- item screen: own targets, last done, mark done ----------
export async function viewItem(vid, iid) {
  const car = await getCar(vid);
  if (iid === 'new') return newItem(car);
  const it = await q(sb.from('schedule_items').select('*').eq('id', iid).single());
  const d = dueInfo(it, car);
  const manage = canManage(car);
  const std = every(it.interval_miles, it.interval_months);
  page(`${titleRow(esc(it.name), `#/v/${vid}`)}
    <div class="card stack" style="gap:6px;font-size:14px">
      <div>Last done: <b>${esc(lastText(it))}</b></div>
      <div>Next due: <b>${d.neverLogged ? 'tell us when it was last done' : esc(nextText(d))}</b>${d.neverLogged ? '' : ` <span class="${d.status}">(${statusText(d)})</span>`}</div>
      <div class="targettag">${esc(tagText(d))}</div>
      ${it.notes ? `<div class="small muted">${esc(it.notes)}</div>` : ''}</div>
    ${manage && d.neverLogged ? `<form id="lf" class="card" novalidate><b>When was it last done?</b><p class="hint">A rough guess is fine. You can fix it later.</p>
      <div class="grid2"><label>Date<input name="ld" type="date" max="${today()}"></label><label>Odometer<input name="lm" inputmode="numeric" placeholder="${car.current_mileage ?? ''}"></label></div>
      <button class="btn primary">Save last done</button></form>` : ''}
    ${manage ? `<form id="tf" novalidate>
      <div class="grid2"><label>Every how many miles<input name="mi" inputmode="numeric" value="${d.iMiles ?? ''}"></label>
        <label>Every how many months<input name="mo" inputmode="numeric" value="${d.iMonths ?? ''}"></label></div>
      <button class="btn ${d.neverLogged ? '' : 'primary'}">Save my target</button></form>
      ${d.custom ? `<button class="btn" id="std">Back to standard (${esc(std)})</button>` : ''}
      <a class="btn" href="#/v/${vid}/scan/manual">Scan owner's manual ${premiumTag}</a>` : ''}
    ${canAdd(car) ? '<button class="btn" id="done">Mark done today</button>' : ''}
    ${!manage && !canAdd(car) ? '<p class="hint">You have view only access to this car.</p>' : ''}
    ${!d.neverLogged && manage ? `<details class="more"><summary>Fix the last done date</summary><form id="lf" novalidate>
      <div class="grid2"><label>Date<input name="ld" type="date" max="${today()}" value="${esc(it.last_done_date)}"></label><label>Odometer<input name="lm" inputmode="numeric" value="${it.last_done_mileage ?? ''}"></label></div>
      <button class="btn">Save last done</button></form></details>` : ''}
    ${manage ? '<button class="linkbtn" id="del" style="color:var(--bad)">Remove from this car\'s list</button>' : ''}`);

  const tf = $('#tf');
  tf && (tf.onsubmit = async (e) => {
    e.preventDefault();
    const mi = int(tf.mi.value), mo = int(tf.mo.value);
    if (!mi && !mo) return showError(tf, 'Enter miles, months, or both.');
    const same = (mi ?? null) === (it.interval_miles ?? null) && (mo ?? null) === (it.interval_months ?? null);
    await busy(tf.querySelector('button'), async () => {
      try {
        await q(sb.from('schedule_items').update(same ? { custom_miles: null, custom_months: null } : { custom_miles: mi, custom_months: mo }).eq('id', iid));
        toast(same ? 'Back to standard' : 'Saved as your target'); viewItem(vid, iid);
      } catch (err) { showError(tf, err); }
    });
  });
  $('#std') && ($('#std').onclick = (e) => busy(e.target, async () => {
    try { await q(sb.from('schedule_items').update({ custom_miles: null, custom_months: null }).eq('id', iid)); toast('Back to standard'); viewItem(vid, iid); } catch (err) { toast(friendly(err)); }
  }));
  const lf = $('#lf');
  lf && (lf.onsubmit = async (e) => {
    e.preventDefault();
    const ld = lf.ld.value || null, lm = int(lf.lm.value);
    if (!ld && lm == null) return showError(lf, 'Enter a date, an odometer reading, or both.');
    await busy(lf.querySelector('button'), async () => {
      try { await q(sb.from('schedule_items').update({ last_done_date: ld, last_done_mileage: lm }).eq('id', iid)); toast('Saved'); location.hash = `#/v/${vid}`; } catch (err) { showError(lf, err); }
    });
  });
  $('#done') && ($('#done').onclick = (e) => busy(e.target, async () => {
    try {
      await logService(car, { title: it.name, schedule_item_ids: [it.id], date: today(), mileage: car.current_mileage }, `${it.name} marked done`);
    } catch (err) { toast(friendly(err), { ms: 6000 }); }
  }));
  $('#del') && ($('#del').onclick = async () => {
    if (!confirm(`Remove "${it.name}" from ${vName(car)}? Past history is kept.`)) return;
    try { await q(sb.from('schedule_items').delete().eq('id', iid)); toast('Removed'); location.hash = `#/v/${vid}`; } catch (err) { toast(friendly(err)); }
  });
}

function newItem(car) {
  page(`${titleRow('Add your own item', `#/v/${car.id}`)}
    <form id="f" novalidate>
      <label>Name<input name="name" placeholder="e.g. Differential fluid" required></label>
      <div class="grid2"><label>Every how many miles<input name="mi" inputmode="numeric"></label><label>Every how many months<input name="mo" inputmode="numeric"></label></div>
      <div class="grid2"><label>Last done (date)<input name="ld" type="date" max="${today()}"></label><label>Last done (odometer)<input name="lm" inputmode="numeric"></label></div>
      <button class="btn primary">Add item</button></form>`);
  const f = $('#f');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const row = { vehicle_id: car.id, name: f.name.value.trim(), interval_miles: int(f.mi.value), interval_months: int(f.mo.value), last_done_date: f.ld.value || null, last_done_mileage: int(f.lm.value), sort: 99 };
    if (!row.name || (!row.interval_miles && !row.interval_months)) return showError(f, 'Give it a name and miles, months, or both.');
    await busy(f.querySelector('button'), async () => {
      try { await q(sb.from('schedule_items').insert(row)); toast('Added'); location.hash = `#/v/${car.id}`; } catch (err) { showError(f, err); }
    });
  };
}

// Saves a service, then offers Undo. The database marks ticked items done and moves the odometer,
// and puts both back if the entry is deleted.
export async function logService(car, row, message = 'Service saved', photos = []) {
  const saved = await q(sb.from('services').insert({ ...row, vehicle_id: car.id }).select().single());
  await refreshCar(car.id);
  location.hash = `#/v/${car.id}`;
  toast(message, { action: 'Undo', onAction: () => undoEntry('services', saved, photos) });
  return saved;
}
export async function undoEntry(table, row, photos = []) {
  try {
    await q(sb.from(table).delete().eq('id', row.id));
    if (photos.length) await sb.storage.from('receipts').remove(photos);
    await refreshCar(row.vehicle_id);
    toast('Undone');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } catch (err) { toast(friendly(err), { ms: 6000 }); }
}

const lowerWarn = (car) => `<p class="warnline" id="lowwarn" hidden>This is lower than the last reading (${miles(car.current_mileage)}). You can still save it.</p>`;
function wireLowerWarn(input, car) {
  const w = $('#lowwarn');
  const check = () => { const n = int(input.value); w.hidden = !(n != null && car.current_mileage != null && n < car.current_mileage); };
  input.addEventListener('input', check); check();
}

// ---------- log menu ----------
export async function viewLog(vid) {
  const car = await getCar(vid);
  setCurrent(car.id);
  if (!canAdd(car)) { location.hash = `#/v/${vid}`; return; }
  const tile = (href, name, sub, extra = '') => `<a class="tile" href="${href}"><b>${name}</b><span>${sub}${extra}</span></a>`;
  page(`${titleRow('Log something', `#/v/${vid}`)}
    <div class="tiles">
      ${tile(`#/v/${vid}/scan/receipt`, 'Scan receipt', 'AI fills it in', isPremium(car) ? '' : ' · Premium')}
      ${tile(`#/v/${vid}/fuel/new`, 'Fill up', 'Gas and MPG')}
      ${tile(`#/v/${vid}/service/new`, 'Service', 'Type it in')}
      ${tile(`#/v/${vid}/tires`, 'Tires', 'Life and pressure')}
      ${tile(`#/v/${vid}/purchase/new`, 'Part or purchase', 'Receipt and warranty')}
      ${canManage(car) ? tile(`#/v/${vid}/odometer`, 'Odometer', 'Update the miles') : ''}
    </div>`, 'log');
}

// ---------- service form ----------
export async function viewService(vid, sid, params) {
  const car = await getCar(vid);
  const items = await loadItems(vid);
  const isNew = sid === 'new';
  const s = isNew ? { date: today(), mileage: car.current_mileage, schedule_item_ids: params.get('item') ? [params.get('item')] : [], receipt_paths: [] }
    : await q(sb.from('services').select('*').eq('id', sid).single());
  if (isNew ? !canAdd(car) : !canEditEntry(car, s)) return viewReadOnly(car, s.title, `${fmtDate(s.date)}${s.mileage ? ' · ' + miles(s.mileage) : ''}${s.shop ? ' · ' + s.shop : ''}`, s.cost, s.notes, s.receipt_paths);
  const names = new Set(items.filter((i) => s.schedule_item_ids?.includes(i.id)).map((i) => i.name));
  const otherWork = isNew ? '' : s.title.split(', ').filter((x) => !names.has(x)).join(', ');
  let keep = [...s.receipt_paths];
  const existing = await signed(keep);
  page(`${titleRow(`${isNew ? 'Log service' : 'Edit service'} · ${esc(vName(car))}`, isNew ? `#/v/${vid}/log` : `#/v/${vid}/history`)}
    <form id="f" novalidate>
      <fieldset class="picks" style="border:0;padding:0;margin:0"><legend class="small muted" style="font-weight:700;margin-bottom:6px">What was done</legend>
      ${items.map((i) => `<label><input type="checkbox" name="it" value="${i.id}" ${s.schedule_item_ids?.includes(i.id) ? 'checked' : ''}><span>${esc(i.name)}</span></label>`).join('')}</fieldset>
      <label>Other work<input name="title" value="${esc(otherWork)}" placeholder="e.g. Replaced headlight bulb"></label>
      <div class="grid2"><label>Date<input name="date" type="date" max="${today()}" value="${esc(s.date)}" required></label>
        <label>Odometer<input name="mileage" inputmode="numeric" value="${s.mileage ?? ''}"></label></div>
      ${lowerWarn(car)}
      <div class="grid2"><label>Total cost ($)<input name="cost" inputmode="decimal" value="${s.cost ?? ''}"></label>
        <label>Where<input name="shop" value="${esc(s.shop)}" placeholder="Shop or Did it myself"></label></div>
      <details class="more" ${s.notes || existing.length ? 'open' : ''}><summary>Notes and receipt photos</summary><div>
        <label>Notes<textarea name="notes">${esc(s.notes)}</textarea></label>
        <div id="existing">${existing.length ? thumbsHtml(existing, true) : ''}</div>
        <label>Receipt photos<input name="photos" type="file" accept="image/*,application/pdf" multiple></label></div></details>
      <button class="btn primary">${isNew ? 'Save service' : 'Save changes'}</button></form>
    ${isNew ? '' : '<button class="btn danger" id="del">Delete this service</button>'}`, isNew ? 'log' : 'history');
  const f = $('#f');
  wireLowerWarn(f.mileage, car);
  const removed = [];
  $('#existing').onclick = (e) => { const p = e.target.dataset?.remove; if (!p) return; keep = keep.filter((x) => x !== p); removed.push(p); e.target.parentElement.remove(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const ids = [...f.querySelectorAll('input[name=it]:checked')].map((x) => x.value);
    const title = [...items.filter((i) => ids.includes(i.id)).map((i) => i.name), f.title.value.trim()].filter(Boolean).join(', ');
    if (!title) return showError(f, 'Tap what was done, or type the work.');
    if (!f.date.value) return showError(f, 'Please add the date.');
    await busy(f.querySelector('button.primary'), async () => {
      let added = [];
      try {
        added = await uploadPhotos(car, [...f.photos.files]);
        const row = { title, schedule_item_ids: ids, date: f.date.value, mileage: int(f.mileage.value), shop: f.shop.value.trim() || null, cost: num(f.cost.value), notes: f.notes.value.trim() || null, receipt_paths: [...keep, ...added] };
        if (isNew) await logService(car, row, 'Service saved', added);
        else {
          await q(sb.from('services').update(row).eq('id', sid));
          if (removed.length) await sb.storage.from('receipts').remove(removed);
          await refreshCar(vid); toast('Saved'); location.hash = `#/v/${vid}/history`;
        }
      } catch (err) { if (added.length) sb.storage.from('receipts').remove(added); showError(f, err); }
    });
  };
  $('#del') && ($('#del').onclick = () => deleteEntry('services', s, car));
}

export async function deleteEntry(table, row, car, back = `#/v/${car.id}/history`) {
  if (!confirm('Delete this entry? This cannot be undone.')) return false;
  try {
    await q(sb.from(table).delete().eq('id', row.id));
    if (row.receipt_paths?.length) await sb.storage.from('receipts').remove(row.receipt_paths);
    await refreshCar(car.id);
    toast('Deleted');
    if (location.hash === back) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = back;
    return true;
  } catch (err) { toast(friendly(err), { ms: 6000 }); return false; }
}

export async function viewReadOnly(car, title, sub, cost, notes, paths) {
  const ph = await signed(paths || []);
  page(`${titleRow(esc(title), `#/v/${car.id}/history`)}
    <div class="card stack"><div class="small muted">${esc(sub)}</div>${cost != null ? `<b>${money(cost)}</b>` : ''}${notes ? `<p>${esc(notes)}</p>` : ''}${ph.length ? thumbsHtml(ph) : ''}</div>
    <p class="hint">Only the person who logged this, or someone who manages the car, can change it.</p>`, 'history');
}

// ---------- fill up ----------
export async function viewFuel(vid, fid) {
  const car = await getCar(vid);
  const fills = await q(sb.from('fuel_logs').select('id,odometer,gallons,date').eq('vehicle_id', vid));
  const isNew = fid === 'new';
  const r = isNew ? { date: today(), odometer: '' } : await q(sb.from('fuel_logs').select('*').eq('id', fid).single());
  if (!isNew && !canEditEntry(car, r)) return viewReadOnly(car, 'Fill up', `${fmtDate(r.date)} · ${miles(r.odometer)} · ${r.gallons} gal`, r.total_cost, r.notes);
  if (isNew && !canAdd(car)) { location.hash = `#/v/${vid}`; return; }
  const others = fills.filter((x) => x.id !== fid);
  page(`${titleRow(`Fill up · ${esc(vName(car))}`, isNew ? `#/v/${vid}/log` : `#/v/${vid}/history`)}
    <form id="f" novalidate>
      <label>Odometer<input name="odo" inputmode="numeric" value="${r.odometer ?? ''}" placeholder="${car.current_mileage ?? ''}" required></label>
      ${lowerWarn(car)}
      <label>Gallons<input name="gal" inputmode="decimal" value="${r.gallons ?? ''}" required></label>
      <label>Price per gallon ($)<input name="ppg" inputmode="decimal" value="${r.price_per_gallon ?? ''}"></label>
      <div class="card mpgbox" aria-live="polite"><div><b class="ok" id="mpg">—</b><span class="small muted" id="mpgl">MPG this tank</span></div><div><b id="tot">$0.00</b><span class="small muted">total</span></div></div>
      <details class="more" ${isNew ? '' : 'open'}><summary>Date and notes</summary><div>
        <label>Date<input name="date" type="date" max="${today()}" value="${esc(r.date)}"></label>
        <label>Notes<input name="notes" value="${esc(r.notes)}"></label></div></details>
      <button class="btn primary">${isNew ? 'Save fill up' : 'Save changes'}</button></form>
    ${isNew ? '' : '<button class="btn danger" id="del">Delete this fill up</button>'}`, isNew ? 'log' : 'history');
  const f = $('#f');
  wireLowerWarn(f.odo, car);
  const calc = () => {
    const odo = int(f.odo.value), gal = num(f.gal.value), ppg = num(f.ppg.value);
    const m = odo != null && gal ? mpgFor(odo, gal, others) : null;
    $('#mpg').textContent = m == null ? '—' : m;
    $('#mpgl').textContent = m == null && !others.some((x) => x.odometer < (odo ?? Infinity)) ? 'First fill up: MPG shows next time' : 'MPG this tank';
    $('#tot').textContent = money(gal && ppg ? Math.round(gal * ppg * 100) / 100 : 0);
  };
  f.oninput = calc; calc();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const odo = int(f.odo.value), gal = num(f.gal.value), ppg = num(f.ppg.value);
    if (odo == null || !gal) return showError(f, 'Enter the odometer and the gallons.');
    const row = { date: f.date.value || today(), odometer: odo, gallons: gal, price_per_gallon: ppg, total_cost: ppg ? Math.round(gal * ppg * 100) / 100 : null, notes: f.notes.value.trim() || null };
    await busy(f.querySelector('button.primary'), async () => {
      try {
        if (isNew) {
          const saved = await q(sb.from('fuel_logs').insert({ ...row, vehicle_id: vid }).select().single());
          await refreshCar(vid);
          location.hash = `#/v/${vid}`;
          const m = mpgFor(odo, gal, others);
          toast(`Fill up saved${m ? ` · ${m} MPG` : ''}`, { action: 'Undo', onAction: () => undoEntry('fuel_logs', saved) });
        } else {
          await q(sb.from('fuel_logs').update(row).eq('id', fid));
          await refreshCar(vid); toast('Saved'); location.hash = `#/v/${vid}/history`;
        }
      } catch (err) { showError(f, err); }
    });
  };
  $('#del') && ($('#del').onclick = () => deleteEntry('fuel_logs', r, car));
}

// ---------- odometer ----------
export async function viewOdometer(vid) {
  const car = await getCar(vid);
  page(`${titleRow(`Odometer · ${esc(vName(car))}`, `#/v/${vid}/log`)}
    <form id="f" novalidate><label>Current miles<input name="odo" inputmode="numeric" value="${car.current_mileage ?? ''}" required></label>${lowerWarn(car)}
    <p class="hint">Fill ups and services update this for you.</p><button class="btn primary">Save</button></form>`, 'log');
  const f = $('#f'); wireLowerWarn(f.odo, car);
  f.onsubmit = async (e) => {
    e.preventDefault();
    const n = int(f.odo.value); if (n == null) return showError(f, 'Enter the miles.');
    await busy(f.querySelector('button'), async () => {
      try { await q(sb.from('vehicles').update({ current_mileage: n, mileage_updated_at: new Date().toISOString() }).eq('id', vid)); await refreshCar(vid); toast('Odometer updated'); location.hash = `#/v/${vid}`; } catch (err) { showError(f, err); }
    });
  };
}

// ---------- tires ----------
export const DEFAULT_PSI = 35;
export async function viewTires(vid) {
  const car = await getCar(vid);
  const t = tireInfo(car), manage = canManage(car);
  const saved = car.psi_front != null;
  const f = saved ? car.psi_front : DEFAULT_PSI, r = saved ? car.psi_rear ?? car.psi_front : DEFAULT_PSI;
  page(`${titleRow(`Tires · ${esc(vName(car))}`, `#/v/${vid}`)}
    <div class="card stack" style="gap:8px"><div class="between"><b>Tire life</b>${t ? `<span class="${t.status}" style="font-weight:800">${t.left == null ? '' : t.left < 0 ? 'Past rated life' : fmtNum(t.left) + ' mi left'}</span>` : '<span class="unknown" style="font-weight:800">Not set</span>'}</div>
      ${t ? `<span class="bar" aria-hidden="true"><span class="${t.status}" style="width:${Math.round(t.used * 100)}%"></span></span>
      <div class="small muted">${fmtNum(car.tire_rated_miles)} mile tires put on at ${fmtNum(car.tire_installed_miles)}. Due at ${fmtNum(t.dueAt)}.</div>` : '<div class="small muted">Enter when the tires went on and their rated life (on the receipt or the tire maker\'s site).</div>'}</div>
    ${manage ? `<form id="tl" novalidate><div class="grid2"><label>Installed at (mi)<input name="at" inputmode="numeric" value="${car.tire_installed_miles ?? ''}"></label>
      <label>Rated life (mi)<input name="life" inputmode="numeric" value="${car.tire_rated_miles ?? ''}" placeholder="e.g. 60000"></label></div><button class="btn">Save tire life</button></form>` : ''}
    <div class="grid2"><div class="stat"><span>Front</span><b>${f}</b><span>PSI</span></div><div class="stat"><span>Rear</span><b>${r}</b><span>PSI</span></div></div>
    <p class="${saved ? 'hint' : 'warnline'}">${saved ? 'From your door sticker.' : `Default only (${DEFAULT_PSI} PSI is typical). Check your door sticker${manage ? ' or scan it' : ''}.`}</p>
    ${manage ? `<a class="btn primary" href="#/v/${vid}/scan/sticker">Scan door sticker ${premiumTag}</a>
      <form id="pf" novalidate><div class="grid2"><label>Front PSI<input name="pf" inputmode="numeric" value="${car.psi_front ?? ''}" placeholder="${DEFAULT_PSI}"></label>
      <label>Rear PSI<input name="pr" inputmode="numeric" value="${car.psi_rear ?? ''}" placeholder="${DEFAULT_PSI}"></label></div><button class="btn">Save pressures</button></form>` : ''}
    ${canAdd(car) ? '<button class="btn" id="rot">Log rotation today</button>' : ''}`, 'log');
  const save = (form, row, msg) => busy(form.querySelector('button'), async () => {
    try { await q(sb.from('vehicles').update(row).eq('id', vid)); await refreshCar(vid); toast(msg); viewTires(vid); } catch (err) { showError(form, err); }
  });
  const tl = $('#tl');
  tl && (tl.onsubmit = (e) => {
    e.preventDefault();
    const at = int(tl.at.value), life = int(tl.life.value);
    if (at == null || !life) return showError(tl, 'Enter both numbers.');
    save(tl, { tire_installed_miles: at, tire_rated_miles: life }, 'Tire life saved');
  });
  const pf = $('#pf');
  pf && (pf.onsubmit = (e) => {
    e.preventDefault();
    const a = num(pf.pf.value), b = num(pf.pr.value) ?? a;
    if (!a || a < 10 || a > 99 || b < 10 || b > 99) return showError(pf, 'Enter pressures between 10 and 99 PSI.');
    save(pf, { psi_front: a, psi_rear: b }, 'Pressures saved');
  });
  $('#rot') && ($('#rot').onclick = (e) => busy(e.target, async () => {
    try {
      const items = await loadItems(vid);
      const rot = items.find((i) => /rotat/i.test(i.name));
      await logService(car, { title: 'Tire rotation', schedule_item_ids: rot ? [rot.id] : [], date: today(), mileage: car.current_mileage }, 'Tire rotation logged');
    } catch (err) { toast(friendly(err), { ms: 6000 }); }
  }));
}

// ---------- factory warranty ----------
export async function viewWarranty(vid) {
  const car = await getCar(vid);
  const manage = canManage(car);
  const w = warrantyInfo(car);
  page(`${titleRow('Factory warranty', `#/v/${vid}`)}
    <div class="card ${w && w.status !== 'ok' ? w.status : ''}" style="font-size:14px">${esc(warrantyLine(car, w))}</div>
    ${manage ? `<form id="f" novalidate>
      <label>Ends (month and year)<input name="end" type="month" value="${car.warranty_end ? car.warranty_end.slice(0, 7) : ''}"></label>
      <label>Mileage limit<input name="mi" inputmode="numeric" value="${car.warranty_miles ?? ''}" placeholder="e.g. 60000"></label>
      <button class="btn primary">Save warranty</button></form>` : ''}
    <p class="hint">Enter the terms from your warranty booklet. We warn you 90 days or 3,000 miles before it ends.</p>`);
  const f = $('#f');
  f && (f.onsubmit = async (e) => {
    e.preventDefault();
    // A warranty "ending March 2030" runs to the end of that month.
    let end = null;
    if (f.end.value) { const [y, m] = f.end.value.split('-').map(Number); const last = new Date(y, m, 0).getDate(); end = `${f.end.value}-${String(last).padStart(2, '0')}`; }
    await busy(f.querySelector('button'), async () => {
      try { await q(sb.from('vehicles').update({ warranty_end: end, warranty_miles: int(f.mi.value) }).eq('id', vid)); await refreshCar(vid); toast('Warranty saved'); location.hash = `#/v/${vid}`; } catch (err) { showError(f, err); }
    });
  });
}

export { currentCar };

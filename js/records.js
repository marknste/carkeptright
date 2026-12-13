// History (search, edit, delete), costs and MPG, resale report, parts and purchases.
import {
  sb, S, esc, $, q, today, miles, money, fmtDate, fmtShort, fmtNum, num, int, vName, vFull, cap, toast, friendly, showError, busy,
  page, titleRow, getCar, setCurrent, canAdd, canEditEntry, isPremium, isOwner, uploadPhotos, signed, thumbsHtml, APP_URL,
} from './core.js';
import { mpgByFill, avgMpg } from './schedule.js';
import { deleteEntry, viewReadOnly } from './car.js';
import { makePdf } from './pdf.js';

async function loadEntries(vid) {
  const [services, fuel, purchases] = await Promise.all([
    q(sb.from('services').select('*').eq('vehicle_id', vid)),
    q(sb.from('fuel_logs').select('*').eq('vehicle_id', vid)),
    q(sb.from('purchases').select('*').eq('vehicle_id', vid)),
  ]);
  return { services, fuel, purchases };
}

// One list of everything logged on the car, newest first.
function entriesOf({ services, fuel, purchases }) {
  const mpg = mpgByFill(fuel);
  const list = [
    ...services.map((s) => ({ table: 'services', row: s, date: s.date, odo: s.mileage, title: s.title, cost: s.cost, href: `service/${s.id}`,
      sub: [fmtShort(s.date), s.mileage ? miles(s.mileage) : '', s.shop].filter(Boolean).join(' · '), text: [s.title, s.shop, s.notes].join(' ') })),
    ...fuel.map((f) => ({ table: 'fuel_logs', row: f, date: f.date, odo: f.odometer, title: `Fill up${mpg.get(f.id) ? ` · ${mpg.get(f.id)} MPG` : ''}`, cost: f.total_cost, href: `fuel/${f.id}`,
      sub: [fmtShort(f.date), miles(f.odometer), `${Number(f.gallons)} gal`].join(' · '), text: ['fill up gas fuel', f.notes].join(' ') })),
    ...purchases.map((p) => ({ table: 'purchases', row: p, date: p.date, odo: p.mileage, title: p.description, cost: p.cost, href: `purchase/${p.id}`,
      sub: [cap(p.category), fmtShort(p.date), p.vendor].filter(Boolean).join(' · '), text: [p.description, p.category, p.brand, p.vendor, p.warranty_notes].join(' ') })),
  ];
  return list.sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.odo ?? 0) - (a.odo ?? 0));
}

// ---------- history ----------
export async function viewHistory(vid, params) {
  const car = await getCar(vid);
  setCurrent(car.id);
  const all = entriesOf(await loadEntries(vid));
  const term = params?.get('q') || '';
  page(`<h1>History · ${esc(vName(car))}</h1>
    ${all.length ? `<input class="search" id="q" type="search" placeholder="Search, e.g. oil" aria-label="Search history" value="${esc(term)}">` : ''}
    <div id="list" class="stack"></div>
    ${all.length ? `<p class="small muted center" id="count"></p>` : ''}`, 'history');
  const draw = () => {
    const t = ($('#q')?.value || '').trim().toLowerCase();
    const shown = t ? all.filter((e) => (e.title + ' ' + e.text).toLowerCase().includes(t)) : all;
    $('#list').innerHTML = shown.map((e, i) => `<div class="card entry"><a class="body" href="#/v/${vid}/${e.href}"><b>${esc(e.title)}</b><span class="sub">${esc(e.sub)}</span></a>
      ${e.cost != null ? `<span class="cost">${money(e.cost)}</span>` : ''}
      ${canEditEntry(car, e.row) ? `<button class="iconbtn x" data-i="${all.indexOf(e)}" aria-label="Delete ${esc(e.title)}">×</button>` : ''}</div>`).join('')
      || (all.length ? `<div class="card muted">Nothing matches "${esc(t)}".</div>`
        : `<div class="card stack"><p class="muted">Nothing logged yet.${isPremium(car) ? ' Scan your last receipt to start.' : ''}</p>${canAdd(car) ? `<a class="btn primary" href="#/v/${vid}/log">Log something</a>` : ''}</div>`);
    if ($('#count')) $('#count').textContent = `${shown.length} of ${all.length} entries`;
  };
  draw();
  $('#q') && ($('#q').oninput = draw);
  $('#list').onclick = (ev) => {
    const b = ev.target.closest('button[data-i]'); if (!b) return;
    const e = all[Number(b.dataset.i)];
    deleteEntry(e.table, e.row, car);
  };
}

// ---------- costs ----------
export async function viewCosts(vid) {
  const car = await getCar(vid);
  setCurrent(car.id);
  const { services, fuel, purchases } = await loadEntries(vid);
  const sum = (arr, k) => arr.reduce((a, r) => a + Number(r[k] || 0), 0);
  const sv = sum(services, 'cost'), fu = sum(fuel, 'total_cost'), pu = sum(purchases, 'cost');
  const total = sv + fu + pu;
  const year = String(new Date().getFullYear());
  const yr = sum(services.filter((r) => r.date.startsWith(year)), 'cost') + sum(fuel.filter((r) => r.date.startsWith(year)), 'total_cost') + sum(purchases.filter((r) => r.date.startsWith(year)), 'cost');
  const avg = avgMpg(fuel);
  const mpg = mpgByFill(fuel);
  const last6 = [...fuel].sort((a, b) => a.odometer - b.odometer).filter((f) => mpg.get(f.id)).slice(-6);
  const max = Math.max(...last6.map((f) => mpg.get(f.id)), 1);
  const round = (n) => money(n).replace(/\.00$/, '');
  page(`<h1>Costs · ${esc(vName(car))}</h1>
    <div class="stat2"><div class="stat"><b id="total">${round(total)}</b><span>logged spend</span></div>
      <div class="stat"><b>${avg ?? '—'}</b><span>${avg ? 'avg MPG' : 'avg MPG (needs 2 fill ups)'}</span></div></div>
    <div class="card"><h2 style="margin:0">MPG, last ${last6.length || 6} tanks</h2>
      ${last6.length ? `<div class="bars" role="img" aria-label="MPG for the last ${last6.length} tanks: ${last6.map((f) => mpg.get(f.id)).join(', ')}">${last6.map((f) => `<div><span>${mpg.get(f.id)}</span><i style="height:${Math.round((mpg.get(f.id) / max) * 100)}%"></i></div>`).join('')}</div>`
      : '<p class="small muted" style="margin-top:8px">Log two fill ups to see MPG.</p>'}</div>
    <div class="card breakdown"><div><span>Service</span><b>${money(sv)}</b></div><div><span>Fuel</span><b>${money(fu)}</b></div><div><span>Parts and purchases</span><b>${money(pu)}</b></div>
      <div style="border-top:1px solid var(--line);padding-top:8px"><span>This year (${year})</span><b>${money(yr)}</b></div></div>
    <p class="hint center">${services.length + fuel.length + purchases.length} entries. Totals are the sum of every entry in History.</p>`, 'costs');
}

// ---------- resale report ----------
export async function viewReport(vid) {
  const car = await getCar(vid);
  const data = await loadEntries(vid);
  // Buyers care about service and parts, with the year; fill ups only clutter the preview.
  const list = entriesOf(data).filter((e) => e.table !== 'fuel_logs');
  const links = isOwner(car) ? await q(sb.from('share_links').select('*').eq('vehicle_id', vid).eq('revoked', false).order('created_at', { ascending: false }).limit(1)) : [];
  const link = links[0];
  const url = link ? `${APP_URL}#/share/${link.token}` : '';
  const premium = isPremium(car);
  page(`${titleRow('Resale report', `#/v/${vid}`)}
    <div class="paper"><div class="kicker">CARKEPTRIGHT HISTORY</div><h2>${esc(vFull(car))}</h2><div style="font-size:14px;margin-bottom:8px">${miles(car.current_mileage)}</div>
      ${list.slice(0, 6).map((e) => `<div class="line"><b>${esc(e.title)}</b><div>${esc([fmtDate(e.date), e.odo ? miles(e.odo) : '', e.row.shop || e.row.vendor].filter(Boolean).join(' · '))}</div></div>`).join('') || '<div class="line">Nothing logged yet.</div>'}
      ${list.length > 6 ? `<div class="line"><div>and ${list.length - 6} more in the full report</div></div>` : ''}</div>
    ${isOwner(car) ? (premium ? (link ? `<div class="linkbox" id="lnk">${esc(url)}</div>
        <button class="btn primary" id="copy">Share buyer link</button><a class="btn" href="${esc(url)}" target="_blank" rel="noopener">Preview what buyers see</a>`
      : '<button class="btn primary" id="mk">Share buyer link</button>')
      : '<p class="banner info">Buyer links are part of Premium. <a href="#/account">See Premium</a></p>') : ''}
    <button class="btn ${isOwner(car) && premium ? '' : 'primary'}" id="pdf">Download PDF report</button>
    ${link ? '<button class="linkbtn" id="revoke" style="color:var(--bad)">Turn off the buyer link</button>' : ''}
    <p class="hint">Buyers see the full history with receipt photos. Your name and email are never shown, and the VIN is partly hidden.</p>`);
  $('#pdf').onclick = (e) => busy(e.target, async () => {
    try {
      const schedule = await q(sb.from('schedule_items').select('*').eq('vehicle_id', vid).order('sort'));
      await makePdf({ vehicle: car, services: [...data.services].sort((a, b) => b.date.localeCompare(a.date)), purchases: data.purchases, schedule }, !premium);
    } catch (err) { toast(friendly(err), { ms: 6000 }); }
  });
  const share = async (text) => {
    try { if (navigator.share) await navigator.share({ title: `${vFull(car)} service history`, url: text }); else { await navigator.clipboard.writeText(text); toast('Link copied'); } }
    catch { try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch {} }
  };
  $('#mk') && ($('#mk').onclick = (e) => busy(e.target, async () => {
    try { const l = await q(sb.from('share_links').insert({ vehicle_id: vid }).select().single()); await share(`${APP_URL}#/share/${l.token}`); viewReport(vid); } catch (err) { toast(friendly(err), { ms: 6000 }); }
  }));
  $('#copy') && ($('#copy').onclick = () => share(url));
  $('#revoke') && ($('#revoke').onclick = async () => {
    if (!confirm('Turn off this link? Anyone who has it will no longer see the report.')) return;
    try { await q(sb.from('share_links').update({ revoked: true }).eq('vehicle_id', vid)); toast('Link turned off'); viewReport(vid); } catch (err) { toast(friendly(err)); }
  });
}

// ---------- parts and purchases (receipts and warranties) ----------
const CATS = ['tires', 'battery', 'brakes', 'wipers', 'parts', 'accessories', 'other'];
export function warrantyStatus(p) {
  if (!p.warranty_expires) return '';
  const days = Math.round((new Date(p.warranty_expires + 'T12:00:00') - Date.now()) / 864e5);
  if (days < 0) return '<span class="overdue">Warranty ended</span>';
  if (days <= 30) return `<span class="soon">Warranty ends in ${days} days</span>`;
  return `<span class="ok">Warranty until ${fmtDate(p.warranty_expires)}</span>`;
}
export async function viewPurchase(vid, pid) {
  const car = await getCar(vid);
  const isNew = pid === 'new';
  const p = isNew ? { category: 'tires', date: today(), mileage: car.current_mileage, receipt_paths: [] } : await q(sb.from('purchases').select('*').eq('id', pid).single());
  if (isNew ? !canAdd(car) : !canEditEntry(car, p)) return viewReadOnly(car, p.description, `${cap(p.category)} · ${fmtDate(p.date)}${p.vendor ? ' · ' + p.vendor : ''}`, p.cost, p.warranty_notes, p.receipt_paths);
  let keep = [...p.receipt_paths];
  const existing = await signed(keep);
  page(`${titleRow(isNew ? 'Part or purchase' : 'Edit purchase', isNew ? `#/v/${vid}/log` : `#/v/${vid}/history`)}
    <form id="f" novalidate>
      <label>What did you buy?<input name="description" value="${esc(p.description)}" placeholder="e.g. 4 all season tires" required></label>
      <div class="grid2"><label>Type<select name="category">${CATS.map((c) => `<option value="${c}" ${p.category === c ? 'selected' : ''}>${cap(c)}</option>`).join('')}</select></label>
        <label>Cost ($)<input name="cost" inputmode="decimal" value="${p.cost ?? ''}"></label></div>
      <div class="grid2"><label>Date<input name="date" type="date" max="${today()}" value="${esc(p.date)}"></label>
        <label>Odometer<input name="mileage" inputmode="numeric" value="${p.mileage ?? ''}"></label></div>
      <div class="grid2"><label>Brand and model<input name="brand" value="${esc(p.brand)}"></label><label>Where from<input name="vendor" value="${esc(p.vendor)}"></label></div>
      <details class="more" ${p.warranty_expires || existing.length ? 'open' : ''}><summary>Warranty and receipt photos</summary><div>
        <div class="grid2"><label>Warranty ends<input name="we" type="date" value="${esc(p.warranty_expires)}"></label>
          <label>Warranty miles<input name="wm" inputmode="numeric" value="${p.warranty_miles ?? ''}"></label></div>
        <label>Warranty details<textarea name="wn" placeholder="e.g. Road hazard included">${esc(p.warranty_notes)}</textarea></label>
        <div id="existing">${existing.length ? thumbsHtml(existing, true) : ''}</div>
        <label>Receipt photos<input name="photos" type="file" accept="image/*,application/pdf" multiple></label></div></details>
      <button class="btn primary">${isNew ? 'Save purchase' : 'Save changes'}</button></form>
    ${isNew ? '' : '<button class="btn danger" id="del">Delete this purchase</button>'}
    ${isPremium(car) ? '' : '<p class="hint">Free plan: 3 purchase records and 10 receipt photos. Premium has no limit.</p>'}`, isNew ? 'log' : 'history');
  const f = $('#f');
  const removed = [];
  $('#existing').onclick = (e) => { const x = e.target.dataset?.remove; if (!x) return; keep = keep.filter((y) => y !== x); removed.push(x); e.target.parentElement.remove(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (!f.description.value.trim() || !f.date.value) return showError(f, 'Say what you bought and the date.');
    await busy(f.querySelector('button.primary'), async () => {
      let added = [];
      try {
        added = await uploadPhotos(car, [...f.photos.files]);
        const row = { category: f.category.value, description: f.description.value.trim(), brand: f.brand.value.trim() || null, date: f.date.value, mileage: int(f.mileage.value), cost: num(f.cost.value),
          vendor: f.vendor.value.trim() || null, warranty_expires: f.we.value || null, warranty_miles: int(f.wm.value), warranty_notes: f.wn.value.trim() || null, receipt_paths: [...keep, ...added] };
        if (isNew) await q(sb.from('purchases').insert({ ...row, vehicle_id: vid }));
        else await q(sb.from('purchases').update(row).eq('id', pid));
        if (removed.length) await sb.storage.from('receipts').remove(removed);
        toast('Purchase saved'); location.hash = `#/v/${vid}/history`;
      } catch (err) { if (added.length) sb.storage.from('receipts').remove(added); showError(f, err); }
    });
  };
  $('#del') && ($('#del').onclick = () => deleteEntry('purchases', p, car));
}

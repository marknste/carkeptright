// AI scans (Premium): receipt, door sticker, owner's manual page.
// The server function reads the photo; nothing saves until the person checks the fields and confirms.
import { sb, esc, $, q, today, miles, num, int, vName, toast, friendly, showError, busy, page, titleRow, premiumTag,
  getCar, refreshCar, canAdd, canManage, isPremium, compress, callFn } from './core.js';
import { loadItems, logService } from './car.js';

const TITLES = { receipt: 'Scan receipt', sticker: 'Scan door sticker', manual: "Owner's manual" };
const HELP = {
  receipt: 'Fit the whole receipt inside the frame, flat and in good light.',
  sticker: 'Photograph the tire sticker on the driver\'s door jamb.',
  manual: 'Photograph the maintenance page. Check what was found before saving.',
};
const BACK = { receipt: 'log', sticker: 'tires', manual: '' };

export async function viewScan(vid, kind) {
  const car = await getCar(vid);
  const back = `#/v/${vid}${BACK[kind] ? '/' + BACK[kind] : ''}`;
  const allowed = kind === 'receipt' ? canAdd(car) : canManage(car);
  const typeIt = kind === 'receipt' ? `#/v/${vid}/service/new` : kind === 'sticker' ? `#/v/${vid}/tires` : `#/v/${vid}`;
  if (!allowed) { location.hash = back; return; }
  if (!isPremium(car)) {
    page(`${titleRow(TITLES[kind], back)}<div class="card stack">${premiumTag}<p>AI scanning is part of Premium. It reads receipts, the door sticker and your owner's manual so you type less.</p></div>
      <a class="btn primary" href="#/account">See Premium</a><a class="btn" href="${typeIt}">Type it in instead</a>`);
    return;
  }
  let file = null;
  const start = () => {
    page(`${titleRow(TITLES[kind], back)}<p class="small muted"><span class="tag">PREMIUM · AI</span> ${HELP[kind]}</p>
      <label class="shot" for="cam" id="shot">Tap to take a photo</label>
      <input id="cam" type="file" accept="image/*" capture="environment" hidden>
      <button class="btn primary" id="go">Take photo</button>
      <a class="btn" href="${typeIt}">Type it in instead</a>`, kind === 'receipt' ? 'log' : undefined);
    const cam = $('#cam');
    $('#go').onclick = () => cam.click();
    cam.onchange = () => { file = cam.files[0]; if (file) read(); };
  };
  const read = async () => {
    const url = URL.createObjectURL(file);
    page(`${titleRow(TITLES[kind], back)}<div class="shot"><img src="${url}" alt="Your photo"></div><p class="center muted" role="status">Reading your photo…</p>`);
    try {
      const small = await compress(file, 1568);
      const image = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(small); });
      const out = await callFn('ai-scan', { vehicle_id: vid, kind, image, media_type: small.type || 'image/jpeg' });
      if (out.unreadable) return fail();
      review(out.fields, url, small);
    } catch (err) { fail(friendly(err)); }
  };
  const fail = (msg) => {
    page(`${titleRow(TITLES[kind], back)}
      <div class="banner"><b>${msg ? 'That did not work.' : "We couldn't read that photo."}</b>${esc(msg || (kind === 'receipt' ? 'Lay the receipt flat in good light.' : 'Get closer and use good light.'))} Nothing was saved.</div>
      <button class="btn primary" id="again">Retake photo</button><a class="btn" href="${typeIt}">Type it in instead</a>`);
    $('#again').onclick = start;
  };
  const unsureCls = (f, k) => ((f.unsure || []).includes(k) ? 'unsure' : '');
  const review = async (f, url, small) => {
    if (kind === 'receipt') {
      const items = await loadItems(vid);
      page(`${titleRow(TITLES[kind], back)}<p class="small muted">Read by AI. Check before saving. Fields with a yellow edge need a look.</p>
        <form id="f" novalidate>
          <label>Shop<input name="shop" class="${unsureCls(f, 'shop')}" value="${esc(f.shop)}"></label>
          <div class="grid2"><label>Date<input name="date" type="date" max="${today()}" class="${unsureCls(f, 'date')}" value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(f.date || '') ? f.date : today())}"></label>
            <label>Total ($)<input name="cost" inputmode="decimal" class="${unsureCls(f, 'total')}" value="${f.total ?? ''}"></label></div>
          <label>Odometer (please confirm)<input name="mileage" inputmode="numeric" class="unsure" value="${f.odometer ?? car.current_mileage ?? ''}"></label>
          <fieldset class="picks" style="border:0;padding:0;margin:0"><legend class="small muted" style="font-weight:700;margin-bottom:6px">Work found</legend>
            ${items.map((i) => `<label><input type="checkbox" name="it" value="${i.id}" ${(f.work || []).includes(i.name) ? 'checked' : ''}><span>${esc(i.name)}</span></label>`).join('')}</fieldset>
          <label>Other work<input name="title" value="${esc(f.other_work)}"></label>
          <button class="btn primary">Save to this car</button></form>
        <button class="btn" id="again">Retake</button>`, 'log');
      $('#again').onclick = start;
      const fm = $('#f');
      fm.onsubmit = async (e) => {
        e.preventDefault();
        const ids = [...fm.querySelectorAll('input[name=it]:checked')].map((x) => x.value);
        const title = [...items.filter((i) => ids.includes(i.id)).map((i) => i.name), fm.title.value.trim()].filter(Boolean).join(', ');
        if (!title) return showError(fm, 'Tap the work that was done, or type it.');
        await busy(fm.querySelector('button.primary'), async () => {
          let photo = [];
          try {
            const path = `${car.user_id}/${car.id}/${crypto.randomUUID()}.jpg`;
            const { error } = await sb.storage.from('receipts').upload(path, small, { contentType: 'image/jpeg' });
            if (error) throw error;
            photo = [path];
            await logService(car, { title, schedule_item_ids: ids, date: fm.date.value || today(), mileage: int(fm.mileage.value), shop: fm.shop.value.trim() || null, cost: num(fm.cost.value), receipt_paths: photo, notes: 'Scanned receipt' }, 'Receipt saved', photo);
          } catch (err) { if (photo.length) sb.storage.from('receipts').remove(photo); showError(fm, err); }
        });
      };
    } else if (kind === 'sticker') {
      page(`${titleRow(TITLES[kind], back)}<p class="small muted">Read by AI. Check before saving.</p>
        <form id="f" novalidate><div class="grid2"><label>Front PSI<input name="pf" inputmode="numeric" class="${unsureCls(f, 'psi_front')}" value="${f.psi_front ?? ''}"></label>
          <label>Rear PSI<input name="pr" inputmode="numeric" class="${unsureCls(f, 'psi_rear')}" value="${f.psi_rear ?? ''}"></label></div>
          <button class="btn primary">Save pressures</button></form><button class="btn" id="again">Retake</button>`);
      $('#again').onclick = start;
      const fm = $('#f');
      fm.onsubmit = async (e) => {
        e.preventDefault();
        const a = num(fm.pf.value), b = num(fm.pr.value) ?? a;
        if (!a || a < 10 || a > 99 || b < 10 || b > 99) return showError(fm, 'Enter pressures between 10 and 99 PSI.');
        await busy(fm.querySelector('button'), async () => {
          try { await q(sb.from('vehicles').update({ psi_front: a, psi_rear: b }).eq('id', vid)); await refreshCar(vid); toast('Pressures saved'); location.hash = `#/v/${vid}/tires`; } catch (err) { showError(fm, err); }
        });
      };
    } else {
      const items = await loadItems(vid);
      const rows = f.items || [];
      if (!rows.length) return fail('No maintenance intervals were found on that page.');
      page(`${titleRow(TITLES[kind], back)}<p class="small muted"><span class="tag">PREMIUM · AI</span> Check what was found. Checked rows become your own targets.</p>
        <div class="shot" style="min-height:0"><img src="${url}" alt="Your photo" style="max-height:160px"></div>
        <form id="f" novalidate>${rows.map((r, n) => `<label class="found"><span>${esc(r.match || r.name)}${r.match ? '' : ' <span class="tiny muted">(new item)</span>'}</span>
          <span class="row"><span>${[r.miles ? miles(r.miles) : '', r.months ? r.months + ' mo' : ''].filter(Boolean).join(' or ')}</span><input type="checkbox" name="r" value="${n}" ${r.match ? 'checked' : ''}></span></label>`).join('')}
          <button class="btn primary">Use checked intervals</button></form><button class="btn" id="again">Retake</button>`);
      $('#again').onclick = start;
      const fm = $('#f');
      fm.onsubmit = async (e) => {
        e.preventDefault();
        const picked = [...fm.querySelectorAll('input[name=r]:checked')].map((x) => rows[Number(x.value)]);
        if (!picked.length) return showError(fm, 'Check at least one row.');
        await busy(fm.querySelector('button'), async () => {
          try {
            for (const r of picked) {
              const it = items.find((i) => i.name === r.match);
              if (it) await q(sb.from('schedule_items').update({ custom_miles: r.miles, custom_months: r.months }).eq('id', it.id));
              else await q(sb.from('schedule_items').insert({ vehicle_id: vid, name: r.name, interval_miles: r.miles, interval_months: r.months, sort: 99 }));
            }
            toast(`${picked.length} interval${picked.length > 1 ? 's' : ''} saved as your targets`); location.hash = `#/v/${vid}`;
          } catch (err) { showError(fm, err); }
        });
      };
    }
  };
  start();
}

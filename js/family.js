// Family access: the owner picks None, View, Add or Manage for each person on each of their cars.
// The database enforces it (see supabase/migrations/002_redesign.sql); this screen only sets it.
import { sb, S, esc, $, q, vFull, toast, friendly, showError, busy, page, myPlan, APP_URL, loadCars } from './core.js';

const LEVELS = [['none', 'None'], ['view', 'View'], ['add', 'Add'], ['manage', 'Manage']];
let extra = []; // people added on this screen who have no access yet

export async function viewFamily(params) {
  await loadCars();
  const owned = S.cars.filter((c) => c.level === 'owner');
  if (!owned.length) { location.hash = '#/'; return; }
  const rows = await q(sb.from('vehicle_access').select('*').in('vehicle_id', owned.map((c) => c.id)).order('created_at'));
  const people = [...new Set([...rows.map((r) => r.email), ...extra])];
  const premium = myPlan() !== 'free';
  const who = params.get('p') && people.includes(params.get('p')) ? params.get('p') : people[0];
  const adding = params.get('add') === '1' || !people.length;
  const level = (vid) => rows.find((r) => r.vehicle_id === vid && r.email === who)?.level || 'none';
  page(`<h1>Family access</h1>
    ${people.length ? `<div class="chips">${people.map((p) => `<a class="chip ${p === who && !adding ? 'on' : ''}" href="#/family?p=${encodeURIComponent(p)}">${esc(p.split('@')[0])}</a>`).join('')}
      <a class="chip add" href="#/family?add=1">+ Person</a></div>` : ''}
    ${adding ? `<form id="af" class="card" novalidate><b>Add a family member</b>
      <label>Their email<input name="email" type="email" autocomplete="off" placeholder="name@example.com" required></label>
      <p class="hint">They sign in to CarKeptRight with this email. If they do not have an account yet, they create one with it. They use your plan and do not pay.</p>
      <button class="btn primary" ${premium ? '' : 'disabled'}>Add person</button></form>`
    : `<p class="small muted">${esc(who)}</p>
      ${owned.map((c) => `<div class="card"><b>${esc(vFull(c))}</b><div class="seg" role="radiogroup" aria-label="Access to ${esc(vFull(c))}">
        ${LEVELS.map(([k, l]) => `<button type="button" role="radio" aria-checked="${level(c.id) === k}" class="${level(c.id) === k ? 'on' : ''}" data-car="${c.id}" data-level="${k}" ${premium ? '' : 'disabled'}>${l}</button>`).join('')}</div></div>`).join('')}
      <p class="small soft"><b>None</b> hidden. <b>View</b> look only. <b>Add</b> log fill ups and service. <b>Manage</b> change targets and car details. Only you can change access or delete a car.</p>
      <p class="hint">Send them this link to sign in: ${esc(APP_URL)}</p>
      <button class="linkbtn" id="rm" style="color:var(--bad)">Remove ${esc(who.split('@')[0])} from every car</button>`}
    <div class="card small"><span class="tag">PREMIUM</span> Family sharing and all AI scanning. Free covers one car with manual logging and reminders.
      ${premium ? '' : ' <a href="#/account">See Premium</a>'}</div>`, 'family');

  const af = $('#af');
  af && (af.onsubmit = (e) => {
    e.preventDefault();
    const email = af.email.value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return showError(af, 'Please enter a full email address.');
    if (email === S.session.user.email.toLowerCase()) return showError(af, 'That is your own email.');
    if (!extra.includes(email)) extra.push(email);
    location.hash = `#/family?p=${encodeURIComponent(email)}`;
  });
  app_onSeg(who);
  $('#rm') && ($('#rm').onclick = async () => {
    if (!confirm(`Remove ${who} from all your cars? Their past entries stay on the cars.`)) return;
    try { await q(sb.from('vehicle_access').delete().eq('email', who).in('vehicle_id', owned.map((c) => c.id))); extra = extra.filter((x) => x !== who); toast('Removed'); location.hash = '#/family'; }
    catch (err) { toast(friendly(err)); }
  });
}

function app_onSeg(who) {
  document.querySelectorAll('.seg button').forEach((b) => (b.onclick = async () => {
    const vid = b.dataset.car, lv = b.dataset.level;
    b.parentElement.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
    try {
      if (lv === 'none') await q(sb.from('vehicle_access').delete().eq('vehicle_id', vid).eq('email', who));
      else await q(sb.from('vehicle_access').upsert({ vehicle_id: vid, email: who, level: lv }, { onConflict: 'vehicle_id,email' }));
      toast('Saved');
    } catch (err) { toast(friendly(err), { ms: 6000 }); viewFamily(new URLSearchParams({ p: who })); }
  }));
}

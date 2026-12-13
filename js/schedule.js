// Factory-style maintenance schedules.
// There is no free public database of exact per-model factory schedules, so this uses the
// published intervals that most manufacturers follow, adjusted by brand, model year and fuel type.
// Every interval can be edited by the owner in the app.

const EURO = ['bmw', 'mercedes-benz', 'mercedes', 'audi', 'volkswagen', 'porsche', 'mini', 'volvo', 'jaguar', 'land rover'];
const TOYOTA = ['toyota', 'lexus'];

export function buildSchedule({ make = '', year, fuel_type = 'gas' }) {
  const m = make.toLowerCase();
  const y = Number(year) || new Date().getFullYear();
  const modern = y >= 2011;
  const euro = EURO.includes(m);
  const items = [];
  const add = (name, interval_miles, interval_months, notes) => items.push({ name, interval_miles, interval_months, notes });

  if (fuel_type === 'electric') {
    add('Tire rotation', 7500, 12);
    add('Cabin air filter', null, 24);
    add('Brake fluid check', null, 24, 'Replace if test shows moisture');
    add('Brake inspection', 15000, 12, 'EV brakes wear slowly but calipers can stick');
    add('Wiper blades', null, 12);
    add('12V battery check', null, 12);
    add('Coolant / battery cooling check', 50000, 48, 'Check your owner manual for exact interval');
    return items.map((x, i) => ({ ...x, sort: i }));
  }

  let oilMiles = modern ? 7500 : 5000, oilMonths = modern ? 12 : 6;
  if (TOYOTA.includes(m) && y >= 2018) oilMiles = 10000;
  if (euro && modern) oilMiles = 10000;
  if (fuel_type === 'diesel') { oilMiles = Math.min(oilMiles, 7500); }
  add('Oil and filter change', oilMiles, oilMonths, 'Use the oil type in your owner manual');
  add('Tire rotation', 7500, 12);
  add('Brake inspection', 15000, 12);
  add('Cabin air filter', 15000, 12);
  add('Engine air filter', 30000, 36);
  add('Brake fluid', euro ? null : 45000, euro ? 24 : 36);
  add('Coolant', modern ? 100000 : 30000, modern ? 120 : 36);
  if (fuel_type !== 'diesel') add('Spark plugs', modern ? 100000 : 30000, null);
  add('Transmission fluid', 60000, 60, 'Some "lifetime fluid" cars still benefit from a change');
  if (fuel_type === 'diesel') {
    add('Fuel filter', 20000, 24);
    add('DEF fluid top-up', 7500, null, 'Diesel exhaust fluid, if equipped');
  }
  if (fuel_type === 'hybrid') add('Hybrid battery cooling filter', 30000, 36, 'Check owner manual');
  add('Wiper blades', null, 12);
  add('Battery test', null, 12, 'Most batteries last 3 to 5 years');
  return items.map((x, i) => ({ ...x, sort: i }));
}

export const SOON_MILES = 500, SOON_DAYS = 30;
export const WARRANTY_DAYS = 90, WARRANTY_MILES = 3000;

function addMonths(d, m) { const x = new Date(d); x.setMonth(x.getMonth() + m); return x; }
const day = (s) => new Date(String(s).slice(0, 10) + 'T12:00:00');

// The interval actually used: the owner's own target if set, otherwise the standard one.
export function intervals(item) {
  const custom = item.custom_miles != null || item.custom_months != null;
  return {
    miles: custom ? item.custom_miles ?? null : item.interval_miles ?? null,
    months: custom ? item.custom_months ?? null : item.interval_months ?? null,
    custom,
  };
}

// Works out when an item is next due, counting from the last time it was done.
// status: 'overdue' (past either limit), 'soon' (within 500 mi or 30 days), 'ok',
// or 'unknown' when it has never been logged (we ask "Last done?" instead of guessing).
export function dueInfo(item, v, now = Date.now()) {
  const { miles: iMiles, months: iMonths, custom } = intervals(item);
  const neverLogged = !item.last_done_date && item.last_done_mileage == null;
  const odo = v.current_mileage ?? null;
  const dueDate = iMonths && item.last_done_date ? addMonths(day(item.last_done_date), iMonths) : null;
  const dueMiles = iMiles && item.last_done_mileage != null ? item.last_done_mileage + iMiles : null;
  const daysLeft = dueDate ? Math.round((dueDate - now) / 864e5) : null;
  const milesLeft = dueMiles != null && odo != null ? dueMiles - odo : null;
  const overdue = (daysLeft != null && daysLeft < 0) || (milesLeft != null && milesLeft < 0);
  const soon = !overdue && ((daysLeft != null && daysLeft <= SOON_DAYS) || (milesLeft != null && milesLeft <= SOON_MILES));
  const status = neverLogged ? 'unknown' : overdue ? 'overdue' : soon ? 'soon' : 'ok';
  // How far through the interval we are (0 to 1), by whichever limit is closer.
  let used = 0;
  if (milesLeft != null && iMiles) used = Math.max(used, 1 - milesLeft / iMiles);
  if (daysLeft != null && iMonths) used = Math.max(used, 1 - daysLeft / (iMonths * 30.44));
  used = Math.min(1, Math.max(0, used));
  return { status, dueDate, dueMiles, daysLeft, milesLeft, neverLogged, used, custom, iMiles, iMonths };
}

// Short status words for a due card, e.g. "Overdue", "Due soon", "6,800 mi left", "5 months left".
export function statusText(d) {
  if (d.status === 'unknown') return 'Last done?';
  if (d.status === 'overdue') return 'Overdue';
  if (d.status === 'soon') return 'Due soon';
  const byMiles = d.milesLeft != null ? d.milesLeft : Infinity;
  const byDays = d.daysLeft != null ? d.daysLeft : Infinity;
  // Compare roughly: 1,000 miles is about a month of typical driving.
  if (byMiles / 1000 <= byDays / 30) return `${byMiles.toLocaleString('en-US')} mi left`;
  const months = Math.round(byDays / 30.44);
  return months >= 2 ? `${months} months left` : `${byDays} days left`;
}

// Tire life: rated miles from the install point.
export function tireInfo(v) {
  if (v.tire_installed_miles == null || !v.tire_rated_miles) return null;
  const dueAt = v.tire_installed_miles + v.tire_rated_miles;
  const left = v.current_mileage != null ? dueAt - v.current_mileage : null;
  const used = left == null ? 0 : Math.min(1, Math.max(0, 1 - left / v.tire_rated_miles));
  return { dueAt, left, used, status: left == null ? 'ok' : left < 0 ? 'overdue' : left <= 3000 ? 'soon' : 'ok' };
}

// Factory warranty: warn 90 days or 3,000 miles before either limit.
export function warrantyInfo(v, now = Date.now()) {
  if (!v.warranty_end && !v.warranty_miles) return null;
  const daysLeft = v.warranty_end ? Math.round((day(v.warranty_end) - now) / 864e5) : null;
  const milesLeft = v.warranty_miles && v.current_mileage != null ? v.warranty_miles - v.current_mileage : null;
  const ended = (daysLeft != null && daysLeft < 0) || (milesLeft != null && milesLeft < 0);
  const soon = !ended && ((daysLeft != null && daysLeft <= WARRANTY_DAYS) || (milesLeft != null && milesLeft <= WARRANTY_MILES));
  return { daysLeft, milesLeft, status: ended ? 'ended' : soon ? 'soon' : 'ok' };
}

// MPG for each fill up: miles since the previous fill up divided by this fill's gallons.
// The first fill has no MPG. Returns a Map of fill id to MPG (rounded to one decimal).
export function mpgByFill(fills) {
  const sorted = [...fills].sort((a, b) => a.odometer - b.odometer || String(a.date).localeCompare(String(b.date)));
  const out = new Map();
  for (let i = 0; i < sorted.length; i++) {
    const f = sorted[i], prev = sorted[i - 1];
    out.set(f.id, prev && f.odometer > prev.odometer && Number(f.gallons) > 0 ? Math.round(((f.odometer - prev.odometer) / Number(f.gallons)) * 10) / 10 : null);
  }
  return out;
}
// MPG a new fill would get, given earlier fills.
export function mpgFor(odometer, gallons, fills) {
  const prev = fills.filter((f) => f.odometer < odometer).sort((a, b) => b.odometer - a.odometer)[0];
  if (!prev || !(gallons > 0)) return null;
  return Math.round(((odometer - prev.odometer) / gallons) * 10) / 10;
}
// Average MPG over every fill after the first: total miles / total gallons.
export function avgMpg(fills) {
  const s = [...fills].sort((a, b) => a.odometer - b.odometer);
  if (s.length < 2) return null;
  const miles = s[s.length - 1].odometer - s[0].odometer;
  const gallons = s.slice(1).reduce((a, f) => a + Number(f.gallons), 0);
  return gallons > 0 && miles > 0 ? Math.round((miles / gallons) * 10) / 10 : null;
}

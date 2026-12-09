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

function addMonths(d, m) { const x = new Date(d); x.setMonth(x.getMonth() + m); return x; }

// Works out when an item is next due, counting from the last time it was done
// (or from when you got the car if it has not been logged yet).
export function dueInfo(item, v) {
  const baseDate = item.last_done_date || v.purchase_date || (v.created_at || '').slice(0, 10);
  const baseMiles = item.last_done_mileage ?? v.purchase_mileage ?? v.current_mileage ?? 0;
  const dueDate = item.interval_months && baseDate ? addMonths(new Date(baseDate + 'T12:00:00'), item.interval_months) : null;
  const dueMiles = item.interval_miles ? baseMiles + item.interval_miles : null;
  const daysLeft = dueDate ? Math.round((dueDate - Date.now()) / 864e5) : null;
  const milesLeft = dueMiles != null && v.current_mileage != null ? dueMiles - v.current_mileage : null;
  const overdue = (daysLeft != null && daysLeft < 0) || (milesLeft != null && milesLeft < 0);
  const soon = !overdue && ((daysLeft != null && daysLeft <= SOON_DAYS) || (milesLeft != null && milesLeft <= SOON_MILES));
  const neverLogged = !item.last_done_date && item.last_done_mileage == null;
  // If it has never been logged and would already be overdue, we don't really know, so ask instead of nagging.
  const status = overdue && neverLogged ? 'unknown' : overdue ? 'overdue' : soon ? 'soon' : 'ok';
  return { status, dueDate, dueMiles, daysLeft, milesLeft, neverLogged };
}

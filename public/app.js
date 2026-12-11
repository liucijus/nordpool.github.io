// Lithuanian Nord Pool price viewer — computes final price per 15-min slot.
import { resolvePeriods, tariffFor, toSettings, validateConfig } from "./tariffs.js";

const TZ = "Europe/Vilnius";
const STORAGE_KEY = "np-lt-custom-v2";
const $ = (id) => document.getElementById(id);

let periods = [];    // resolved tariff history from config.json
let custom = null;   // optional browser-only override, applied to all dates
let data = null;     // prices.json

// ---------- time helpers (Vilnius local) ----------
const partsFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  timeZoneName: "shortOffset",
});
function local(tSec) {
  const o = {};
  for (const p of partsFmt.formatToParts(new Date(tSec * 1000))) o[p.type] = p.value;
  return {
    dateKey: `${o.year}-${o.month}-${o.day}`,
    hour: +o.hour, minute: +o.minute,
    weekend: o.weekday === "Sat" || o.weekday === "Sun",
    summer: o.timeZoneName === "GMT+3",
    hhmm: `${o.hour}:${o.minute}`,
  };
}
function addDays(dateKey, n) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const dayLabel = (key) =>
  new Date(key + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

// ---------- settings ----------
function loadCustom() {
  try { custom = JSON.parse(localStorage.getItem(STORAGE_KEY)) || null; } catch { custom = null; }
}
// Tariff for a Vilnius date: the custom override if set, else the period in force.
function settingsFor(dateKey) {
  const period = tariffFor(periods, dateKey) || periods[0];
  const base = toSettings(period);
  return custom ? { ...custom, twoZoneSchedule: base.twoZoneSchedule, period } : { ...base, period };
}

// ---------- pricing ----------
function isNight(l, s) {
  if (s.weekendsAreNight && l.weekend) return true;
  const { dayStart, dayEnd } = l.summer ? s.summer : s.winter;
  return !(l.hour >= dayStart && l.hour < dayEnd);
}

function computeSlots() {
  // Hourly averages, for periods billed per hour (UTC hours align with Vilnius hours).
  const hourAvg = new Map();
  for (const { t, p } of data.prices) {
    const h = t - (t % 3600);
    const a = hourAvg.get(h) || [0, 0];
    a[0] += p; a[1]++; hourAvg.set(h, a);
  }

  return data.prices.map(({ t, p }) => {
    const l = local(t);
    const st = settingsFor(l.dateKey);
    const vat = +st.vat || 0;
    const m = +st.supplierMargin || 0;
    const marginExVat = st.supplierMarginIncludesVat ? m / (1 + vat) : m;
    const spotMwh = st.billing === "hourly" ? (([sum, n]) => sum / n)(hourAvg.get(t - (t % 3600))) : p;
    const energy = (spotMwh / 1000 + marginExVat) * (1 + vat);
    let dist, zone;
    if (st.distMode === "two-zone") {
      zone = isNight(l, st.twoZoneSchedule) ? "night" : "day";
      dist = +st[zone] || 0;
    } else {
      zone = "one-zone";
      dist = +st.oneZone || 0;
    }
    return { t, l, spotMwh, rawMwh: p, energy, dist, zone, total: energy + dist, tariffFrom: st.period.validFrom };
  });
}

// ---------- formatting ----------
const fmt = (v, d = 4) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const slotRange = (s) => `${s.l.hhmm}–${local(s.t + 900).hhmm}`;

// ---------- chart ----------
const tooltip = $("tooltip");
function niceStep(range, target = 5) {
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}
function barPath(x, y0, y1, w, r) {
  // Rounded at the data end, square at the baseline.
  const up = y1 < y0;
  const h = Math.abs(y1 - y0);
  r = Math.min(r, w / 2, h);
  if (h < 0.5) return "";
  if (up) {
    return `M${x},${y0}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + r}V${y0}Z`;
  }
  return `M${x},${y0}V${y1 - r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 - r}V${y0}Z`;
}

function renderChart(el, slots, nowT, yDomain) {
  if (!slots.length) {
    el.innerHTML = `<div class="empty">Not published yet — day-ahead prices usually appear around 14:00 Vilnius time.</div>`;
    return;
  }
  const W = Math.max(300, Math.round(el.clientWidth || 1000));
  const H = W < 600 ? 220 : 260, ml = 40, mr = 4, mt = 18, mb = 24;
  const iw = W - ml - mr, ih = H - mt - mb;
  const [lo, hi] = yDomain;
  const y = (v) => mt + ih - ((v - lo) / (hi - lo)) * ih;
  // Fixed 24h axis: position by local time of day, so a partial day keeps its place.
  const pos = (s) => (s.l.hour * 60 + s.l.minute) / 15;
  const slotW = iw / 96;
  const gap = Math.min(2, slotW * 0.25);
  const step = niceStep(hi - lo);

  let g = `<g class="grid">`, axis = `<g class="axis">`;
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
    g += `<line x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}"/>`;
    axis += `<text x="${ml - 6}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(step < 0.01 ? 3 : 2)}</text>`;
  }
  g += `</g>`;
  slots.forEach((s, i) => {
    if (s.l.minute === 0 && s.l.hour % (W < 600 ? 6 : 3) === 0) {
      axis += `<text x="${ml + pos(s) * slotW}" y="${H - 6}" text-anchor="start">${String(s.l.hour).padStart(2, "0")}:00</text>`;
    }
  });
  axis += `</g>`;

  let bars = "", hits = "";
  const y0 = y(Math.max(lo, 0));
  slots.forEach((s, i) => {
    const x = ml + pos(s) * slotW + gap / 2;
    const past = s.t + 900 <= nowT;
    bars += `<path class="bar${past ? " past" : ""}" d="${barPath(x, y0, y(s.total), slotW - gap, 2)}"/>`;
    hits += `<rect class="hit" data-i="${i}" x="${ml + pos(s) * slotW}" y="${mt}" width="${slotW}" height="${ih}"/>` +
            `<rect class="hl" x="${x - 1}" y="${Math.min(y0, y(s.total)) - 1}" width="${slotW - gap + 2}" height="${Math.abs(y0 - y(s.total)) + 2}" rx="2"/>`;
  });

  let nowMark = "";
  const first = slots[0].t, last = slots.at(-1).t + 900;
  if (nowT >= first && nowT < last) {
    const idx = slots.findIndex((s) => nowT >= s.t && nowT < s.t + 900);
    const x = ml + pos(slots[idx]) * slotW + ((nowT - slots[idx].t) / 900) * slotW;
    nowMark = `<line class="now-line" x1="${x}" x2="${x}" y1="${mt - 4}" y2="${mt + ih}"/>` +
              `<text class="now-label" x="${x + 4}" y="${mt - 6}">now</text>`;
  }

  const zero = lo < 0 ? `<line class="zero" x1="${ml}" x2="${W - mr}" y1="${y(0)}" y2="${y(0)}"/>` : "";
  const partial = slots.length < 90
    ? `<text class="now-label" x="${ml + iw / 2}" y="${mt + ih / 2}" text-anchor="middle">Rest of the day not published yet (usually ~14:00)</text>` : "";
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Final electricity price per 15-minute slot">${g}${zero}${bars}${axis}${nowMark}${partial}${hits}</svg>`;

  el.querySelectorAll(".hit").forEach((r) => {
    const s = slots[+r.dataset.i];
    r.addEventListener("mousemove", (e) => {
      tooltip.innerHTML =
        `<b>${slotRange(s)}</b><br>Final: <b>${fmt(s.total)} €/kWh</b><br>` +
        `Nord Pool: ${fmt(s.rawMwh, 2)} €/MWh<br>` +
        `Energy+margin+VAT: ${fmt(s.energy)}<br>Distribution (${s.zone}): ${fmt(s.dist)}<br><span style="opacity:.7">Tariff from ${s.tariffFrom}</span>`;
      tooltip.hidden = false;
      const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
      let left = e.clientX + 14, top = e.clientY - th - 10;
      if (left + tw > innerWidth - 8) left = e.clientX - tw - 14;
      if (top < 8) top = e.clientY + 16;
      tooltip.style.left = left + "px";
      tooltip.style.top = top + "px";
    });
    r.addEventListener("mouseleave", () => (tooltip.hidden = true));
  });
}

// ---------- page ----------
function render() {
  const all = computeSlots();
  const nowT = Date.now() / 1000;
  const todayKey = local(nowT).dateKey;
  const tomorrowKey = addDays(todayKey, 1);
  const today = all.filter((s) => s.l.dateKey === todayKey);
  const tomorrow = all.filter((s) => s.l.dateKey === tomorrowKey);

  // Shared y-scale so today and tomorrow are comparable.
  const shown = [...today, ...tomorrow].map((s) => s.total);
  const lo = Math.min(0, ...shown), hi = Math.max(...shown, 0.01);
  const pad = (hi - lo) * 0.06;
  const domain = [lo < 0 ? lo - pad : 0, hi + pad];

  $("title-today").textContent = `Today, ${dayLabel(todayKey)} – final price per 15 min (€/kWh)`;
  $("title-tomorrow").textContent = `Tomorrow, ${dayLabel(tomorrowKey)} – final price per 15 min (€/kWh)`;
  renderChart($("chart-today"), today, nowT, domain);
  renderChart($("chart-tomorrow"), tomorrow, nowT, domain);

  const i = all.findIndex((s) => nowT >= s.t && nowT < s.t + 900);
  const cur = all[i], next = all[i + 1];
  if (cur) {
    $("now-slot").textContent = slotRange(cur);
    $("now-price").textContent = fmt(cur.total);
    $("now-breakdown").textContent =
      `Nord Pool ${fmt(cur.rawMwh, 2)} €/MWh → energy incl. margin & VAT ${fmt(cur.energy)} + distribution (${cur.zone}) ${fmt(cur.dist)}`;
  } else {
    $("now-price").textContent = "–";
    $("now-breakdown").textContent = "No price for the current slot in the data.";
  }
  if (next) {
    $("next-slot").textContent = slotRange(next);
    $("next-price").textContent = fmt(next.total);
  }
  if (today.length) {
    const v = today.map((s) => s.total);
    $("today-stats").textContent = `${fmt(Math.min(...v))} / ${fmt(v.reduce((a, b) => a + b, 0) / v.length)} / ${fmt(Math.max(...v))}`;
  }

  // Cheapest upcoming 60-min window (4 consecutive slots).
  const upcoming = i >= 0 ? all.slice(i) : all.filter((s) => s.t >= nowT);
  let best = null;
  for (let k = 0; k + 4 <= upcoming.length; k++) {
    const w = upcoming.slice(k, k + 4);
    if (w[3].t - w[0].t !== 2700) continue;
    const avg = w.reduce((a, s) => a + s.total, 0) / 4;
    if (!best || avg < best.avg) best = { avg, from: w[0], to: w[3] };
  }
  $("cheapest").innerHTML = best
    ? `${fmt(best.avg)} <span class="unit">avg, ${best.from.l.dateKey === todayKey ? "today" : "tomorrow"} ${best.from.l.hhmm}–${local(best.to.t + 900).hhmm}</span>`
    : "–";

  // Table
  const rows = [...today, ...tomorrow].map((s) =>
    `<tr><td>${s.l.dateKey === todayKey ? "Today" : "Tomorrow"} ${slotRange(s)}</td><td>${fmt(s.rawMwh, 2)}</td><td>${fmt(s.energy)}</td><td>${fmt(s.dist)}</td><td><b>${fmt(s.total)}</b></td></tr>`).join("");
  $("table").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Slot</th><th>Nord Pool €/MWh</th><th>Energy €/kWh</th><th>Distribution €/kWh</th><th>Final €/kWh</th></tr></thead><tbody>${rows}</tbody></table></div>`;

  // Warnings
  const warns = [];
  const curT = settingsFor(todayKey);
  const noFees = !(+curT.supplierMargin) &&
    (curT.distMode === "two-zone" ? !(+curT.day) && !(+curT.night) : !(+curT.oneZone));
  if (custom) warns.push("Using custom tariffs saved in this browser for <b>all dates</b>. Use <b>Reset</b> in Settings to go back to the tariff history.");
  else if (noFees) warns.push("Supplier margin and distribution fees aren't set, so prices show Nord Pool + VAT only.");
  if (!custom && !tariffFor(periods, todayKey)) warns.push(`No tariff period covers today; using the earliest one (from ${periods[0].validFrom}).`);
  const nextP = periods.find((p) => p.validFrom > todayKey);
  if (!custom && nextP && nextP.validFrom <= tomorrowKey) warns.push(`New tariffs apply from ${nextP.validFrom}.`);
  const ageH = (Date.now() - Date.parse(data.updated)) / 3.6e6;
  if (ageH > 26) warns.push(`Price data is ${Math.round(ageH)} hours old – the update job may be failing.`);
  $("warn").innerHTML = warns.join("<br>");
  $("warn").hidden = !warns.length;
  $("updated").textContent = `Data fetched ${new Date(data.updated).toLocaleString("en-GB", { timeZone: TZ })}.`;
}

function fillForm() {
  const f = $("settings-form");
  const vals = custom || toSettings(tariffFor(periods, local(Date.now() / 1000).dateKey) || periods[0]);
  for (const [k, v] of Object.entries(vals)) {
    const el = f.elements[k];
    if (!el) continue;
    if (el.type === "checkbox") el.checked = !!v; else el.value = +v === v ? +v.toFixed(7) : v;
  }
  syncModeFields();
}
function renderHistory() {
  const todayKey = local(Date.now() / 1000).dateKey;
  const active = tariffFor(periods, todayKey);
  const rows = periods.map((p) => {
    const s = toSettings(p);
    const dist = s.distMode === "one-zone" ? `one-zone ${fmt(s.oneZone, 5)}` : `day ${fmt(s.day, 5)} / night ${fmt(s.night, 5)}`;
    const state = p === active ? " (current)" : p.validFrom > todayKey ? " (upcoming)" : "";
    return `<tr><td>${p.validFrom}${state}</td><td>${fmt(s.supplierMargin, 5)}${s.supplierMarginIncludesVat ? "" : " + VAT"}</td><td>${dist}</td><td>${Math.round(s.vat * 100)}%</td><td>${s.billing}</td><td class="src">${p.source.replace(/</g, "&lt;")}</td></tr>`;
  }).reverse().join("");
  $("tariff-history").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Valid from</th><th>Margin €/kWh</th><th>Distribution €/kWh</th><th>VAT</th><th>Billing</th><th>Source</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function syncModeFields() {
  const mode = $("settings-form").elements.distMode.value;
  document.querySelectorAll("[data-mode]").forEach((el) => (el.hidden = el.dataset.mode !== mode));
}
function wireSettings() {
  const f = $("settings-form");
  f.elements.distMode.addEventListener("change", syncModeFields);
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    const s = {
      vat: +f.elements.vat.value,
      supplierMargin: +f.elements.supplierMargin.value,
      supplierMarginIncludesVat: f.elements.supplierMarginIncludesVat.checked,
      billing: f.elements.billing.value,
      distMode: f.elements.distMode.value,
      oneZone: +f.elements.oneZone.value,
      day: +f.elements.day.value,
      night: +f.elements.night.value,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    loadCustom(); render();
  });
  $("reset").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    loadCustom(); fillForm(); render();
  });
}

async function loadData() {
  const res = await fetch(`data/prices.json?v=${Date.now()}`);
  if (!res.ok) throw new Error(`prices.json: HTTP ${res.status}`);
  data = await res.json();
}

async function main() {
  try {
    const config = await (await fetch(`config.json?v=${Date.now()}`)).json();
    const errs = validateConfig(config);
    if (errs.length) throw new Error("config.json: " + errs.join("; "));
    periods = resolvePeriods(config);
    loadCustom();
    await loadData();
  } catch (err) {
    $("warn").textContent = `Could not load data: ${err.message}`;
    $("warn").hidden = false;
    return;
  }
  fillForm();
  renderHistory();
  wireSettings();
  render();
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(render, 150); });
  setInterval(render, 30_000);                                         // move "now" marker
  setInterval(() => loadData().then(render).catch(() => {}), 15 * 60_000); // pick up new prices
}
main();

// Lithuanian Nord Pool price viewer — computes final price per 15-min slot.
import { resolvePeriods, tariffFor, toSettings, validateConfig, feeComponents } from "./tariffs.js";
import { TZ, local, addDays } from "./time.js";

const STORAGE_KEY = "np-lt-custom-v2";
const $ = (id) => document.getElementById(id);

let periods = [];    // resolved tariff history from config.json
let custom = null;   // optional browser-only override, applied to all dates
let data = null;     // prices.json
let updates = { publishedBy: "14:30", warnAfter: "15:30", workflowUrl: "" };
const minutesOf = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
let levels = { cheapBelow: 0.10, expensiveAbove: 0.30 }; // Nord Pool €/kWh thresholds (config.priceLevels)
const LEVEL_LABEL = { cheap: "Cheap", normal: "Normal", expensive: "Expensive" };
const LEVEL_ICON = { cheap: "▼", normal: "", expensive: "▲" };
function levelOf(npMwh) {
  const kwh = npMwh / 1000;
  return kwh < levels.cheapBelow ? "cheap" : kwh > levels.expensiveAbove ? "expensive" : "normal";
}
const ct = (eurKwh) => `${+(eurKwh * 100).toFixed(2)} ct`;
const legendHtml = () =>
  `<span class="lg"><i class="sw cheap"></i><span>${LEVEL_ICON.cheap} Cheap<span class="long"> – Nord Pool</span> &lt; ${ct(levels.cheapBelow)}</span></span>` +
  `<span class="lg"><i class="sw normal"></i><span>Normal</span></span>` +
  `<span class="lg"><i class="sw expensive"></i><span>${LEVEL_ICON.expensive} Expensive<span class="long"> – Nord Pool</span> &gt; ${ct(levels.expensiveAbove)}</span></span>` +
  `<span class="lg muted long-note">(per kWh, before VAT and fees)</span>`;
const badge = (lvl) => lvl === "normal" ? "" : `<span class="badge ${lvl}">${LEVEL_ICON[lvl]} ${LEVEL_LABEL[lvl]}</span>`;

// ---------- labels ----------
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

function computeSlots(prices) {
  // Hourly averages, for periods billed per hour (UTC hours align with Vilnius hours).
  const hourAvg = new Map();
  for (const { t, p } of prices) {
    const h = t - (t % 3600);
    const a = hourAvg.get(h) || [0, 0];
    a[0] += p; a[1]++; hourAvg.set(h, a);
  }

  return prices.map(({ t, p }) => {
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
    return { t, l, spotMwh, rawMwh: p, level: levelOf(p), energy, dist, zone, total: energy + dist, tariffFrom: st.period.validFrom };
  });
}

// ---------- formatting ----------
const fmt = (v, d = 4) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const slotRange = (s) => `${s.l.hhmm}–${local(s.t + 900).hhmm}`;

// ---------- chart ----------
const tooltip = $("tooltip");
function showTip(e, html) {
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
  let left = e.clientX + 14, top = e.clientY - th - 10;
  if (left + tw > innerWidth - 8) left = e.clientX - tw - 14;
  if (top < 8) top = e.clientY + 16;
  tooltip.style.left = left + "px";
  tooltip.style.top = top + "px";
}
const hideTip = () => (tooltip.hidden = true);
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
  const H = W < 600 ? 170 : 240, ml = 36, mr = 4, mt = 16, mb = 22;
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
    bars += `<path class="bar lvl-${s.level}${past ? " past" : ""}" d="${barPath(x, y0, y(s.total), slotW - gap, 2)}"/>`;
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
    r.addEventListener("mousemove", (e) => showTip(e,
      `<b>${slotRange(s)}</b>${s.level === "normal" ? "" : ` · ${LEVEL_ICON[s.level]} ${LEVEL_LABEL[s.level]}`}<br>Final: <b>${fmt(s.total)} €/kWh</b><br>` +
      `Nord Pool: ${fmt(s.rawMwh, 2)} €/MWh<br>` +
      `Energy+margin+VAT: ${fmt(s.energy)}<br>Distribution (${s.zone}): ${fmt(s.dist)}<br><span style="opacity:.7">Tariff from ${s.tariffFrom}</span>`));
    r.addEventListener("mouseleave", hideTip);
  });
}

// ---------- formula breakdown ----------
const COMPONENT_LABELS = {
  transmission: "ESO transmission (persiuntimas)",
  viap: "VIAP – public interest services",
  sppd: "SPPD – distribution supplement",
};
const sign = (v, d = 7) => (v < 0 ? "− " : "+ ") + Math.abs(v).toFixed(d).replace(/0+$/, "").replace(/\.$/, "");
const num = (v, d = 7) => (+v.toFixed(d)).toString();

function renderFormula(cur, todayKey) {
  const st = settingsFor(cur ? cur.l.dateKey : todayKey);
  const vat = st.vat, vf = 1 + vat;
  const marginIncl = st.supplierMarginIncludesVat ? st.supplierMargin : st.supplierMargin * vf;

  // Distribution parts for the zone that applies now.
  const zone = cur ? cur.zone : st.distMode === "two-zone" ? "day" : "one-zone";
  const feeKey = zone === "one-zone" ? "oneZone" : zone;
  const rawFee = custom ? st[feeKey] : st.period.distribution?.[feeKey];
  const parts = feeComponents(rawFee).map((c) => ({
    label: c.key ? COMPONENT_LABELS[c.key] || c.key : `Distribution fee${zone === "one-zone" ? "" : ` (${zone})`}`,
    value: c.value,
  }));
  const fixed = marginIncl + parts.reduce((a, c) => a + c.value, 0);

  $("formula-line").innerHTML =
    `Final €/kWh = Nord Pool €/MWh ÷ 1000 × ${num(vf, 4)} <span class="muted">(VAT ${Math.round(vat * 100)}%)</span> ${sign(fixed)} ` +
    `<span class="muted">(margin + distribution${zone === "one-zone" ? "" : `, ${zone} zone`})</span>`;

  const rows = [];
  if (cur) {
    const spotKwh = cur.spotMwh / 1000;
    rows.push([`Nord Pool price${st.billing === "hourly" ? " (hourly average)" : ""}, ${slotRange(cur)}`, `${fmt(cur.spotMwh, 2)} €/MWh ÷ 1000`, fmt(spotKwh, 5)]);
    rows.push([`× ${num(vf, 4)} VAT`, "", fmt(spotKwh * vf, 5)]);
  } else {
    rows.push(["Nord Pool price × VAT", "no price for the current slot", "–"]);
  }
  rows.push([`Ignitis supply margin${st.supplierMarginIncludesVat ? "" : ` (${num(st.supplierMargin)} + VAT)`}`, "", sign(marginIncl)]);
  for (const c of parts) rows.push([c.label, "", sign(c.value)]);
  const total = cur ? cur.total : NaN;
  $("formula-table").innerHTML =
    `<table class="formula-table"><tbody>${rows.map(([a, b, c]) => `<tr><td>${a}</td><td class="muted">${b}</td><td>${c}</td></tr>`).join("")}` +
    `<tr class="total"><td>Final price</td><td></td><td>${fmt(total, 4)} €/kWh</td></tr></tbody></table>`;

  $("formula-note").innerHTML = custom
    ? "Using custom tariffs saved in this browser."
    : `Tariff valid from ${st.period.validFrom}${st.period.source ? ` – ${st.period.source.replace(/</g, "&lt;")}` : ""}. All fees incl. VAT. Monthly fixed fees not included.`;
}

// ---------- price history (archive on the `data` branch) ----------
let histIndex = null;
const histMonths = new Map();
let histMonth = null, histDay = null;
const monthLabel = (m) => new Date(m + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const avg = (v) => v.reduce((a, b) => a + b, 0) / v.length;

async function loadMonth(m) {
  if (!histMonths.has(m)) {
    const res = await fetch(`history/${m}.json?v=${encodeURIComponent(histIndex.updated)}`);
    histMonths.set(m, res.ok ? await res.json() : { days: {} });
  }
  return histMonths.get(m);
}

async function initPriceHistory() {
  try {
    const res = await fetch(`history/index.json?v=${Date.now()}`);
    if (!res.ok) return;
    histIndex = await res.json();
  } catch { return; }
  if (!histIndex.months?.length) return;
  $("history").hidden = false;
  const input = $("hist-date");
  input.min = histIndex.firstDay; input.max = histIndex.lastDay;
  const wanted = new URLSearchParams(location.search).get("day");
  histDay = wanted && wanted >= histIndex.firstDay && wanted <= histIndex.lastDay ? wanted : histIndex.lastDay;
  histMonth = histDay.slice(0, 7);
  if (wanted) $("history").scrollIntoView();
  input.addEventListener("change", () => {
    if (!input.value) return;
    histDay = input.value; histMonth = histDay.slice(0, 7); renderPriceHistory();
  });
  const step = (dir) => {
    const i = histIndex.months.indexOf(histMonth) + dir;
    if (i < 0 || i >= histIndex.months.length) return;
    histMonth = histIndex.months[i]; histDay = null; renderPriceHistory();
  };
  $("hist-prev").addEventListener("click", () => step(-1));
  $("hist-next").addEventListener("click", () => step(1));
  await renderPriceHistory();
}

async function renderPriceHistory() {
  if (!histIndex || !histMonth) return;
  const mo = await loadMonth(histMonth);
  const keys = Object.keys(mo.days).sort();
  const days = keys.map((k) => {
    const slots = computeSlots(mo.days[k]);
    const v = slots.map((s) => s.total);
    return { k, slots, avg: avg(v), min: Math.min(...v), max: Math.max(...v), spot: avg(slots.map((s) => s.rawMwh)) };
  });
  if (!histDay || !keys.includes(histDay)) histDay = keys.at(-1);
  const i = histIndex.months.indexOf(histMonth);
  $("hist-prev").disabled = i <= 0;
  $("hist-next").disabled = i >= histIndex.months.length - 1;
  $("hist-month-label").textContent = monthLabel(histMonth);
  $("hist-date").value = histDay || "";

  if (days.length) {
    const all = days.flatMap((d) => d.slots);
    const vat = settingsFor(histMonth + "-15").vat;
    $("hist-month-stats").textContent =
      `${days.length} day(s). Average final price ${fmt(avg(all.map((s) => s.total)))} €/kWh · ` +
      `Nord Pool average ${fmt(avg(all.map((s) => s.rawMwh)) / 1000 * (1 + vat))} €/kWh incl. VAT ` +
      `(simple average; your bill weights it by your consumption).`;
  }
  renderMonthChart($("hist-month-chart"), days, histMonth);

  const sel = days.find((d) => d.k === histDay);
  $("hist-day-title").textContent = sel
    ? `${dayLabel(sel.k)} – final price per 15 min (€/kWh). Min ${fmt(sel.min)}, avg ${fmt(sel.avg)}, max ${fmt(sel.max)}; tariff from ${sel.slots[0].tariffFrom}`
    : "";
  if (sel) {
    const lo = Math.min(0, sel.min), hi = Math.max(sel.max, 0.01), pad = (hi - lo) * 0.06;
    renderChart($("hist-day-chart"), sel.slots, 0, [lo < 0 ? lo - pad : 0, hi + pad]);
  } else $("hist-day-chart").innerHTML = "";
}

function renderMonthChart(el, days, month) {
  const W = Math.max(300, Math.round(el.clientWidth || 1000));
  const H = W < 600 ? 180 : 200, ml = 40, mr = 4, mt = 10, mb = 24;
  const iw = W - ml - mr, ih = H - mt - mb;
  const [y_, m_] = month.split("-").map(Number);
  const nDays = new Date(Date.UTC(y_, m_, 0)).getUTCDate();
  const vals = days.map((d) => d.avg);
  const lo = Math.min(0, ...vals), hi = Math.max(0.01, ...vals) * 1.06;
  const y = (v) => mt + ih - ((v - lo) / (hi - lo)) * ih;
  const colW = iw / nDays, gap = Math.min(2, colW * 0.25);
  const stepV = niceStep(hi - lo, 4);
  let g = `<g class="grid">`, axis = `<g class="axis">`;
  for (let v = Math.ceil(lo / stepV) * stepV; v <= hi + 1e-9; v += stepV) {
    g += `<line x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}"/>`;
    axis += `<text x="${ml - 6}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(2)}</text>`;
  }
  const every = W < 600 ? 5 : 2;
  for (let d = 1; d <= nDays; d += every) axis += `<text x="${ml + (d - 0.5) * colW}" y="${H - 6}" text-anchor="middle">${d}</text>`;
  g += `</g>`; axis += `</g>`;
  const y0 = y(Math.max(lo, 0));
  let bars = "", hits = "";
  days.forEach((d, i) => {
    const day = +d.k.slice(8);
    const x = ml + (day - 1) * colW + gap / 2;
    const sel = d.k === histDay;
    bars += `<path class="bar${sel ? " sel" : ""}" d="${barPath(x, y0, y(d.avg), colW - gap, 3)}"/>`;
    hits += `<rect class="hit pick" data-i="${i}" x="${ml + (day - 1) * colW}" y="${mt}" width="${colW}" height="${ih}"/>` +
            `<rect class="hl" x="${x - 1}" y="${y(d.avg) - 1}" width="${colW - gap + 2}" height="${y0 - y(d.avg) + 2}" rx="3"/>`;
  });
  el.innerHTML = days.length
    ? `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily average final price">${g}${bars}${axis}${hits}</svg>`
    : `<div class="empty">No archived days in this month.</div>`;
  el.querySelectorAll(".hit").forEach((r) => {
    const d = days[+r.dataset.i];
    r.addEventListener("mousemove", (e) => showTip(e,
      `<b>${dayLabel(d.k)}</b><br>Avg final: <b>${fmt(d.avg)} €/kWh</b><br>Min ${fmt(d.min)} · Max ${fmt(d.max)}<br>Nord Pool avg ${fmt(d.spot, 2)} €/MWh`));
    r.addEventListener("mouseleave", hideTip);
    r.addEventListener("click", () => { histDay = d.k; hideTip(); renderPriceHistory(); });
  });
}

// Cheapest 60-min window (4 consecutive 15-min slots) within a list of slots.
function cheapestHour(slots) {
  let best = null;
  for (let k = 0; k + 4 <= slots.length; k++) {
    const w = slots.slice(k, k + 4);
    if (w[3].t - w[0].t !== 2700) continue;
    const a = w.reduce((x, s) => x + s.total, 0) / 4;
    if (!best || a < best.avg) best = { avg: a, from: w[0], to: w[3] };
  }
  return best;
}
const windowLabel = (b) => `${b.from.l.hhmm}–${local(b.to.t + 900).hhmm}`;

// Min/avg/max, cheapest hour and cheap/expensive time for a (complete) day.
function renderDaySummary(el, day) {
  if (!day.length) { el.innerHTML = ""; return; }
  const v = day.map((s) => s.total);
  const best = cheapestHour(day);
  const n = (lvl) => day.filter((s) => s.level === lvl).length;
  const hours = (k) => (k ? `${+(k / 4).toFixed(2)} h` : "none");
  el.innerHTML =
    `<span><span class="muted">Min/avg/max</span> <b>${fmt(Math.min(...v), 3)} / ${fmt(avg(v), 3)} / ${fmt(Math.max(...v), 3)}</b></span>` +
    (best ? `<span><span class="muted">Cheapest hour</span> <b>${windowLabel(best)}</b></span>` : "") +
    `<span><span class="muted">${LEVEL_ICON.cheap} Cheap</span> ${hours(n("cheap"))} · <span class="muted">${LEVEL_ICON.expensive} Expensive</span> ${hours(n("expensive"))}</span>`;
}

function renderTomorrowSummary(tomorrow, tomorrowKey) {
  const el = $("tomorrow-summary");
  const complete = tomorrow.length && tomorrow.length >= 90;
  if (!complete) {
    const nowMin = (({ hour, minute }) => hour * 60 + minute)(local(Date.now() / 1000));
    el.innerHTML = nowMin >= minutesOf(updates.warnAfter)
      ? `<span class="muted">Tomorrow's prices haven't reached this site yet – see the warning at the top.</span>`
      : `<span class="muted">Not available yet. Nord Pool publishes around 13:45; expected here by ${updates.publishedBy} (the page refreshes itself).</span>`;
    return;
  }
  renderDaySummary(el, tomorrow);
}

// Next run of consecutive "cheap" slots (or the one in progress).
const duration = (sec) => {
  const m = Math.round(sec / 60), h = Math.floor(m / 60), r = m % 60;
  return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`;
};
// Searches only the slots that are plotted (today + tomorrow), so the period
// shown is always visible on a chart. Nord Pool's CET delivery day also
// publishes 00:00–01:00 of the day after tomorrow; that hour is ignored here.
function renderNextCheap(shown, nowT, todayKey) {
  const tomorrowKey = addDays(todayKey, 1);
  const dayWord = (k) => (k === todayKey ? "" : k === tomorrowKey ? "tomorrow " : `${k} `);
  // Start of a slot, e.g. "tomorrow 03:15".
  const at = (t) => { const l = local(t); return `${dayWord(l.dateKey)}${l.hhmm}`; };
  // End of a slot: 00:00 is midnight at the end of the previous day.
  const until = (t) => {
    const l = local(t);
    return l.hhmm === "00:00" ? `${dayWord(addDays(l.dateKey, -1))}midnight` : `${dayWord(l.dateKey)}${l.hhmm}`;
  };
  const i = shown.findIndex((s) => nowT >= s.t && nowT < s.t + 900);
  const from = i >= 0 ? i : shown.findIndex((s) => s.t >= nowT);
  const a = from < 0 ? -1 : shown.findIndex((s, k) => k >= from && s.level === "cheap");
  if (a < 0) {
    const lastEnd = shown.length ? shown.at(-1).t + 900 : null;
    $("next-cheap-label").textContent = "Next cheap period";
    $("next-cheap").innerHTML = `<span class="muted">None in the published prices${lastEnd ? ` (until ${until(lastEnd)})` : ""}</span>`;
    return;
  }
  let b = a;
  while (b + 1 < shown.length && shown[b + 1].level === "cheap" && shown[b + 1].t === shown[b].t + 900) b++;
  const run = shown.slice(a, b + 1);
  const end = shown[b].t + 900;
  const openEnded = b === shown.length - 1; // may continue past what is plotted
  const avgTotal = avg(run.map((s) => s.total));
  if (i >= 0 && a === i) {
    $("next-cheap-label").textContent = "Cheap now";
    $("next-cheap").innerHTML = `until <b>${until(end)}</b> · ${openEnded ? "at least " : ""}${duration(end - nowT)} left <span class="muted">· avg ${fmt(avgTotal, 3)}</span>`;
  } else {
    $("next-cheap-label").textContent = "Next cheap period";
    $("next-cheap").innerHTML = `<b>${at(run[0].t)}</b> · lasts <b>${openEnded ? "at least " : ""}${duration(end - run[0].t)}</b> <span class="muted">· avg ${fmt(avgTotal, 3)} · in ${duration(run[0].t - nowT)}</span>`;
  }
}

// ---------- page ----------
function render() {
  const all = computeSlots(data.prices);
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

  const shortDay = (k) => new Date(k + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const titleHtml = (name, k) => `${name} <span class="muted">· ${shortDay(k)}</span> <span class="title-unit">final price, €/kWh<span class="long"> per 15 min</span></span>`;
  $("title-today").innerHTML = titleHtml("Today", todayKey);
  $("title-tomorrow").innerHTML = titleHtml("Tomorrow", tomorrowKey);
  renderChart($("chart-today"), today, nowT, domain);
  renderChart($("chart-tomorrow"), tomorrow, nowT, domain);
  renderTomorrowSummary(tomorrow, tomorrowKey);
  renderDaySummary($("today-summary"), today);

  const i = all.findIndex((s) => nowT >= s.t && nowT < s.t + 900);
  const cur = all[i];
  if (cur) {
    $("now-slot").innerHTML = `${slotRange(cur)} ${badge(cur.level)}`;
    $("now-price").textContent = fmt(cur.total);
  } else {
    $("now-slot").textContent = "";
    $("now-price").textContent = "–";
  }
  renderNextCheap([...today, ...tomorrow], nowT, todayKey);
  renderFormula(cur, todayKey);

  // Table
  const rows = [...today, ...tomorrow].map((s) =>
    `<tr class="row-${s.level}"><td>${s.l.dateKey === todayKey ? "Today" : "Tomorrow"} ${slotRange(s)}</td><td>${fmt(s.rawMwh, 2)}</td><td>${LEVEL_LABEL[s.level]}</td><td>${fmt(s.energy)}</td><td>${fmt(s.dist)}</td><td><b>${fmt(s.total)}</b></td></tr>`).join("");
  $("table").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Slot</th><th>Nord Pool €/MWh</th><th>Level</th><th>Energy €/kWh</th><th>Distribution €/kWh</th><th>Final €/kWh</th></tr></thead><tbody>${rows}</tbody></table></div>`;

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
  const runLink = updates.workflowUrl ? ` <a href="${updates.workflowUrl}" target="_blank" rel="noopener">Run the update manually</a>.` : "";
  const nowL = local(nowT), nowMin = nowL.hour * 60 + nowL.minute;
  const fetched = `last updated ${new Date(data.updated).toLocaleString("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  if (!cur) {
    warns.push(`⚠ Prices on this site are out of date: there is no price for the current time (${fetched}).${runLink}`);
  } else if (nowMin >= minutesOf(updates.warnAfter) && tomorrow.length < 90) {
    warns.push(`⚠ Tomorrow's prices haven't been updated on this site yet (expected by ${updates.publishedBy}, ${fetched}). ` +
      `Nord Pool may have published late, or the daily update failed.${runLink}`);
  }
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
function renderTariffHistory() {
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
    loadCustom(); render(); renderPriceHistory();
  });
  $("reset").addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    loadCustom(); fillForm(); render(); renderPriceHistory();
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
    if (config.updates) updates = { ...updates, ...config.updates };
    if (config.priceLevels) levels = { cheapBelow: config.priceLevels.cheapBelow, expensiveAbove: config.priceLevels.expensiveAbove };
    document.querySelectorAll(".legend").forEach((el) => (el.innerHTML = legendHtml()));
    loadCustom();
    await loadData();
  } catch (err) {
    $("warn").textContent = `Could not load data: ${err.message}`;
    $("warn").hidden = false;
    return;
  }
  fillForm();
  renderTariffHistory();
  wireSettings();
  render();
  await initPriceHistory();
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { render(); renderPriceHistory(); }, 150); });
  setInterval(render, 30_000);                                         // move "now" marker
  const refresh = () => loadData().then(render).catch(() => {});
  setInterval(refresh, 15 * 60_000); // pick up new prices
  // Mobile browsers pause timers in background tabs/PWAs: refresh on return.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
  addEventListener("pageshow", (e) => { if (e.persisted) refresh(); }); // restored from bfcache
}
main();

// PWA: offline support + installability.
if ("serviceWorker" in navigator) {
  addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW registration failed", e)));
}

// Token usage dashboard. Reads api/usage.json and re-reads it every 5 minutes.

const REFRESH_MS = 5 * 60 * 1000;
const DAY_MS = 86_400_000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const SERIES_SLOTS = 7; // 8th+ entity folds into "Other"

const TYPES = [
  { key: 'input', label: 'Input', color: 'var(--s1)' },
  { key: 'cache_write', label: 'Cache write', color: 'var(--s2)' },
  { key: 'cache_read', label: 'Cache read', color: 'var(--s3)' },
  { key: 'output', label: 'Output', color: 'var(--s4)' },
];
const TOKEN_KEYS = TYPES.map((t) => t.key);

const state = {
  data: null,
  days: 30,
  account: 'all',
  by: 'type',
  loadedAt: null,
};

try {
  const saved = JSON.parse(localStorage.getItem('prefs') ?? '{}');
  if ([7, 30, 90, 365].includes(saved.days)) state.days = saved.days;
  if (['type', 'model', 'account'].includes(saved.by)) state.by = saved.by;
  if (typeof saved.account === 'string') state.account = saved.account;
} catch {}

const $ = (id) => document.getElementById(id);

// ---------- formatting ----------

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('en');
const usd = new Intl.NumberFormat('en', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const fmt = (n) => (n >= 10_000 ? compact.format(n) : full.format(Math.round(n)));
const pct = (n) => `${(n * 100).toFixed(n >= 0.995 || n < 0.1 ? 1 : 0)}%`;
const sum = (row) => TOKEN_KEYS.reduce((t, k) => t + (row[k] ?? 0), 0);

const dayStr = (d) => d.toISOString().slice(0, 10);
const parseDay = (s) => new Date(`${s}T00:00:00Z`);
const prettyDay = (s, opts = { month: 'short', day: 'numeric' }) => parseDay(s).toLocaleDateString('en', { ...opts, timeZone: 'UTC' });

function relativeTime(iso) {
  if (!iso) return 'never';
  const secs = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (secs < 45) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function el(tag, attrs = {}, children = []) {
  const node = tag.startsWith('svg:') ? document.createElementNS(SVG_NS, tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else node.setAttribute(k, v);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

// ---------- data shaping ----------

function today() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function rangeDates(days) {
  const end = today();
  return Array.from({ length: days }, (_, i) => dayStr(new Date(end.getTime() - (days - 1 - i) * DAY_MS)));
}

function selectedAccounts() {
  const accounts = state.data?.accounts ?? [];
  return state.account === 'all' ? accounts : accounts.filter((a) => a.id === state.account);
}

/** Rows from selected accounts, tagged with their account id. */
function rows() {
  return selectedAccounts().flatMap((a) => a.usage.map((r) => ({ ...r, account: a.id })));
}

/** Stable colors: entities ranked by all-time volume across every account, so filters never repaint. */
function seriesFor(by) {
  if (by === 'type') return TYPES;
  const accounts = state.data?.accounts ?? [];
  let entities;
  if (by === 'account') {
    entities = accounts.map((a) => ({ key: a.id, label: a.label }));
  } else {
    const totals = new Map();
    for (const a of accounts) for (const r of a.usage) totals.set(r.model, (totals.get(r.model) ?? 0) + sum(r));
    entities = [...totals].sort((x, y) => y[1] - x[1]).map(([model]) => ({ key: model, label: model }));
  }
  const series = entities.slice(0, SERIES_SLOTS).map((e, i) => ({ ...e, color: `var(--s${i + 1})` }));
  if (entities.length > SERIES_SLOTS) {
    series.push({ key: '__other', label: 'Other', color: 'var(--s-other)', members: new Set(entities.slice(SERIES_SLOTS).map((e) => e.key)) });
  }
  return series;
}

/** date -> { seriesKey -> tokens } */
function stackByDay(dates, series, by) {
  const map = new Map(dates.map((d) => [d, Object.fromEntries(series.map((s) => [s.key, 0]))]));
  const other = series.find((s) => s.key === '__other');
  for (const r of rows()) {
    const bucket = map.get(r.date);
    if (!bucket) continue;
    if (by === 'type') {
      for (const k of TOKEN_KEYS) bucket[k] += r[k] ?? 0;
    } else {
      const key = by === 'model' ? r.model : r.account;
      const target = key in bucket ? key : other?.members.has(key) ? '__other' : null;
      if (target) bucket[target] += sum(r);
    }
  }
  return map;
}

// ---------- tooltip ----------

const tooltip = $('tooltip');

function showTooltip(event, title, lines, total) {
  tooltip.replaceChildren(
    el('div', { class: 'tt-title', text: title }),
    ...lines.map((l) =>
      el('div', { class: 'tt-row' }, [
        l.color ? el('i', { class: 'swatch', style: { background: l.color } }) : null,
        el('span', { text: l.label }),
        el('span', { text: l.value }),
      ]),
    ),
    total ? el('div', { class: 'tt-row tt-total' }, [el('span', { text: '' }), el('span', { text: total.label }), el('span', { text: total.value })]) : null,
  );
  tooltip.hidden = false;
  const rect = event.target.getBoundingClientRect();
  const x = event.clientX ?? rect.left + rect.width / 2;
  const y = event.clientY ?? rect.top;
  const { width, height } = tooltip.getBoundingClientRect();
  let left = x + 14;
  if (left + width > window.innerWidth - 8) left = x - width - 14;
  let top = y - height / 2;
  top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
  tooltip.style.left = `${Math.max(8, left)}px`;
  tooltip.style.top = `${top}px`;
}

const hideTooltip = () => (tooltip.hidden = true);

// ---------- stats ----------

function renderStats(dates) {
  const inRange = new Set(dates);
  const rs = rows().filter((r) => inRange.has(r.date));
  const totals = Object.fromEntries(TOKEN_KEYS.map((k) => [k, rs.reduce((t, r) => t + (r[k] ?? 0), 0)]));
  const total = sum(totals);
  const inputSide = totals.input + totals.cache_write + totals.cache_read;
  const costRows = selectedAccounts().flatMap((a) => a.cost ?? []).filter((c) => inRange.has(c.date));
  const cost = costRows.reduce((t, c) => t + c.usd, 0);
  const activeDays = new Set(rs.filter((r) => sum(r) > 0).map((r) => r.date)).size;
  const requests = rs.reduce((t, r) => t + (r.requests ?? 0), 0);

  const tiles = [
    { label: 'Total tokens', value: fmt(total), sub: `${fmt(total / Math.max(1, activeDays))} per active day` },
    { label: 'Output tokens', value: fmt(totals.output), sub: `${fmt(totals.input)} uncached input` },
    { label: 'Cache hit rate', value: inputSide ? pct(totals.cache_read / inputSide) : '–', sub: `${fmt(totals.cache_read)} read from cache` },
    { label: 'Cost', value: costRows.length ? usd.format(cost) : '–', sub: costRows.length ? 'through last UTC midnight' : 'no cost data' },
    requests
      ? { label: 'Requests', value: fmt(requests), sub: 'OpenAI accounts only' }
      : { label: 'Active days', value: `${activeDays}`, sub: `of ${dates.length}` },
  ];

  $('stats').replaceChildren(
    ...tiles.map((t) =>
      el('div', { class: 'stat' }, [el('div', { class: 'label', text: t.label }), el('div', { class: 'value', text: t.value }), el('div', { class: 'sub', text: t.sub })]),
    ),
  );
}

// ---------- stacked bar chart ----------

function niceMax(value) {
  if (value <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(value));
  const n = value / exp;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * exp;
}

function roundedTop(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function renderBars(dates) {
  const container = $('bars');
  const series = seriesFor(state.by);
  const stacks = stackByDay(dates, series, state.by);
  const visible = series.filter((s) => dates.some((d) => stacks.get(d)[s.key] > 0));

  $('legend').replaceChildren(...visible.map((s) => el('li', {}, [el('i', { style: { background: s.color } }), s.label])));

  const max = Math.max(0, ...dates.map((d) => Object.values(stacks.get(d)).reduce((a, b) => a + b, 0)));
  if (max === 0) {
    container.replaceChildren(el('div', { class: 'empty', text: 'No usage in this range' }));
    return;
  }

  const width = container.clientWidth;
  const height = container.clientHeight;
  const m = { top: 8, right: 4, bottom: 22, left: 44 };
  const plotW = width - m.left - m.right;
  const plotH = height - m.top - m.bottom;
  const top = niceMax(max);
  const y = (v) => m.top + plotH - (v / top) * plotH;
  const slot = plotW / dates.length;
  const barW = Math.max(2, Math.min(28, slot * 0.68));
  const gap = 2;

  const svg = el('svg:svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Daily tokens by ${state.by}, last ${dates.length} days` });
  const axis = el('svg:g', { class: 'axis' });
  for (let i = 0; i <= 4; i++) {
    const v = (top / 4) * i;
    const yy = Math.round(y(v)) + 0.5;
    axis.append(el('svg:line', { class: i === 0 ? 'baseline' : 'gridline', x1: m.left, x2: width - m.right, y1: yy, y2: yy }));
    axis.append(el('svg:text', { x: m.left - 8, y: yy + 3.5, 'text-anchor': 'end', text: compact.format(v) }));
  }
  const labelEvery = Math.ceil(dates.length / Math.max(2, Math.floor(plotW / 64)));
  dates.forEach((d, i) => {
    if ((dates.length - 1 - i) % labelEvery !== 0) return;
    axis.append(el('svg:text', { x: m.left + slot * i + slot / 2, y: height - 5, 'text-anchor': 'middle', text: prettyDay(d) }));
  });
  svg.append(axis);

  const bars = el('svg:g');
  const hits = el('svg:g');
  dates.forEach((d, i) => {
    const stack = stacks.get(d);
    const x = m.left + slot * i + (slot - barW) / 2;
    const segments = series.filter((s) => stack[s.key] > 0);
    let acc = 0;
    segments.forEach((s, j) => {
      const y0 = y(acc);
      acc += stack[s.key];
      const y1 = y(acc);
      const isTop = j === segments.length - 1;
      // 2px surface gap between stacked segments, taken from the lower segment.
      const h = Math.max(0, y0 - y1 - (isTop ? 0 : gap));
      if (h <= 0) return;
      bars.append(
        isTop
          ? el('svg:path', { d: roundedTop(x, y1, barW, h, 4), fill: s.color })
          : el('svg:rect', { x, y: y1 + gap, width: barW, height: h, fill: s.color }),
      );
    });

    const total = Object.values(stack).reduce((a, b) => a + b, 0);
    const hit = el('svg:rect', {
      class: 'hit',
      x: m.left + slot * i,
      y: m.top,
      width: slot,
      height: plotH,
      tabindex: total > 0 ? 0 : undefined,
      'aria-label': `${prettyDay(d)}: ${fmt(total)} tokens`,
    });
    const show = (e) =>
      showTooltip(
        e,
        prettyDay(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
        [...segments].reverse().map((s) => ({ color: s.color, label: s.label, value: fmt(stack[s.key]) })),
        { label: 'Total', value: fmt(total) },
      );
    hit.addEventListener('mousemove', show);
    hit.addEventListener('focus', show);
    hit.addEventListener('mouseleave', hideTooltip);
    hit.addEventListener('blur', hideTooltip);
    hits.append(hit);
  });
  svg.append(bars, hits);
  container.replaceChildren(svg);
}

// ---------- heatmap ----------

function renderHeatmap() {
  const container = $('heatmap');
  const end = today();
  const start = new Date(end.getTime() - 364 * DAY_MS);
  const gridStart = new Date(start.getTime() - start.getUTCDay() * DAY_MS); // back to Sunday

  const totals = new Map();
  for (const r of rows()) totals.set(r.date, (totals.get(r.date) ?? 0) + sum(r));

  const values = [...totals.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const q = (p) => values[Math.min(values.length - 1, Math.floor(p * values.length))] ?? 0;
  const thresholds = [q(0.25), q(0.5), q(0.75)];
  const level = (v) => (v <= 0 ? 0 : v <= thresholds[0] ? 1 : v <= thresholds[1] ? 2 : v <= thresholds[2] ? 3 : 4);

  const left = 28;
  const topPad = 18;
  const weeks = Math.ceil((end - gridStart) / DAY_MS / 7) + 1;
  // Fill the card on wide screens; scroll horizontally on narrow ones.
  const step = Math.max(14, Math.min(22, Math.floor((container.clientWidth - left) / weeks)));
  const cell = step - 3;
  const width = left + weeks * step;
  const height = topPad + 7 * step;

  const svg = el('svg:svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Tokens per day over the last year' });
  ['Mon', 'Wed', 'Fri'].forEach((label, i) => svg.append(el('svg:text', { x: 0, y: topPad + (i * 2 + 1) * step + 9, text: label })));

  let lastMonth = -1;
  let yearTotal = 0;
  let activeDays = 0;
  for (let w = 0; w < weeks; w++) {
    for (let dow = 0; dow < 7; dow++) {
      const date = new Date(gridStart.getTime() + (w * 7 + dow) * DAY_MS);
      if (date < start || date > end) continue;
      const key = dayStr(date);
      const value = totals.get(key) ?? 0;
      yearTotal += value;
      if (value > 0) activeDays++;
      if (dow === 0 || date.getTime() === start.getTime()) {
        const month = date.getUTCMonth();
        if (month !== lastMonth && date.getUTCDate() <= 7) {
          svg.append(el('svg:text', { x: left + w * step, y: 11, text: date.toLocaleDateString('en', { month: 'short', timeZone: 'UTC' }) }));
          lastMonth = month;
        }
      }
      const rect = el('svg:rect', {
        class: `cell l${level(value)}`,
        x: left + w * step,
        y: topPad + dow * step,
        width: cell,
        height: cell,
        tabindex: value > 0 ? 0 : undefined,
        'aria-label': `${prettyDay(key, { month: 'short', day: 'numeric', year: 'numeric' })}: ${fmt(value)} tokens`,
      });
      const show = (e) => showTooltip(e, prettyDay(key, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), [{ label: 'Tokens', value: fmt(value) }]);
      rect.addEventListener('mousemove', show);
      rect.addEventListener('focus', show);
      rect.addEventListener('mouseleave', hideTooltip);
      rect.addEventListener('blur', hideTooltip);
      svg.append(rect);
    }
  }

  container.replaceChildren(svg);
  container.scrollLeft = container.scrollWidth;
  $('heatmap-total').textContent = `${fmt(yearTotal)} tokens · ${activeDays} active days in the last year`;
}

// ---------- tables ----------

function renderModels(dates) {
  const inRange = new Set(dates);
  const byModel = new Map();
  for (const r of rows()) {
    if (!inRange.has(r.date)) continue;
    const acc = byModel.get(r.model) ?? Object.fromEntries(TOKEN_KEYS.map((k) => [k, 0]));
    for (const k of TOKEN_KEYS) acc[k] += r[k] ?? 0;
    byModel.set(r.model, acc);
  }
  const list = [...byModel].map(([model, t]) => ({ model, ...t, total: sum(t) })).sort((a, b) => b.total - a.total);
  const grand = list.reduce((t, r) => t + r.total, 0);
  const colors = new Map(seriesFor('model').map((s) => [s.key, s.color]));

  $('models-range').textContent = `last ${dates.length} days`;
  $('models').replaceChildren(
    el('thead', {}, el('tr', {}, ['Model', 'Input', 'Cache write', 'Cache read', 'Output', 'Total'].map((h) => el('th', { text: h })))),
    el(
      'tbody',
      {},
      list.length
        ? list.map((r) =>
            el('tr', {}, [
              el('td', {}, [el('i', { class: 'swatch', style: { background: colors.get(r.model) ?? 'var(--s-other)' } }), r.model]),
              ...TOKEN_KEYS.map((k) => el('td', { text: fmt(r[k]) })),
              el('td', {}, [fmt(r.total), el('span', { class: 'share', title: pct(r.total / grand) }, el('b', { style: { width: `${(r.total / grand) * 100}%` } }))]),
            ]),
          )
        : el('tr', {}, el('td', { colspan: 6, class: 'muted', text: 'No usage in this range' })),
    ),
  );
}

function renderAccounts() {
  const accounts = state.data?.accounts ?? [];
  $('accounts').replaceChildren(
    ...accounts.map((a) => {
      const ok = a.status === 'ok';
      const days = new Set(a.usage.map((r) => r.date)).size;
      return el('li', {}, [
        el('span', { class: 'provider', text: a.provider === 'openai' ? 'OpenAI' : 'Anthropic' }),
        el('span', { class: 'name', text: a.label }),
        el('span', { class: `status ${ok ? 'ok' : 'error'}` }, [el('span', { 'aria-hidden': 'true', text: ok ? '✓' : '⚠' }), ok ? 'OK' : 'Error']),
        el('span', { class: 'meta', text: `Last fetched ${relativeTime(a.last_success_at)} · ${days} days of data${a.warnings?.length ? ` · ${a.warnings.join('; ')}` : ''}` }),
        ok ? null : el('span', { class: 'err', text: a.error }),
      ]);
    }),
  );
}

function renderDaily(dates) {
  const inRange = new Set(dates);
  const byDay = new Map();
  for (const r of rows()) {
    if (!inRange.has(r.date)) continue;
    const acc = byDay.get(r.date) ?? Object.fromEntries(TOKEN_KEYS.map((k) => [k, 0]));
    for (const k of TOKEN_KEYS) acc[k] += r[k] ?? 0;
    byDay.set(r.date, acc);
  }
  const costByDay = new Map();
  for (const c of selectedAccounts().flatMap((a) => a.cost ?? [])) costByDay.set(c.date, (costByDay.get(c.date) ?? 0) + c.usd);

  $('daily').replaceChildren(
    el('thead', {}, el('tr', {}, ['Date (UTC)', 'Input', 'Cache write', 'Cache read', 'Output', 'Total', 'Cost'].map((h) => el('th', { text: h })))),
    el(
      'tbody',
      {},
      [...dates].reverse().map((d) => {
        const t = byDay.get(d) ?? Object.fromEntries(TOKEN_KEYS.map((k) => [k, 0]));
        const c = costByDay.get(d);
        return el('tr', {}, [el('td', { text: d }), ...TOKEN_KEYS.map((k) => el('td', { text: full.format(t[k]) })), el('td', { text: full.format(sum(t)) }), el('td', { text: c === undefined ? '–' : usd.format(c) })]);
      }),
    ),
  );
}

// ---------- shell ----------

function renderControls() {
  for (const b of $('range').querySelectorAll('button')) b.setAttribute('aria-pressed', String(Number(b.dataset.days) === state.days));
  for (const b of $('breakdown').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.by === state.by));

  const accounts = state.data?.accounts ?? [];
  if (state.account !== 'all' && !accounts.some((a) => a.id === state.account)) state.account = 'all';
  const select = $('account');
  select.replaceChildren(
    el('option', { value: 'all', text: `All accounts (${accounts.length})` }),
    ...accounts.map((a) => el('option', { value: a.id, text: a.label })),
  );
  select.value = state.account;
}

function renderUpdated() {
  const generated = state.data?.generated_at;
  const next = state.loadedAt ? Math.max(0, Math.ceil((state.loadedAt + REFRESH_MS - Date.now()) / 60000)) : null;
  $('updated').textContent = generated
    ? `Data generated ${relativeTime(generated)}${next !== null ? ` · page re-checks in ${next} min` : ''}`
    : 'No data yet';
}

function render() {
  renderControls();
  renderUpdated();
  const accounts = state.data?.accounts ?? [];
  $('setup').hidden = accounts.length > 0;

  const failed = accounts.filter((a) => a.status !== 'ok');
  const banner = $('banner');
  banner.hidden = failed.length === 0;
  banner.textContent = failed.length ? `${failed.length} account(s) failed on the last refresh: ${failed.map((a) => a.label).join(', ')}. Showing their last good data.` : '';

  const dates = rangeDates(state.days);
  renderStats(dates);
  renderBars(dates);
  renderHeatmap();
  renderModels(dates);
  renderAccounts();
  renderDaily(dates);
}

function savePrefs() {
  try {
    localStorage.setItem('prefs', JSON.stringify({ days: state.days, by: state.by, account: state.account }));
  } catch {}
}

async function load() {
  const button = $('refresh');
  button.classList.add('spinning');
  try {
    const res = await fetch(`api/usage.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.data = await res.json();
    state.loadedAt = Date.now();
    render();
  } catch (err) {
    const banner = $('banner');
    banner.hidden = false;
    banner.textContent = state.data
      ? `Could not refresh (${err.message}). Showing data from ${relativeTime(state.data.generated_at)}.`
      : `Could not load usage data (${err.message}). The first scheduled update may not have run yet.`;
    if (!state.data) render();
  } finally {
    button.classList.remove('spinning');
  }
}

$('range').addEventListener('click', (e) => {
  const days = Number(e.target.closest('button')?.dataset.days);
  if (!days) return;
  state.days = days;
  savePrefs();
  render();
});
$('breakdown').addEventListener('click', (e) => {
  const by = e.target.closest('button')?.dataset.by;
  if (!by) return;
  state.by = by;
  savePrefs();
  render();
});
$('account').addEventListener('change', (e) => {
  state.account = e.target.value;
  savePrefs();
  render();
});
$('refresh').addEventListener('click', load);
$('theme').addEventListener('click', () => {
  const root = document.documentElement;
  const isDark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = isDark ? 'light' : 'dark';
  try {
    localStorage.setItem('theme', root.dataset.theme);
  } catch {}
});

let resizeFrame;
new ResizeObserver(() => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    if (!state.data) return;
    renderBars(rangeDates(state.days));
    renderHeatmap();
  });
}).observe($('bars'));

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.loadedAt && Date.now() - state.loadedAt > REFRESH_MS) load();
});
setInterval(load, REFRESH_MS);
setInterval(renderUpdated, 30_000);
load();

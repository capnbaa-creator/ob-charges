import * as db from './db.js';

const APP_VERSION = '1.2.0';
// Bump together with "version" in codes.json when the starting list changes, so
// phones that already have a stored list pick up the additions (see upgradeConfig).
const CONFIG_VERSION = 3;
const DAY_MS = 86400000;
const DEFAULTS = { retentionDays: 14, idleMinutes: 5, warnDuplicates: true };
const PIN_ITERATIONS = 150000;

const appEl = document.getElementById('app');
const overlaysEl = document.getElementById('overlays');
const toastEl = document.getElementById('toast');

const state = {
  config: null,
  settings: { ...DEFAULTS },
  pin: null,
  locked: false,
  lastActive: Date.now(),
  failedUnlocks: 0,
  lockedOutUntil: 0,
  freshChargeId: null,
  closedHelp: [],
};

/* ---------- small helpers ---------- */

// Set as attributes, because the matching DOM properties are booleans or vary by browser.
const ATTR_ONLY = new Set(['autocorrect', 'spellcheck', 'autocapitalize']);

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (!ATTR_ONLY.has(k) && k in el) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ICONS = {
  back: 'M15 5l-7 7 7 7',
  chevron: 'M9 5l7 7-7 7',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  edit: 'M4 20h4l10-10-4-4L4 16v4zM13.5 6.5l4 4',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  lock: 'M7 11V8a5 5 0 0110 0v3M6 11h12v9H6z',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
};

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function button(label, onclick, cls = '', extra = {}) {
  return h('button', { type: 'button', class: `btn ${cls}`.trim(), onclick, ...extra }, label);
}

function iconButton(name, label, onclick, disabled = false) {
  return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, onclick, disabled }, icon(name));
}

function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, hint && h('span', { class: 'field-hint' }, hint));
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
const haptic = () => { try { navigator.vibrate?.(12); } catch { /* not supported */ } };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------- dates ---------- */

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayYmd = () => ymd(new Date());
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const shiftYmd = (s, days) => { const d = parseYmd(s); d.setDate(d.getDate() + days); return ymd(d); };
const DAY_FMT = { weekday: 'short', month: 'short', day: 'numeric' };
const fmtDate = (s) => parseYmd(s).toLocaleDateString(undefined, DAY_FMT);
const fmtDay = (ts) => new Date(ts).toLocaleDateString(undefined, DAY_FMT);
const fmtTime = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const fmtDateTime = (ts) => `${fmtDay(ts)}, ${fmtTime(ts)}`;
const fmtSheetDate = (s) => { const [y, m, d] = s.split('-'); return `${m}/${d}/${y.slice(2)}`; };

/* Date of birth: typed as digits on the number pad, stored as YYYY-MM-DD. */

const fmtDob = (s) => { const [y, m, d] = s.split('-'); return `${m}/${d}/${y}`; };

// Turns what has been typed so far into MM/DD/YYYY, adding the slashes.
function formatDobTyping(raw) {
  const parts = raw.split(/\D+/);
  let digits = '';
  parts.forEach((p, i) => {
    // "3/" typed with a separator means month 03, not the start of "3x".
    digits += i < parts.length - 1 && i < 2 && p.length === 1 ? `0${p}` : p;
  });
  digits = digits.slice(0, 8);
  let out = digits.slice(0, 2);
  if (digits.length > 2) out += `/${digits.slice(2, 4)}`;
  if (digits.length > 4) out += `/${digits.slice(4)}`;
  return out;
}

// Returns '' for blank, a YYYY-MM-DD string for a real past date, or null if invalid.
function parseDob(text) {
  const digits = text.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length !== 6 && digits.length !== 8) return null;
  const month = Number(digits.slice(0, 2));
  const day = Number(digits.slice(2, 4));
  let year = Number(digits.slice(4));
  if (digits.length === 6) {
    const thisYear = new Date().getFullYear();
    year += Math.floor(thisYear / 100) * 100;
    if (year > thisYear) year -= 100;
  }
  const date = new Date(year, month - 1, day);
  const real = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  if (!real || year < 1900 || date > new Date()) return null;
  return ymd(date);
}

function describeDate(s) {
  if (s === todayYmd()) return `Today, ${fmtDate(s)}`;
  if (s === shiftYmd(todayYmd(), -1)) return `Yesterday, ${fmtDate(s)}`;
  return fmtDate(s);
}

/* ---------- code config ---------- */

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.codes)) {
    throw new Error('That file is not a code list (it has no "codes" array).');
  }
  const str = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
  const groups = [];
  const seen = new Set();
  for (const g of Array.isArray(raw.groups) ? raw.groups : []) {
    const id = str(g?.id, 40);
    const label = str(g?.label, 60);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    // Optional reference note shown under the group's buttons on the patient screen.
    const items = (Array.isArray(g.help?.items) ? g.help.items : []).map((x) => str(x, 300)).filter(Boolean).slice(0, 12);
    const help = items.length ? { title: str(g.help.title, 60) || 'Notes', items } : null;
    groups.push({ id, label, onePerDay: !!g.onePerDay, help });
  }
  if (!seen.has('other')) groups.push({ id: 'other', label: 'Other', onePerDay: false, help: null });
  seen.add('other');
  const codes = raw.codes
    .map((c) => ({
      code: str(c?.code, 12),
      label: str(c?.label, 120),
      button: str(c?.button, 60),
      group: seen.has(str(c?.group, 40)) ? str(c.group, 40) : 'other',
      common: c?.common !== false,
    }))
    .filter((c) => c.label);
  if (!codes.length) throw new Error('That code list is empty.');
  return { version: Math.max(1, Math.floor(Number(raw.version)) || 1), groups, codes };
}

// Brings a list already stored on a phone up to a newer starting list without
// discarding the owner's edits: existing codes are kept as they are, codes and
// groups that are new in the starting list are added, and reference notes are
// filled in where a group has none.
const RETIRED_PLACEHOLDERS = new Set(['Cesarean delivery', '3rd/4th-degree laceration repair', 'Cesarean hysterectomy']);

function upgradeConfig(old, seed) {
  const groups = old.groups.map((g) => {
    const fresh = seed.groups.find((s) => s.id === g.id);
    return { ...g, help: g.help || fresh?.help || null };
  });
  seed.groups.forEach((s, i) => {
    if (groups.some((g) => g.id === s.id)) return;
    const before = i > 0 ? groups.findIndex((g) => g.id === seed.groups[i - 1].id) : -1;
    groups.splice(before + 1, 0, s);
  });

  const have = new Set(old.codes.map((c) => c.code).filter(Boolean));
  const codes = old.codes.filter((c) => c.code || !RETIRED_PLACEHOLDERS.has(c.label));
  for (const c of seed.codes) if (c.code && !have.has(c.code)) codes.push(c);
  const rank = new Map(groups.map((g, i) => [g.id, i]));
  codes.sort((a, b) => (rank.get(a.group) ?? 99) - (rank.get(b.group) ?? 99));

  return { version: seed.version, groups, codes };
}

async function loadSeedConfig() {
  const res = await fetch('./codes.json');
  if (!res.ok) throw new Error('Could not load the starting code list.');
  return normalizeConfig(await res.json());
}

async function saveConfig(config) {
  state.config = config;
  await db.kvSet('config', config);
}

const groupOf = (id) => state.config.groups.find((g) => g.id === id);

function groupedCodes(codes) {
  return state.config.groups
    .map((g) => ({ group: g, codes: codes.filter((c) => c.group === g.id) }))
    .filter((x) => x.codes.length);
}

/* ---------- data operations ---------- */

async function loadShift(shiftId) {
  const shift = await db.get('shifts', shiftId);
  if (!shift) return null;
  const patients = (await db.byIndex('patients', 'shiftId', shiftId)).sort((a, b) => a.createdAt - b.createdAt);
  const lists = await Promise.all(patients.map((p) => db.byIndex('charges', 'patientId', p.id)));
  const byPatient = new Map(patients.map((p, i) => [p.id, lists[i]]));
  return { shift, patients, byPatient, charges: lists.flat() };
}

async function getOpenShift() {
  return (await db.getAll('shifts')).find((s) => s.status === 'open') || null;
}

// A shift that has ended is 'closed' while anything is left to copy and
// 'transferred' once nothing is. Open shifts are left alone.
async function syncShiftStatus(shiftId) {
  const data = await loadShift(shiftId);
  if (!data || data.shift.status === 'open') return;
  const status = data.charges.every((c) => c.transferred) ? 'transferred' : 'closed';
  if (status !== data.shift.status) await db.put('shifts', { ...data.shift, status });
}

const deletesOn = (shift) => (shift.endTime || shift.startTime) + state.settings.retentionDays * DAY_MS;

// Retention: transferred shifts go as soon as the user has left them; anything
// past the retention limit goes regardless. `keepShiftId` is the shift on screen.
async function purge(keepShiftId) {
  const now = Date.now();
  for (const s of await db.getAll('shifts')) {
    if (s.id === keepShiftId) continue;
    if (s.status === 'transferred' || deletesOn(s) < now) await db.deleteShift(s.id);
  }
}

async function startShift() {
  if (await getOpenShift()) return render();
  await db.put('shifts', { id: uid(), startTime: Date.now(), endTime: null, status: 'open' });
  navigator.storage?.persist?.().catch(() => {});
  render();
}

async function endShift(shift) {
  const ok = await confirmDialog({
    title: 'End this shift?',
    body: 'You can still add or fix charges afterwards from the sheet view.',
    ok: 'End shift',
  });
  if (!ok) return;
  await db.put('shifts', { ...shift, status: 'closed', endTime: Date.now() });
  await syncShiftStatus(shift.id);
  go(`/sheet/${shift.id}`);
}

async function reopenShift(shift) {
  if (await getOpenShift()) return toast('Another shift is already open.');
  await db.put('shifts', { ...shift, status: 'open', endTime: null });
  go('/');
}

async function addCharge(patient, def, dateOfService) {
  const existing = await db.byIndex('charges', 'patientId', patient.id);
  if (state.settings.warnDuplicates) {
    const sameDay = existing.filter((c) => c.dateOfService === dateOfService);
    const group = groupOf(def.group);
    const same = sameDay.find((c) => c.code === def.code);
    const clash = group?.onePerDay && sameDay.find((c) => c.group === def.group);
    let body = '';
    if (same) body = `${def.code} is already entered for ${patient.name} on ${fmtDate(dateOfService)}.`;
    else if (clash) body = `${patient.name} already has ${clash.code} on ${fmtDate(dateOfService)}. ${group.label} is normally one code per calendar day.`;
    if (body && !(await confirmDialog({ title: 'Possible duplicate', body, ok: 'Add anyway' }))) return;
  }
  const charge = {
    id: uid(),
    patientId: patient.id,
    code: def.code,
    label: def.label,
    group: def.group,
    dateOfService,
    enteredAt: Date.now(),
    transferred: false,
  };
  await db.put('charges', charge);
  await syncShiftStatus(patient.shiftId);
  state.freshChargeId = charge.id;
  haptic();
  toast(`Added ${charge.code} · ${describeDate(dateOfService)}`, 'Undo', async () => {
    await db.del('charges', charge.id);
    await syncShiftStatus(patient.shiftId);
    render();
  });
  render();
}

async function deleteCharge(charge, patient) {
  await db.del('charges', charge.id);
  await syncShiftStatus(patient.shiftId);
  toast(`Deleted ${charge.code}`, 'Undo', async () => {
    await db.put('charges', charge);
    await syncShiftStatus(patient.shiftId);
    render();
  });
  render();
}

async function setTransferred(charges, value, shiftId) {
  await db.putMany('charges', charges.map((c) => ({ ...c, transferred: value })));
  await syncShiftStatus(shiftId);
  render();
}

/* ---------- overlays: bottom sheets, dialogs, toast ---------- */

function openModal(build, { kind = 'sheet', onClose } = {}) {
  const backdrop = h('div', { class: `backdrop ${kind}-backdrop` });
  const panel = h('div', { class: kind, role: 'dialog', 'aria-modal': 'true' });
  const previous = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
    if (previous?.isConnected) previous.focus?.();
  };
  const onKey = (e) => { if (e.key === 'Escape' && overlaysEl.lastElementChild === backdrop) close(); };
  // Close only on a press that both starts and ends on the backdrop, so the
  // finger lifting after a long-press does not dismiss the sheet it just opened.
  let pressedBackdrop = false;
  backdrop.addEventListener('pointerdown', (e) => { pressedBackdrop = e.target === backdrop; });
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop && pressedBackdrop) close(); });
  backdrop.cleanup = close;
  document.addEventListener('keydown', onKey);
  panel.append(...[build(close)].flat(Infinity).filter(Boolean));
  backdrop.append(panel);
  overlaysEl.append(backdrop);
  (panel.querySelector('[data-autofocus]') || panel.querySelector('button, input, select'))?.focus?.();
  return close;
}

function closeOverlays() {
  for (const el of [...overlaysEl.children]) el.cleanup?.();
}

function confirmDialog({ title, body, ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    openModal((close) => [
      h('h2', null, title),
      body && h('p', null, body),
      h('div', { class: 'btn-row' },
        button(cancel, close),
        button(ok, () => { answer = true; close(); }, danger ? 'danger' : 'primary')),
    ], { kind: 'dialog', onClose: () => resolve(answer) });
  });
}

let toastTimer;
function hideToast() {
  clearTimeout(toastTimer);
  toastEl.classList.remove('show');
}
function toast(message, actionLabel, action) {
  toastEl.replaceChildren(h('span', null, message));
  if (actionLabel) toastEl.append(h('button', { type: 'button', onclick: () => { hideToast(); action(); } }, actionLabel));
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, actionLabel ? 6000 : 3000);
}

/* ---------- gestures ---------- */

// Tap fires onTap; holding for half a second fires onLong instead.
function pressable(el, { onTap, onLong }) {
  let timer = null;
  let held = false;
  let x = 0;
  let y = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', (e) => {
    held = false;
    x = e.clientX;
    y = e.clientY;
    cancel();
    timer = setTimeout(() => { timer = null; held = true; haptic(); onLong(); }, 500);
  });
  el.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel(); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(type, cancel);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', () => {
    if (held) { held = false; return; }
    onTap();
  });
}

// Drag a row left past the threshold to delete it; a plain tap still clicks.
function swipeToDelete(row, inner, onDelete) {
  const THRESHOLD = 96;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let tracking = false;
  let horizontal = false;
  let swiped = false;

  const settle = () => {
    row.classList.remove('dragging');
    inner.style.transform = '';
    setTimeout(() => row.classList.remove('revealed', 'armed'), 200);
  };

  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startX = e.clientX;
    startY = e.clientY;
    dx = 0;
    tracking = true;
    horizontal = false;
    swiped = false;
  });
  row.addEventListener('pointermove', (e) => {
    if (!tracking) return;
    const mx = e.clientX - startX;
    const my = e.clientY - startY;
    if (!horizontal) {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      if (Math.abs(my) > Math.abs(mx)) { tracking = false; return; }
      horizontal = true;
      swiped = true;
      row.setPointerCapture?.(e.pointerId);
      row.classList.add('dragging', 'revealed');
    }
    dx = Math.min(0, mx);
    inner.style.transform = `translateX(${dx}px)`;
    row.classList.toggle('armed', dx < -THRESHOLD);
  });
  const end = () => {
    if (!tracking) return;
    tracking = false;
    if (!horizontal) return;
    if (dx < -THRESHOLD) {
      row.classList.remove('dragging');
      inner.style.transform = 'translateX(-100%)';
      setTimeout(onDelete, 160);
    } else {
      settle();
    }
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', () => { if (tracking && horizontal) { tracking = false; settle(); } tracking = false; });
  row.addEventListener('click', (e) => {
    if (swiped) { e.stopPropagation(); e.preventDefault(); swiped = false; }
  }, true);
}

/* ---------- routing and rendering ---------- */

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'add') return { name: 'add' };
  if (parts[0] === 'p' && parts[1]) return { name: 'patient', id: parts[1] };
  if (parts[0] === 'sheet' && parts[1]) return { name: 'sheet', id: parts[1] };
  if (parts[0] === 'settings') return { name: 'settings' };
  return { name: 'home' };
}

function go(path) {
  if (location.hash === `#${path}`) render();
  else location.hash = path;
}

let renderSeq = 0;
let lastRouteKey = '';

async function render() {
  const seq = ++renderSeq;
  if (state.locked) {
    closeOverlays();
    hideToast();
    appEl.replaceChildren(viewLock());
    appEl.querySelector('[data-autofocus]')?.focus();
    lastRouteKey = 'lock';
    return;
  }
  const route = parseRoute();
  const key = `${route.name}:${route.id || ''}`;
  try {
    let keep = null;
    if (route.name === 'sheet') keep = route.id;
    else if (route.name === 'patient') keep = (await db.get('patients', route.id))?.shiftId ?? null;
    await purge(keep);
    const view = await VIEWS[route.name](route);
    if (seq !== renderSeq || state.locked) return;
    const y = key === lastRouteKey ? window.scrollY : 0;
    appEl.replaceChildren(view);
    window.scrollTo(0, y);
    if (key !== lastRouteKey) appEl.querySelector('[data-autofocus]')?.focus();
    lastRouteKey = key;
  } catch (err) {
    console.error(err);
    if (seq === renderSeq) appEl.replaceChildren(viewMessage('Something went wrong', err?.message || String(err)));
  }
}

function topbar({ title, sub, back, actions }) {
  return h('header', { class: 'topbar' },
    back && h('a', { class: 'icon-btn', href: `#${back}`, 'aria-label': 'Back' }, icon('back')),
    h('div', { class: 'topbar-titles' }, h('h1', null, title), sub && h('p', null, sub)),
    actions && h('div', { class: 'topbar-actions' }, actions));
}

function viewMessage(title, body, back = '/') {
  return h('main', { class: 'screen' },
    topbar({ title, back }),
    h('div', { class: 'content' }, h('p', { class: 'empty' }, body)));
}

/* ---------- shift screen ---------- */

async function viewHome() {
  const shifts = (await db.getAll('shifts')).sort((a, b) => b.startTime - a.startTime);
  const open = shifts.find((s) => s.status === 'open');
  const waiting = (await Promise.all(shifts.filter((s) => s.status !== 'open').map((s) => loadShift(s.id)))).filter(Boolean);
  const settingsBtn = h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': 'Settings' }, icon('settings'));

  const waitingSection = waiting.length > 0 && h('section', { class: 'block' },
    h('h2', { class: 'block-title' }, 'Waiting to be copied to the sheet'),
    h('ul', { class: 'list' }, waiting.map(({ shift, charges }) => {
      const left = charges.filter((c) => !c.transferred).length;
      return h('li', null, h('a', { class: 'row', href: `#/sheet/${shift.id}` },
        h('span', { class: 'row-main' },
          h('span', { class: 'row-title' }, `Shift of ${fmtDay(shift.startTime)}`),
          h('span', { class: 'row-sub' }, `${left} of ${charges.length} left to transfer · auto-deletes ${fmtDay(deletesOn(shift))}`)),
        icon('chevron')));
    })));

  if (!open) {
    return h('main', { class: 'screen' },
      topbar({ title: 'OB Charges', actions: settingsBtn }),
      h('div', { class: 'content' },
        h('div', { class: 'hero' },
          h('h2', null, 'No shift in progress'),
          h('p', null, 'Start a shift to log patients and charges. Everything stays on this phone.'),
          button('Start shift', startShift, 'primary big')),
        waitingSection));
  }

  const { patients, byPatient } = await loadShift(open.id);
  return h('main', { class: 'screen has-actionbar' },
    topbar({ title: 'On call', sub: `Started ${fmtDateTime(open.startTime)}`, actions: settingsBtn }),
    h('div', { class: 'content' },
      patients.length
        ? h('ul', { class: 'list' }, patients.map((p) => {
          const n = byPatient.get(p.id).length;
          return h('li', null, h('a', { class: 'row', href: `#/p/${p.id}` },
            h('span', { class: 'row-main' },
              h('span', { class: 'row-title' }, p.name),
              patientDetail(p) && h('span', { class: 'row-sub' }, patientDetail(p))),
            h('span', { class: `count${n ? '' : ' zero'}` }, n ? plural(n, 'charge') : 'No charges'),
            icon('chevron')));
        }))
        : h('p', { class: 'empty' }, 'No patients on this shift yet.'),
      h('div', { class: 'btn-row' },
        h('a', { class: 'btn', href: `#/sheet/${open.id}` }, 'Sheet view'),
        button('End shift', () => endShift(open))),
      waitingSection),
    h('div', { class: 'actionbar' },
      h('a', { class: 'btn primary big', href: '#/add' }, icon('plus'), 'Add patient')));
}

/* ---------- add / edit patient ---------- */

function patientInputs(patient = {}) {
  const common = { class: 'control', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false' };
  const dob = h('input', {
    type: 'text', ...common, inputMode: 'numeric', pattern: '[0-9/]*', placeholder: 'MM/DD/YYYY',
    value: patient.dob ? fmtDob(patient.dob) : '', maxLength: 10, enterKeyHint: 'next',
    oninput: () => { dob.value = formatDobTyping(dob.value); },
  });
  return {
    name: h('input', { type: 'text', ...common, autocapitalize: 'words', value: patient.name || '', maxLength: 80, enterKeyHint: 'next' }),
    dob,
    mrn: h('input', { type: 'text', ...common, autocapitalize: 'characters', value: patient.mrn || '', maxLength: 40, enterKeyHint: 'done' }),
    note: h('input', { type: 'text', ...common, value: patient.note || '', maxLength: 120, enterKeyHint: 'done' }),
  };
}

// Reads the patient form. Returns the values to save, or sets the error text,
// focuses the field at fault and returns null.
function readPatientInputs(f, error) {
  const name = f.name.value.trim();
  if (!name) { error.textContent = 'Enter a name.'; f.name.focus(); return null; }
  const dob = parseDob(f.dob.value);
  if (dob === null) { error.textContent = 'Enter the date of birth as MM/DD/YYYY, or leave it blank.'; f.dob.focus(); return null; }
  return { name, dob, mrn: f.mrn.value.trim(), note: f.note.value.trim() };
}

// One line of identifiers under or beside a patient's name.
const patientDetail = (p) => [p.dob && `DOB ${fmtDob(p.dob)}`, p.mrn].filter(Boolean).join(' · ');

async function viewAdd() {
  const open = await getOpenShift();
  if (!open) return viewMessage('Add patient', 'Start a shift before adding patients.');
  const f = patientInputs();
  f.name.dataset.autofocus = '';
  const error = h('p', { class: 'form-error', role: 'alert' });
  const form = h('form', {
    class: 'form',
    onsubmit: async (e) => {
      e.preventDefault();
      const values = readPatientInputs(f, error);
      if (!values) return;
      await db.put('patients', { id: uid(), shiftId: open.id, ...values, createdAt: Date.now() });
      go('/');
    },
  },
  field('Name', f.name),
  field('Date of birth', f.dob),
  field('MRN or room', f.mrn),
  field('Note', f.note, 'Optional, for example the diagnosis. Shown on the sheet view.'),
  error,
  h('button', { type: 'submit', class: 'btn primary big' }, 'Save patient'));
  return h('main', { class: 'screen' }, topbar({ title: 'Add patient', back: '/' }), h('div', { class: 'content' }, form));
}

function openEditPatient(patient, backPath) {
  openModal((close) => {
    const f = patientInputs(patient);
    const error = h('p', { class: 'form-error', role: 'alert' });
    return [
      h('h2', null, 'Edit patient'),
      h('form', {
        class: 'form',
        onsubmit: async (e) => {
          e.preventDefault();
          const values = readPatientInputs(f, error);
          if (!values) return;
          await db.put('patients', { ...patient, ...values });
          close();
          render();
        },
      },
      field('Name', f.name),
      field('Date of birth', f.dob),
      field('MRN or room', f.mrn),
      field('Note', f.note),
      error,
      h('div', { class: 'btn-row' }, button('Cancel', close), h('button', { type: 'submit', class: 'btn primary' }, 'Save'))),
      button('Delete patient and charges', async () => {
        const ok = await confirmDialog({
          title: `Delete ${patient.name}?`,
          body: 'This removes the patient and every charge entered for them. It cannot be undone.',
          ok: 'Delete',
          danger: true,
        });
        if (!ok) return;
        await db.deletePatient(patient.id);
        await syncShiftStatus(patient.shiftId);
        close();
        go(backPath);
      }, 'link danger'),
    ];
  });
}

/* ---------- patient screen ---------- */

// Reference note under a group's buttons (for example the criteria for
// "straightforward"). It starts open; closing it is remembered on this phone.
function helpNote(group) {
  const details = h('details', { class: 'help', open: !state.closedHelp.includes(group.id) },
    h('summary', null, group.help.title),
    h('ul', null, group.help.items.map((item) => h('li', null, item))));
  details.addEventListener('toggle', () => {
    const closed = state.closedHelp.filter((id) => id !== group.id);
    if (!details.open) closed.push(group.id);
    state.closedHelp = closed;
    db.kvSet('closedHelp', closed);
  });
  return details;
}

async function viewPatient({ id }) {
  const patient = await db.get('patients', id);
  if (!patient) return viewMessage('Patient', 'That patient is no longer on this phone.');
  const shift = await db.get('shifts', patient.shiftId);
  const backPath = shift?.status === 'open' ? '/' : `/sheet/${patient.shiftId}`;
  const charges = (await db.byIndex('charges', 'patientId', id))
    .sort((a, b) => b.dateOfService.localeCompare(a.dateOfService) || b.enteredAt - a.enteredAt);
  const usable = state.config.codes.filter((c) => c.code);

  const groups = groupedCodes(usable.filter((c) => c.common)).map(({ group, codes }) =>
    h('section', { class: 'svc-group' },
      h('h2', { class: 'block-title' }, group.label),
      h('div', { class: `svc-grid${codes.length === 3 ? ' three' : ''}` }, codes.map((def) => {
        const el = h('button', { type: 'button', class: 'svc' },
          h('span', { class: 'svc-code' }, def.code),
          h('span', { class: 'svc-label' }, def.button || def.label));
        pressable(el, {
          onTap: () => addCharge(patient, def, todayYmd()),
          onLong: () => openChargeSheet(patient, def),
        });
        return el;
      })),
      group.help && helpNote(group)));

  const byDate = new Map();
  for (const c of charges) {
    if (!byDate.has(c.dateOfService)) byDate.set(c.dateOfService, []);
    byDate.get(c.dateOfService).push(c);
  }
  const chargeList = [...byDate].map(([date, list]) => h('div', { class: 'charge-day' },
    h('h3', null, describeDate(date)),
    list.map((c) => {
      const inner = h('button', { type: 'button', class: 'charge-inner', onclick: () => openEditCharge(c, patient) },
        h('span', { class: 'charge-code' }, c.code),
        h('span', { class: 'charge-text' },
          h('span', null, c.label),
          h('span', { class: 'row-sub' }, `Entered ${fmtTime(c.enteredAt)}${c.transferred ? ' · transferred' : ''}`)));
      const row = h('div', { class: `charge${c.id === state.freshChargeId ? ' fresh' : ''}` },
        h('span', { class: 'charge-delete', 'aria-hidden': 'true' }, 'Delete'),
        inner);
      swipeToDelete(row, inner, () => deleteCharge(c, patient));
      return row;
    })));
  state.freshChargeId = null;

  return h('main', { class: 'screen' },
    topbar({
      title: patient.name,
      sub: [patientDetail(patient), patient.note].filter(Boolean).join(' · '),
      back: backPath,
      actions: iconButton('edit', 'Edit patient', () => openEditPatient(patient, backPath)),
    }),
    h('div', { class: 'content' },
      usable.length
        ? [
          h('p', { class: 'hint' }, `Tap to add a charge dated today (${fmtDate(todayYmd())}). Press and hold for another date.`),
          groups,
          button('Other code or date', () => openChargeSheet(patient, null), 'wide'),
        ]
        : h('p', { class: 'empty' }, 'No charge codes are set up. Add them in Settings.'),
      h('section', { class: 'block' },
        h('h2', { class: 'block-title' }, charges.length ? `Charges (${charges.length})` : 'Charges'),
        charges.length
          ? [chargeList, h('p', { class: 'hint' }, 'Swipe a charge left to delete it. Tap it to change the date.')]
          : h('p', { class: 'empty' }, 'Nothing entered yet.'))));
}

function dateControl(value) {
  const input = h('input', { type: 'date', class: 'control', value, max: todayYmd(), required: true });
  const chips = h('div', { class: 'chips' },
    button('Today', () => { input.value = todayYmd(); }, 'chip'),
    button('Yesterday', () => { input.value = shiftYmd(todayYmd(), -1); }, 'chip'));
  return { input, chips };
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value <= todayYmd();
}

function openChargeSheet(patient, preselect) {
  const usable = state.config.codes.filter((c) => c.code);
  openModal((close) => {
    const select = h('select', { class: 'control' }, groupedCodes(usable).map(({ group, codes }) =>
      h('optgroup', { label: group.label }, codes.map((c) => h('option', { value: String(usable.indexOf(c)) }, `${c.code}  ${c.label}`)))));
    if (preselect) select.value = String(usable.indexOf(preselect));
    const date = dateControl(todayYmd());
    const error = h('p', { class: 'form-error', role: 'alert' });
    return [
      h('h2', null, 'Add charge'),
      h('p', { class: 'sheet-sub' }, patient.name),
      field('Code', select),
      field('Date of service', date.input),
      date.chips,
      error,
      h('div', { class: 'btn-row' },
        button('Cancel', close),
        button('Add charge', () => {
          if (!validDate(date.input.value)) { error.textContent = 'Pick a date of service that is not in the future.'; return; }
          close();
          addCharge(patient, usable[Number(select.value)], date.input.value);
        }, 'primary')),
    ];
  });
}

function openEditCharge(charge, patient) {
  openModal((close) => {
    const date = dateControl(charge.dateOfService);
    const error = h('p', { class: 'form-error', role: 'alert' });
    return [
      h('h2', null, `${charge.code}`),
      h('p', { class: 'sheet-sub' }, `${charge.label} · ${patient.name}`),
      field('Date of service', date.input),
      date.chips,
      error,
      h('div', { class: 'btn-row' },
        button('Cancel', close),
        button('Save date', async () => {
          if (!validDate(date.input.value)) { error.textContent = 'Pick a date of service that is not in the future.'; return; }
          await db.put('charges', { ...charge, dateOfService: date.input.value });
          close();
          render();
        }, 'primary')),
      button('Delete this charge', () => { close(); deleteCharge(charge, patient); }, 'link danger'),
    ];
  });
}

/* ---------- sheet view ---------- */
// Laid out to be copied onto the paper billing sheet: one block per patient,
// then date of service, code and label. Re-order here once the sheet is scanned.

async function viewSheet({ id }) {
  const data = await loadShift(id);
  if (!data) return viewMessage('Billing sheet', 'That shift is no longer on this phone.');
  const { shift, patients, byPatient, charges } = data;
  const total = charges.length;
  const done = charges.filter((c) => c.transferred).length;
  const anotherOpen = shift.status !== 'open' && !!(await getOpenShift());
  const order = new Map(state.config.codes.map((c, i) => [c.code, i]));
  const rank = (c) => (order.has(c.code) ? order.get(c.code) : 9999);
  const withCharges = patients.filter((p) => byPatient.get(p.id).length);
  const without = patients.filter((p) => !byPatient.get(p.id).length);

  const bodies = withCharges.map((p) => {
    const rows = [...byPatient.get(p.id)]
      .sort((a, b) => a.dateOfService.localeCompare(b.dateOfService) || rank(a) - rank(b) || a.enteredAt - b.enteredAt);
    return h('tbody', null,
      h('tr', { class: 'sheet-patient' },
        h('th', { colSpan: 4, scope: 'rowgroup' },
          h('a', { href: `#/p/${p.id}` },
            h('span', { class: 'sheet-name' }, p.name),
            p.dob && h('span', { class: 'sheet-dob' }, `DOB ${fmtDob(p.dob)}`),
            p.mrn && h('span', { class: 'sheet-mrn' }, p.mrn),
            p.note && h('span', { class: 'sheet-note' }, p.note)))),
      rows.map((c) => {
        const box = h('input', {
          type: 'checkbox',
          checked: c.transferred,
          'aria-label': `Transferred: ${p.name}, ${fmtDate(c.dateOfService)}, ${c.code}`,
          onchange: () => setTransferred([c], box.checked, shift.id),
        });
        return h('tr', {
          class: `sheet-row${c.transferred ? ' done' : ''}`,
          onclick: (e) => { if (e.target !== box) setTransferred([c], !c.transferred, shift.id); },
        },
        h('td', { class: 'c-check' }, box),
        h('td', { class: 'c-date' }, fmtSheetDate(c.dateOfService)),
        h('td', { class: 'c-code' }, c.code),
        h('td', { class: 'c-label' }, c.label));
      }));
  });

  let banner = null;
  if (shift.status === 'open') {
    banner = h('p', { class: 'banner' }, 'This shift is still open. End it when you are ready to copy everything across.');
  } else if (shift.status === 'transferred') {
    banner = h('p', { class: 'banner good' }, total
      ? 'Everything is marked transferred. This shift is deleted from this phone when you leave this screen.'
      : 'No charges on this shift. It is removed from this phone when you leave this screen.');
  }

  const markAll = async () => {
    const left = charges.filter((c) => !c.transferred);
    const ok = await confirmDialog({
      title: `Mark ${left.length} ${left.length === 1 ? 'entry' : 'entries'} transferred?`,
      body: shift.status === 'open'
        ? 'Do this once they are on the paper sheet.'
        : 'Do this once they are on the paper sheet. The shift is deleted from this phone when you leave this screen.',
      ok: 'Mark all',
    });
    if (ok) setTransferred(left, true, shift.id);
  };

  return h('main', { class: 'screen has-actionbar' },
    topbar({
      title: 'Billing sheet',
      sub: shift.endTime ? `${fmtDateTime(shift.startTime)} to ${fmtDateTime(shift.endTime)}` : `Started ${fmtDateTime(shift.startTime)}`,
      back: '/',
    }),
    h('div', { class: 'content' },
      banner,
      total
        ? h('table', { class: 'sheet-table' },
          h('thead', null, h('tr', null,
            h('th', { class: 'c-check', scope: 'col' }, h('span', { class: 'visually-hidden' }, 'Transferred')),
            h('th', { scope: 'col' }, 'DOS'),
            h('th', { scope: 'col' }, 'Code'),
            h('th', { scope: 'col' }, 'Service'))),
          bodies)
        : h('p', { class: 'empty' }, 'No charges were entered on this shift.'),
      without.length > 0 && h('p', { class: 'hint' }, `No charges entered for: ${without.map((p) => p.name).join(', ')}.`),
      h('div', { class: 'btn-row' },
        shift.status === 'open' && button('End shift', () => endShift(shift)),
        shift.status !== 'open' && !anotherOpen && button('Reopen shift', () => reopenShift(shift)),
        button('Delete shift', async () => {
          const ok = await confirmDialog({
            title: 'Delete this shift now?',
            body: `This removes ${plural(patients.length, 'patient')} and ${plural(total, 'charge')} from this phone. It cannot be undone.`,
            ok: 'Delete',
            danger: true,
          });
          if (!ok) return;
          await db.deleteShift(shift.id);
          go('/');
        }, 'danger-outline'))),
    h('div', { class: 'actionbar' },
      h('p', { class: 'progress' }, total ? `${done} of ${total} transferred` : 'Nothing to transfer'),
      button('Mark all transferred', markAll, 'primary big', { disabled: done === total })));
}

/* ---------- settings ---------- */

async function viewSettings() {
  const cfg = state.config;
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted().catch(() => null) : null;
  const canPin = !!globalThis.crypto?.subtle;
  const last = cfg.codes.length - 1;

  const moveCode = async (i, by) => {
    const codes = [...cfg.codes];
    [codes[i], codes[i + by]] = [codes[i + by], codes[i]];
    await saveConfig({ ...cfg, codes });
    render();
  };

  const codeList = h('ul', { class: 'list codes' }, cfg.codes.map((c, i) => h('li', { class: 'code-item' },
    h('button', { type: 'button', class: 'code-main', onclick: () => openCodeEditor(i) },
      h('span', { class: `code-num${c.code ? '' : ' missing'}` }, c.code || 'No code'),
      h('span', { class: 'row-main' },
        h('span', null, c.label),
        h('span', { class: 'row-sub' }, `${groupOf(c.group)?.label || 'Other'}${c.common ? '' : ' · not a button'}`))),
    iconButton('up', `Move ${c.label} up`, () => moveCode(i, -1), i === 0),
    iconButton('down', `Move ${c.label} down`, () => moveCode(i, 1), i === last))));

  const importInput = h('input', {
    type: 'file',
    accept: '.json,application/json',
    class: 'visually-hidden',
    tabIndex: -1,
    onchange: async () => {
      const file = importInput.files[0];
      importInput.value = '';
      if (!file) return;
      try {
        const next = normalizeConfig(JSON.parse(await file.text()));
        const ok = await confirmDialog({
          title: 'Replace the code list?',
          body: `The file has ${plural(next.codes.length, 'code')}. Charges already entered keep the code and label they were saved with.`,
          ok: 'Replace',
        });
        if (!ok) return;
        // Stamp it current so the next launch does not merge the starting list back in.
        await saveConfig({ ...next, version: CONFIG_VERSION });
        toast('Code list imported');
        render();
      } catch (err) {
        toast(err instanceof SyntaxError ? 'That file is not valid JSON.' : err.message);
      }
    },
  });

  const retention = h('input', {
    type: 'number', class: 'control narrow', inputMode: 'numeric', min: 1, max: 90, value: state.settings.retentionDays,
    onchange: async () => {
      const n = Math.min(90, Math.max(1, Math.round(Number(retention.value)) || DEFAULTS.retentionDays));
      retention.value = n;
      state.settings.retentionDays = n;
      await db.kvSet('retentionDays', n);
      toast(`Shifts are deleted after ${plural(n, 'day')}`);
    },
  });

  const warn = h('input', {
    type: 'checkbox', checked: state.settings.warnDuplicates,
    onchange: async () => {
      state.settings.warnDuplicates = warn.checked;
      await db.kvSet('warnDuplicates', warn.checked);
    },
  });

  const idle = h('select', {
    class: 'control narrow',
    onchange: async () => {
      state.settings.idleMinutes = Number(idle.value);
      await db.kvSet('idleMinutes', state.settings.idleMinutes);
    },
  }, [1, 2, 5, 10, 15].map((m) => h('option', { value: String(m) }, `${m} min`)));
  idle.value = String(state.settings.idleMinutes);

  return h('main', { class: 'screen' },
    topbar({ title: 'Settings', back: '/' }),
    h('div', { class: 'content' },

      h('section', { class: 'block' },
        h('h2', { class: 'block-title' }, 'Charge codes'),
        h('p', { class: 'hint' }, 'The paper billing sheet is the source of truth. Check every code against it. Entries without a code stay hidden until one is filled in.'),
        codeList,
        button('Add a code', () => openCodeEditor(null), 'wide'),
        h('div', { class: 'btn-row' },
          button('Export', exportConfig),
          button('Import', () => importInput.click())),
        importInput,
        button('Reset to the starting list', async () => {
          const ok = await confirmDialog({ title: 'Reset the code list?', body: 'Your edits to the code list are replaced with the list the app shipped with.', ok: 'Reset', danger: true });
          if (!ok) return;
          try {
            await saveConfig(await loadSeedConfig());
            render();
          } catch (err) { toast(err.message); }
        }, 'link')),

      h('section', { class: 'block' },
        h('h2', { class: 'block-title' }, 'Groups and reference notes'),
        h('p', { class: 'hint' }, 'A note appears under its group’s buttons on the patient screen. Tap a group to edit its name or note.'),
        h('ul', { class: 'list' }, cfg.groups.map((g, i) => h('li', null,
          h('button', { type: 'button', class: 'row row-btn', onclick: () => openGroupEditor(i) },
            h('span', { class: 'row-main' },
              h('span', { class: 'row-title' }, g.label),
              h('span', { class: 'row-sub' }, g.help ? `Note: ${g.help.title}` : 'No note')),
            icon('chevron')))))),

      h('section', { class: 'block' },
        h('h2', { class: 'block-title' }, 'Charge entry'),
        h('label', { class: 'setting' },
          h('span', { class: 'row-main' },
            h('span', null, 'Warn on likely duplicates'),
            h('span', { class: 'row-sub' }, 'Same code twice, or two labor, postpartum or discharge codes, for one patient on one date.')),
          warn)),

      h('section', { class: 'block' },
        h('h2', { class: 'block-title' }, 'Retention'),
        h('label', { class: 'setting' },
          h('span', { class: 'row-main' },
            h('span', null, 'Delete shifts after (days)'),
            h('span', { class: 'row-sub' }, 'Counted from the end of the shift. Fully transferred shifts are deleted sooner, when you leave the sheet view.')),
          retention),
        h('div', { class: 'setting' },
          h('span', { class: 'row-main' },
            h('span', null, 'Protected storage'),
            h('span', { class: 'row-sub' }, persisted === true
              ? 'On. The browser will not clear this app’s data on its own.'
              : persisted === false
                ? 'Not granted. The browser may clear data if the app goes unused for weeks or the phone runs low on space.'
                : 'This browser does not report it.')),
          persisted === false && button('Ask', async () => {
            const ok = await navigator.storage.persist().catch(() => false);
            toast(ok ? 'Storage is now protected' : 'The browser did not grant it. Installing to the home screen usually helps.');
            render();
          })),
        button('Delete all patient data now', async () => {
          const ok = await confirmDialog({ title: 'Delete all patient data?', body: 'Every shift, patient and charge is removed from this phone. Settings and the code list are kept. It cannot be undone.', ok: 'Delete all', danger: true });
          if (!ok) return;
          await db.clearPatientData();
          toast('All patient data deleted');
          render();
        }, 'link danger')),

      h('section', { class: 'block' },
        h('h2', { class: 'block-title' }, 'PIN lock'),
        h('p', { class: 'hint' }, 'A screen lock on top of the phone’s own passcode. It does not add encryption.'),
        !canPin && h('p', { class: 'banner' }, 'PIN lock needs the app to be opened over HTTPS.'),
        canPin && (state.pin
          ? [
            h('label', { class: 'setting' }, h('span', { class: 'row-main' }, h('span', null, 'Lock after idle for')), idle),
            h('div', { class: 'btn-row' },
              button('Change PIN', () => openPinEditor('change')),
              button('Remove PIN', () => openPinEditor('remove'))),
            button('Lock now', lock, 'link'),
          ]
          : button('Set a PIN', () => openPinEditor('set'), 'wide'))),

      h('section', { class: 'block' },
        h('h2', { class: 'block-title' }, 'About'),
        h('p', { class: 'hint' }, `Version ${APP_VERSION}. Offline copy: ${navigator.serviceWorker?.controller ? 'ready' : 'not yet active, reopen the app once while online'}. Patient data is stored only on this phone and is never sent anywhere.`))));
}

function openCodeEditor(index) {
  const cfg = state.config;
  const existing = index == null ? null : cfg.codes[index];
  openModal((close) => {
    const text = { class: 'control', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false' };
    const code = h('input', { type: 'text', ...text, autocapitalize: 'characters', value: existing?.code || '', maxLength: 12 });
    const label = h('input', { type: 'text', ...text, value: existing?.label || '', maxLength: 120 });
    const btn = h('input', { type: 'text', ...text, value: existing?.button || '', maxLength: 60 });
    const group = h('select', { class: 'control' }, cfg.groups.map((g) => h('option', { value: g.id }, g.label)));
    group.value = existing?.group || 'other';
    const common = h('input', { type: 'checkbox', checked: existing ? existing.common : true });
    const error = h('p', { class: 'form-error', role: 'alert' });
    return [
      h('h2', null, existing ? 'Edit code' : 'Add a code'),
      h('form', {
        class: 'form',
        onsubmit: async (e) => {
          e.preventDefault();
          const next = { code: code.value.trim(), label: label.value.trim(), button: btn.value.trim(), group: group.value, common: common.checked };
          if (!next.label) { error.textContent = 'Enter the label as it appears on the billing sheet.'; return; }
          const codes = [...cfg.codes];
          if (existing) codes[index] = next; else codes.push(next);
          await saveConfig({ ...cfg, codes });
          close();
          render();
        },
      },
      field('Code', code, 'Leave blank to keep this entry hidden until you have the number.'),
      field('Label on the billing sheet', label),
      field('Short button text', btn, 'Optional. Shown under the code on the patient screen.'),
      field('Group', group),
      h('label', { class: 'setting' }, h('span', { class: 'row-main' }, h('span', null, 'Show as a button'), h('span', { class: 'row-sub' }, 'Off keeps it under “Other code or date”.')), common),
      error,
      h('div', { class: 'btn-row' }, button('Cancel', close), h('button', { type: 'submit', class: 'btn primary' }, 'Save'))),
      existing && button('Delete this code', async () => {
        await saveConfig({ ...cfg, codes: cfg.codes.filter((_, i) => i !== index) });
        close();
        render();
      }, 'link danger'),
    ];
  });
}

function openGroupEditor(index) {
  const cfg = state.config;
  const group = cfg.groups[index];
  openModal((close) => {
    const text = { class: 'control', autocomplete: 'off', spellcheck: 'false' };
    const label = h('input', { type: 'text', ...text, value: group.label, maxLength: 60 });
    const title = h('input', { type: 'text', ...text, value: group.help?.title || '', maxLength: 60 });
    const items = h('textarea', { ...text, class: 'control area', rows: 7, value: (group.help?.items || []).join('\n') });
    const error = h('p', { class: 'form-error', role: 'alert' });
    return [
      h('h2', null, 'Edit group'),
      h('form', {
        class: 'form',
        onsubmit: async (e) => {
          e.preventDefault();
          if (!label.value.trim()) { error.textContent = 'Enter a name for the group.'; return; }
          const lines = items.value.split('\n').map((s) => s.trim().slice(0, 300)).filter(Boolean).slice(0, 12);
          const help = lines.length ? { title: title.value.trim() || 'Notes', items: lines } : null;
          const groups = cfg.groups.map((g, i) => (i === index ? { ...g, label: label.value.trim(), help } : g));
          await saveConfig({ ...cfg, groups });
          close();
          render();
        },
      },
      field('Group name', label),
      field('Note heading', title),
      field('Note lines', items, 'One point per line. Leave empty for no note.'),
      error,
      h('div', { class: 'btn-row' }, button('Cancel', close), h('button', { type: 'submit', class: 'btn primary' }, 'Save'))),
    ];
  });
}

async function exportConfig() {
  const name = 'ob-charge-codes.json';
  const json = JSON.stringify(state.config, null, 2);
  const file = new File([json], name, { type: 'application/json' });
  // On the phone the share sheet (Save to Files, AirDrop, Mail) is the reliable
  // way to get a file out; a download link does nothing useful in a home-screen app.
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    const data = navigator.canShare?.({ files: [file] }) ? { files: [file] } : { title: name, text: json };
    try {
      await navigator.share(data);
    } catch (err) {
      if (err?.name !== 'AbortError') toast('Could not open the share sheet.');
    }
    return;
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ---------- PIN lock ---------- */

const toB64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derivePin(pin, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return toB64(new Uint8Array(bits));
}

async function makePin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toB64(salt), iterations: PIN_ITERATIONS, hash: await derivePin(pin, salt, PIN_ITERATIONS) };
}

async function checkPin(pin) {
  if (!state.pin) return false;
  return (await derivePin(pin, fromB64(state.pin.salt), state.pin.iterations)) === state.pin.hash;
}

function pinInput() {
  // A text field with masked digits, so password managers do not offer to save it.
  return h('input', { type: 'text', class: 'control pin', inputMode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', maxLength: 8 });
}

function openPinEditor(mode) {
  openModal((close) => {
    const current = pinInput();
    const next = pinInput();
    const again = pinInput();
    const error = h('p', { class: 'form-error', role: 'alert' });
    const title = { set: 'Set a PIN', change: 'Change PIN', remove: 'Remove PIN' }[mode];
    return [
      h('h2', null, title),
      h('form', {
        class: 'form',
        onsubmit: async (e) => {
          e.preventDefault();
          if (mode !== 'set' && !(await checkPin(current.value))) { error.textContent = 'Current PIN is wrong.'; current.value = ''; current.focus(); return; }
          if (mode === 'remove') {
            await db.kvDel('pin');
            state.pin = null;
            toast('PIN removed');
          } else {
            if (!/^\d{4,8}$/.test(next.value)) { error.textContent = 'Use 4 to 8 digits.'; next.focus(); return; }
            if (next.value !== again.value) { error.textContent = 'The two PINs do not match.'; again.value = ''; again.focus(); return; }
            state.pin = await makePin(next.value);
            await db.kvSet('pin', state.pin);
            toast(mode === 'set' ? 'PIN set' : 'PIN changed');
          }
          close();
          render();
        },
      },
      mode !== 'set' && field('Current PIN', current),
      mode !== 'remove' && field('New PIN', next, '4 to 8 digits.'),
      mode !== 'remove' && field('New PIN again', again),
      mode === 'set' && h('p', { class: 'hint' }, 'If you forget it, the only way back in is to erase the patient data on this phone.'),
      error,
      h('div', { class: 'btn-row' }, button('Cancel', close), h('button', { type: 'submit', class: 'btn primary' }, mode === 'remove' ? 'Remove' : 'Save'))),
    ];
  });
}

function lock() {
  if (!state.pin) return;
  state.locked = true;
  render();
}

function viewLock() {
  const input = pinInput();
  input.dataset.autofocus = '';
  input.setAttribute('aria-label', 'PIN');
  const error = h('p', { class: 'form-error', role: 'alert' });
  return h('main', { class: 'screen lock' },
    h('div', { class: 'lock-mark' }, icon('lock')),
    h('h1', null, 'OB Charges'),
    h('form', {
      class: 'form',
      onsubmit: async (e) => {
        e.preventDefault();
        const wait = Math.ceil((state.lockedOutUntil - Date.now()) / 1000);
        if (wait > 0) { error.textContent = `Too many tries. Wait ${wait} seconds.`; return; }
        if (await checkPin(input.value)) {
          state.locked = false;
          state.failedUnlocks = 0;
          state.lastActive = Date.now();
          render();
          return;
        }
        input.value = '';
        input.focus();
        state.failedUnlocks += 1;
        if (state.failedUnlocks >= 5) {
          state.failedUnlocks = 0;
          state.lockedOutUntil = Date.now() + 30000;
          error.textContent = 'Too many tries. Wait 30 seconds.';
        } else {
          error.textContent = 'Wrong PIN.';
        }
      },
    },
    field('Enter your PIN', input),
    error,
    h('button', { type: 'submit', class: 'btn primary big' }, 'Unlock')),
    button('Forgot PIN', async () => {
      const ok = await confirmDialog({
        title: 'Erase patient data to get back in?',
        body: 'There is no way to recover a PIN. This deletes every shift, patient and charge on this phone and removes the PIN. The code list is kept.',
        ok: 'Erase and unlock',
        danger: true,
      });
      if (!ok) return;
      await db.clearPatientData();
      await db.kvDel('pin');
      state.pin = null;
      state.locked = false;
      state.lastActive = Date.now();
      location.hash = '/';
      render();
    }, 'link danger'));
}

function checkIdle() {
  if (state.pin && !state.locked && Date.now() - state.lastActive > state.settings.idleMinutes * 60000) lock();
}

/* ---------- start-up ---------- */

const VIEWS = { home: viewHome, add: viewAdd, patient: viewPatient, sheet: viewSheet, settings: viewSettings };

async function init() {
  if (!('indexedDB' in window)) {
    appEl.replaceChildren(viewMessage('OB Charges', 'This browser cannot store data on the phone, so the app cannot run here.', null));
    return;
  }
  try {
    const [config, retentionDays, idleMinutes, warnDuplicates, pin] = await Promise.all([
      db.kvGet('config', null),
      db.kvGet('retentionDays', DEFAULTS.retentionDays),
      db.kvGet('idleMinutes', DEFAULTS.idleMinutes),
      db.kvGet('warnDuplicates', DEFAULTS.warnDuplicates),
      db.kvGet('pin', null),
    ]);
    state.settings = { retentionDays, idleMinutes, warnDuplicates };
    state.closedHelp = await db.kvGet('closedHelp', []);
    state.pin = pin;
    state.locked = !!pin;
    if (!config) {
      await saveConfig(await loadSeedConfig());
    } else {
      state.config = config;
      if ((config.version || 1) < CONFIG_VERSION) {
        // The starting list has grown since this phone stored its copy.
        try {
          await saveConfig(upgradeConfig(config, await loadSeedConfig()));
        } catch (err) {
          console.warn('Code list not upgraded:', err);
        }
      }
    }
  } catch (err) {
    console.error(err);
    appEl.replaceChildren(viewMessage('OB Charges', `The app could not start: ${err?.message || err}`, null));
    return;
  }

  const active = () => { state.lastActive = Date.now(); };
  document.addEventListener('pointerdown', active, true);
  document.addEventListener('keydown', active, true);
  setInterval(checkIdle, 10000);
  // iOS Safari only shows :active press feedback when a touch listener exists.
  document.addEventListener('touchstart', () => {}, { passive: true });

  // The iOS keyboard shrinks the visual viewport but not the area that
  // position: fixed is measured against, so pop-up sheets would sit under it.
  // Publish the visible area as CSS variables and let the sheets fit to that.
  const vv = window.visualViewport;
  if (vv) {
    const root = document.documentElement.style;
    const fit = () => {
      if (Math.abs(vv.scale - 1) > 0.01) {
        root.removeProperty('--vv-height');
        root.removeProperty('--vv-top');
        return;
      }
      root.setProperty('--vv-height', `${vv.height}px`);
      root.setProperty('--vv-top', `${vv.offsetTop}px`);
    };
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    fit();
  }

  // Blank the screen while the app is in the background, so the iOS app
  // switcher preview is less likely to show patient names. Best effort only.
  const cover = () => document.body.classList.toggle('away', document.visibilityState !== 'visible');
  document.addEventListener('visibilitychange', cover);
  window.addEventListener('pagehide', () => document.body.classList.add('away'));
  window.addEventListener('pageshow', cover);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    checkIdle();
    // Coming back after midnight: refresh "today" and run the retention sweep,
    // but never under a half-filled form.
    const name = parseRoute().name;
    if (!state.locked && !overlaysEl.children.length && (name === 'home' || name === 'patient' || name === 'sheet')) render();
  });
  window.addEventListener('hashchange', () => { closeOverlays(); hideToast(); render(); });

  if ('serviceWorker' in navigator) {
    // When a newer version of the app takes over, switch to it straight away
    // unless that would throw away a half-filled form.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      if (overlaysEl.children.length || parseRoute().name === 'add') toast('App updated. Close and reopen it to finish.');
      else location.reload();
    });
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Offline copy not installed:', err));
  }
  render();
}

init();

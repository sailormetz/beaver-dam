// Dam Beaver — a stupid, mindless tree-chomping game.
(() => {
'use strict';

const cv = document.getElementById('c');
const ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  cv.style.width = W + 'px'; cv.style.height = H + 'px';
}
window.addEventListener('resize', resize); resize();

// ---------- world ----------
const CELL = 56;
const START_CX = 5;

function hash(x, y, s) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const TYPES = [
  { name: 'Sapling', hp: 2,   wood: 1,   r: 13, leaf: '#6dbb4f', dark: '#4f9a3a', shape: 'round' },
  { name: 'Pine',    hp: 6,   wood: 3,   r: 18, leaf: '#2f7d44', dark: '#235f33', shape: 'pine' },
  { name: 'Birch',   hp: 16,  wood: 8,   r: 21, leaf: '#9ccf5e', dark: '#78ad40', shape: 'round', bark: '#e9e4d6' },
  { name: 'Oak',     hp: 45,  wood: 22,  r: 27, leaf: '#3f8f35', dark: '#2e7128', shape: 'round' },
  { name: 'Redwood', hp: 140, wood: 70,  r: 31, leaf: '#2b6a3a', dark: '#1f4f2b', shape: 'pine', bark: '#8b3a1e' },
  { name: 'Ancient', hp: 600, wood: 320, r: 40, leaf: '#1f5a4a', dark: '#153f34', shape: 'round', bark: '#4a3526' },
];

const riverXf = (cy) => Math.sin(cy * 0.08) * 4 + Math.sin(cy * 0.023) * 9;

const DAM_X = 0.5 * CELL, DAM_Y = 0.5 * CELL;
const damWidth = () => (3 + Math.min(state.lv.dam, 12) * 0.35) * CELL;
const damZone = () => damWidth() / 2 + 45;
function pondR() { return state.lv.dam * 0.9; }
function isWater(cx, cy) {
  if (Math.abs(cx - Math.round(riverXf(cy))) <= 1) return true;
  const pr = pondR();
  if (pr > 0) {
    const dx = (cx - 0) / (pr * 1.4 + 1.5), dy = (cy + pr) / (pr + 0.5);
    if (dx * dx + dy * dy <= 1 && cy <= 0) return true;
  }
  return false;
}

function treeAt(cx, cy) {
  if (Math.abs(cx - START_CX) <= 1 && Math.abs(cy) <= 1) return null;
  if (isWater(cx, cy)) return null;
  if (hash(cx, cy, 1) > 0.62) return null;
  const key = cx + ',' + cy;
  if (state.felled.has(key)) return null;
  const x = (cx + 0.2 + hash(cx, cy, 2) * 0.6) * CELL;
  const y = (cy + 0.2 + hash(cx, cy, 3) * 0.6) * CELL;
  const d = Math.hypot(cx, cy);
  const maxT = Math.min(5, 1 + Math.floor(d / 20));
  const t = Math.min(maxT, Math.floor(Math.pow(hash(cx, cy, 4), 1.4) * (maxT + 1)));
  return { key, cx, cy, x, y, t };
}

// ---------- state ----------
const UPS = [
  { id: 'teeth',  ic: '🦷', nm: 'Sharper Teeth', ds: l => `Chomp dmg ${dmgStr(dmg(l))} → ${dmgStr(dmg(l + 1))}`, base: 10, g: 1.7, max: 40 },
  { id: 'carry',  ic: '🎒', nm: 'Thicc Tail',    ds: l => `Carry ${fmt(carryCap(l))} → ${fmt(carryCap(l + 1))} · max load slow ${Math.round(maxSlow(l) * 100)}%`, base: 20, g: 1.75, max: 40 },
  { id: 'jaw',    ic: '😮', nm: 'Bigger Jaw',    ds: l => `Chomp ${1 + l} → ${2 + l} trees at once`,   base: 30, g: 2.1, max: 10 },
  { id: 'speed',  ic: '💨', nm: 'Zoomies',       ds: l => `Waddle speed +12%`,                          base: 15, g: 1.6, max: 15 },
  { id: 'buddy',  ic: '🦫', nm: 'Beaver Buddy',  ds: l => `${l} → ${l + 1} helper beavers`,             base: 120, g: 2.3, max: 12 },
  { id: 'timber', ic: '🌲', nm: 'TIMBER!',       ds: l => `Domino chance ${l * 10}% → ${(l + 1) * 10}%`, base: 80, g: 2.0, max: 8 },
  { id: 'dam',    ic: '🏗️', nm: 'Grow the Dam',  ds: l => `Wood ×${damMult(l).toFixed(2)} → ×${damMult(l + 1).toFixed(2)}`, base: 50, g: 1.55, max: 9999 },
];
const dmg = l => Math.pow(1.55, l);
const dmgStr = d => d < 100 ? d.toFixed(1) : fmt(d);
const damMult = l => 1 + l * 0.3;
const carryCap = l => Math.round(15 * Math.pow(1.5, l));
const cap = () => carryCap(state.lv.carry);
const isFull = () => state.carry >= cap() - 0.001;
// Weight slowdown: based on how full the pouch is (carry / capacity), not raw wood, so it stays
// relevant at every stage. Curved (^1.3) so a light load is mild and a full load really drags:
// 25% full ≈ -9%, 50% ≈ -22%, 75% ≈ -38%, full = -55% at Thicc Tail 0.
// Each Thicc Tail level shaves 1% off the max penalty, down to -40%.
const maxSlow = l => Math.max(0.40, 0.55 - l * 0.01);
const weightMult = () => 1 - maxSlow(state.lv.carry) * Math.pow(Math.min(1, state.carry / cap()), 1.3);
const cost = (u, l) => Math.ceil(u.base * Math.pow(u.g, l));

const state = {
  wood: 0, carry: 0, total: 0, felledCount: 0, hp: 100, cycle: 0, buddyMode: 'work',
  lv: { teeth: 0, carry: 0, jaw: 0, speed: 0, buddy: 0, timber: 0, dam: 0 },
  felled: new Set(),
  px: (START_CX + 0.5) * CELL, py: 0.5 * CELL,
};
const hp = new Map();      // key -> remaining hp
const hitT = new Map();    // key -> last hit time
const falling = [];
const parts = [];
const texts = [];
const buddies = [];
let shake = 0, now = 0;
let woodRate = 0, woodWindow = [], fullNag = 0, depositT = -9;

// ---------- wasps ----------
const MAX_HP = 100, WASP_DMG = 5, WASP_LIFE = 10, NEST_CHANCE = 0.025;

// ---------- day / night + wolves ----------
const DAY_LEN = 60, NIGHT_LEN = 60, CYCLE = DAY_LEN + NIGHT_LEN;
const WOLF_DMG = 15, WOLF_BITE_CD = 1.3, WOLF_SPEED = 150, WOLF_LUNGE = 235, PACK = 3, BUDDY_HP = 45;
const wolves = [];
let nightSpawned = false, warned = false;
const isNight = () => state.cycle >= DAY_LEN;
// 0 = full day, 1 = full night, with a 6s dusk/dawn fade
function darkness() {
  const c = state.cycle;
  if (c < DAY_LEN - 6) return 0;
  if (c < DAY_LEN) return (c - (DAY_LEN - 6)) / 6;
  if (c < CYCLE - 6) return 1;
  return (CYCLE - c) / 6;
}
const inSafeZone = (x, y) => Math.hypot(x - DAM_X, y - DAM_Y) < damZone();
const wasps = [];
const nestPopped = new Set();
let hurtT = -9, invulnUntil = 0;
const hasNest = t => t.t > 0 && hash(t.cx, t.cy, 30) < NEST_CHANCE && !nestPopped.has(t.key);

// ---------- save (browser cookies) ----------
const COOKIE_AGE = 60 * 60 * 24 * 365 * 2; // 2 years
const FELLED_COOKIE_MAX = 3600;            // chars; keeps the most recent stumps, older ones regrow
function setCookie(name, val) {
  document.cookie = `${name}=${val}; max-age=${COOKIE_AGE}; path=/; SameSite=Lax`;
}
function getCookie(name) {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? m[1] : null;
}
function delCookie(name) { document.cookie = `${name}=; max-age=0; path=/; SameSite=Lax`; }

function load() {
  if (/[?&]reset\b/.test(location.search)) {
    delCookie('db_save'); delCookie('db_felled'); delCookie('db_panel');
    localStorage.removeItem('dambeaver');
    history.replaceState(null, '', location.pathname);
    return;
  }
  try {
    let s = null, felled = [];
    const c = getCookie('db_save');
    if (c) {
      s = JSON.parse(decodeURIComponent(c));
      const f = getCookie('db_felled');
      if (f) felled = f.split('|').map(k => k.replace('_', ','));
    } else {
      // migrate an older localStorage save
      s = JSON.parse(localStorage.getItem('dambeaver') || 'null');
      if (s) felled = s.felled || [];
    }
    if (!s) return;
    Object.assign(state.lv, s.lv || {});
    state.buddyMode = s.buddyMode === 'sleep' ? 'sleep' : 'work';
    state.cycle = typeof s.cycle === 'number' ? s.cycle % CYCLE : 0;
    state.hp = typeof s.hp === 'number' && s.hp > 0 ? s.hp : 100; state.wood = s.wood || 0; state.carry = s.carry || 0; state.total = s.total || 0; state.felledCount = s.felledCount || 0;
    state.felled = new Set(felled);
    if (typeof s.px === 'number') { state.px = s.px; state.py = s.py; }
  } catch (e) {}
}
function save() {
  const r = n => Math.round(n * 100) / 100;
  setCookie('db_save', encodeURIComponent(JSON.stringify({
    wood: r(state.wood), carry: r(state.carry), total: r(state.total), felledCount: state.felledCount,
    lv: state.lv, hp: Math.ceil(player.hp), cycle: Math.round(state.cycle), buddyMode: state.buddyMode, px: Math.round(state.px), py: Math.round(state.py),
  })));
  // newest stumps first, until the cookie budget is used up
  const keys = [...state.felled];
  const out = [];
  let len = 0;
  for (let i = keys.length - 1; i >= 0; i--) {
    const k = keys[i].replace(',', '_');
    if (len + k.length + 1 > FELLED_COOKIE_MAX) break;
    out.push(k); len += k.length + 1;
  }
  setCookie('db_felled', out.reverse().join('|'));
}
load();
setInterval(save, 4000);
window.addEventListener('beforeunload', save);
window.addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });

const player = { x: state.px, y: state.py, a: 0, moving: false, chomp: 0, chompT: 0, walk: 0, hp: state.hp };
function syncBuddies() {
  while (buddies.length < state.lv.buddy) {
    buddies.push({ hp: BUDDY_HP, down: false, x: player.x + (Math.random() - .5) * 80, y: player.y + (Math.random() - .5) * 80, a: 0, target: null, chompT: Math.random(), chomp: 0, walk: 0, moving: false });
  }
}
syncBuddies();

// ---------- input ----------
const keys = {};
window.addEventListener('keydown', e => {
  keys[e.key.toLowerCase()] = true;
  const n = parseInt(e.key, 10);
  if (n >= 1 && n <= UPS.length) buy(UPS[n - 1]);
  if (e.key.toLowerCase() === 'u') togglePanel();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault();
});
window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
// Phones/tablets: touch & hold anywhere, drag in a direction to steer (floating joystick).
// Desktop: click & hold to walk toward the cursor.
const IS_TOUCH = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window || navigator.maxTouchPoints > 0;
document.body.classList.toggle('touch', IS_TOUCH);
const JOY_R = 60;
let pointer = null; // { id, x, y, ox, oy }
let mouseAt = null;
cv.addEventListener('pointerdown', e => {
  const ic = iconAt(e.clientX, e.clientY);
  if (ic) { setBuddyMode(ic.mode); e.preventDefault(); return; }
  if (pointer) return;
  pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: e.clientX, oy: e.clientY, touch: e.pointerType !== 'mouse' || IS_TOUCH };
  try { cv.setPointerCapture(e.pointerId); } catch (err) {}
  e.preventDefault();
});
cv.addEventListener('pointermove', e => {
  if (e.pointerType === 'mouse') { mouseAt = { x: e.clientX, y: e.clientY }; cv.style.cursor = iconAt(e.clientX, e.clientY) ? 'pointer' : ''; }
  if (!pointer || e.pointerId !== pointer.id) return;
  pointer.x = e.clientX; pointer.y = e.clientY;
  if (pointer.touch) {
    // drag the base along if the finger goes past the rim, so steering never "runs out"
    const dx = pointer.x - pointer.ox, dy = pointer.y - pointer.oy, d = Math.hypot(dx, dy);
    if (d > JOY_R) { pointer.ox = pointer.x - dx / d * JOY_R; pointer.oy = pointer.y - dy / d * JOY_R; }
  }
});
const endPtr = e => { if (pointer && e.pointerId === pointer.id) pointer = null; };
cv.addEventListener('pointerup', endPtr); cv.addEventListener('pointercancel', endPtr);
cv.addEventListener('contextmenu', e => e.preventDefault());

// ---------- upgrades UI ----------
const upsEl = document.getElementById('ups');
const btns = UPS.map((u, i) => {
  const b = document.createElement('button');
  b.className = 'up';
  b.innerHTML = `<span class="ic">${u.ic}</span><span><div class="nm">${u.nm} <span class="lv"></span></div><div class="ds"></div></span><span><div class="cost"></div><div class="key">[${i + 1}]</div></span>`;
  b.onclick = () => buy(u);
  upsEl.appendChild(b);
  return b;
});
function setPanel(hidden) {
  const p = document.getElementById('panel');
  p.classList.toggle('hidden', hidden);
  document.getElementById('toggle').textContent = hidden ? '▸' : '▾';
  setCookie('db_panel', hidden ? '1' : '0');
}
const togglePanel = () => setPanel(!document.getElementById('panel').classList.contains('hidden'));
document.getElementById('toggle').onclick = togglePanel;
document.querySelector('#panel h2').onclick = togglePanel;
setPanel(getCookie('db_panel') ? getCookie('db_panel') === '1' : IS_TOUCH);
function buy(u) {
  const l = state.lv[u.id];
  if (l >= u.max) return;
  const c = cost(u, l);
  if (state.wood < c) return;
  state.wood -= c;
  state.lv[u.id]++;
  if (u.id === 'buddy') syncBuddies();
  if (u.id === 'dam') {
    floatText(0, -20, 'DAM GROWS!', '#7fd3ff', 26);
    // flood trees in the new pond
    shake = Math.max(shake, 6);
  }
  refreshUI();
}
function refreshUI() {
  UPS.forEach((u, i) => {
    const b = btns[i], l = state.lv[u.id], maxed = l >= u.max, c = cost(u, l);
    b.querySelector('.lv').textContent = l ? `Lv${l}` : '';
    b.querySelector('.ds').textContent = maxed ? 'MAXED' : u.ds(l);
    b.querySelector('.cost').textContent = maxed ? '—' : '🪵' + fmt(c);
    b.disabled = maxed || state.wood < c;
  });
  document.getElementById('wood').textContent = '🪵 ' + fmt(Math.floor(state.wood));
  const night = isNight();
  const left = Math.ceil(night ? CYCLE - state.cycle : DAY_LEN - state.cycle);
  const mmss = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  const clk = document.getElementById('clock');
  clk.textContent = night ? `🌙 Night — dawn in ${mmss}` + (wolves.length ? `  🐺×${wolves.length}` : '') : `☀️ Day — night in ${mmss}`;
  clk.className = night ? 'night' : left <= 10 ? 'dusk' : '';
  const hpF = Math.max(0, player.hp) / MAX_HP;
  document.getElementById('hpTxt').textContent = `❤️ ${Math.ceil(Math.max(0, player.hp))} / ${MAX_HP}` + (wasps.length ? `   🐝×${wasps.length}` : '');
  document.getElementById('hpFill').style.width = (hpF * 100) + '%';
  document.getElementById('hpFill').style.background = hpF > 0.5 ? '#ff6b8a' : hpF > 0.25 ? '#ff8a3d' : '#ff3d3d';
  const c = cap(), f = Math.min(1, state.carry / c);
  const slowPct = Math.round((1 - weightMult()) * 100);
  document.getElementById('carryTxt').textContent = `🎒 ${fmt(state.carry)} / ${fmt(c)}${slowPct > 0 ? `  🐢 -${slowPct}%` : ''}${f >= 1 ? '  FULL — go to the dam!' : ''}`;
  document.getElementById('carryFill').style.width = (f * 100) + '%';
  document.getElementById('carryFill').style.background = f >= 1 ? '#ff6b3d' : f > 0.75 ? '#ffd23f' : '#9be35a';
  const distM = Math.round(Math.hypot(player.x, player.y) / CELL * 3);
  document.getElementById('stats').innerHTML =
    `${fmt(state.felledCount)} trees felled · chomping ${fmt(woodRate)}/s<br>` +
    (buddies.length ? `Buddies: ${state.buddyMode === 'sleep' ? '💤 sleeping' : '🪓 working'} · ` : '') +
    `Dam lvl ${state.lv.dam} (×${damMult(state.lv.dam).toFixed(2)} wood) · ${fmt(distM)}m from dam`;
}
function fmt(n) {
  n = Math.floor(n);
  if (n < 1e4) return n.toString();
  const u = ['K', 'M', 'B', 'T', 'Qa', 'Qi'];
  let i = -1; let v = n;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0) + u[i];
}
setInterval(refreshUI, 150);
setTimeout(() => { document.getElementById('help').style.opacity = 0; }, 12000);

// ---------- gameplay ----------
function nearbyTrees(x, y, rad) {
  const out = [];
  const c0x = Math.floor((x - rad) / CELL) - 1, c1x = Math.floor((x + rad) / CELL) + 1;
  const c0y = Math.floor((y - rad) / CELL) - 1, c1y = Math.floor((y + rad) / CELL) + 1;
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    const t = treeAt(cx, cy);
    if (!t) continue;
    const d = Math.hypot(t.x - x, t.y - y);
    if (d <= rad + TYPES[t.t].r * 0.4) { t.d = d; out.push(t); }
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

function damage(t, amt, fromX) {
  const T = TYPES[t.t];
  const cur = hp.has(t.key) ? hp.get(t.key) : T.hp;
  const left = cur - amt;
  hitT.set(t.key, now);
  if (hasNest(t)) popNest(t);
  for (let i = 0; i < 2; i++) chip(t.x + (Math.random() - .5) * 10, t.y - 6, '#d9a066');
  if (left <= 0) fell(t, t.x >= fromX ? 1 : -1);
  else hp.set(t.key, left);
}

function popNest(t) {
  nestPopped.add(t.key);
  const T = TYPES[t.t];
  const nx = t.x + T.r * 0.5, ny = t.y - T.r * 0.9;
  const n = 3 + Math.floor(hash(t.cx, t.cy, 31) * 3);
  for (let i = 0; i < n; i++) {
    wasps.push({ x: nx + (Math.random() - .5) * 20, y: ny + (Math.random() - .5) * 20, vx: 0, vy: 0, born: now, cd: 0.6 + Math.random() * 0.5, ph: Math.random() * 7, sp: 120 + Math.random() * 30 });
  }
  floatText(nx, ny - 20, 'BZZZ! WASPS!', '#ffe14d', 20);
  shake = Math.max(shake, 5);
}

function hurtPlayer(amt) {
  if (now < invulnUntil) return;
  player.hp -= amt; hurtT = now;
  floatText(player.x + (Math.random() - .5) * 20, player.y - 34, '-' + amt, '#ff5a4a', 18);
  shake = Math.max(shake, 5);
  if (player.hp <= 0) faint();
}

function faint() {
  floatText(player.x, player.y - 60, 'FAINTED!', '#ff5a4a', 30);
  wasps.length = 0;
  player.x = (START_CX + 0.5) * CELL; player.y = 0.5 * CELL;
  player.hp = MAX_HP;
  invulnUntil = now + 2.5;
  for (const b of buddies) { b.x = player.x + (Math.random() - .5) * 80; b.y = player.y + (Math.random() - .5) * 80; b.target = null; }
  for (const w of wolves) w.target = null;
  floatText(player.x, player.y - 50, 'woke up at the dam', '#fff3a0', 16);
}

function updateCycle(dt) {
  const wasNight = isNight();
  state.cycle = (state.cycle + dt) % CYCLE;
  if (!warned && state.cycle >= DAY_LEN - 6 && state.cycle < DAY_LEN) {
    warned = true;
    floatText(player.x, player.y - 80, '🌙 Night is falling... get to the dam!', '#c9d6ff', 18);
  }
  if (isNight() && !nightSpawned) spawnPack();
  if (wasNight && !isNight()) {
    nightSpawned = false; warned = false;
    floatText(player.x, player.y - 80, '☀️ Morning! The wolves slink away.', '#fff3a0', 20);
    for (const w of wolves) w.leaving = true;
  }
}

function spawnPack() {
  nightSpawned = true;
  const a = Math.random() * Math.PI * 2, dist = 620;
  const cx = player.x + Math.cos(a) * dist, cy = player.y + Math.sin(a) * dist;
  for (let i = 0; i < PACK; i++) {
    wolves.push({ x: cx + (Math.random() - .5) * 90, y: cy + (Math.random() - .5) * 90, vx: 0, vy: 0, a: 0, walk: 0,
      target: null, biteCd: 0, lungeT: 0, lungeCd: Math.random() * 1.5, orbit: Math.random() * 7, leaving: false, bite: 0 });
  }
  floatText(player.x, player.y - 80, '🐺 AWOOOOO!', '#c9d6ff', 26);
  shake = Math.max(shake, 6);
}

function beaverTargets() {
  const out = [];
  if (now >= invulnUntil && !inSafeZone(player.x, player.y)) out.push(player);
  for (const b of buddies) if (!b.down && !inSafeZone(b.x, b.y)) out.push(b);
  return out;
}

function biteBeaver(w, t) {
  w.biteCd = WOLF_BITE_CD; w.bite = 1; w.lungeT = 0;
  if (t === player) { hurtPlayer(WOLF_DMG); return; }
  t.hp -= WOLF_DMG;
  floatText(t.x, t.y - 26, '-' + WOLF_DMG, '#ff5a4a', 14);
  if (t.hp <= 0) { t.hp = 0; t.down = true; t.target = null; floatText(t.x, t.y - 44, 'buddy KO! retreating', '#ff8a6b', 13); }
}

function updateWolves(dt) {
  const targets = beaverTargets();
  const zone = damZone();
  for (let i = wolves.length - 1; i >= 0; i--) {
    const w = wolves[i];
    w.biteCd -= dt; w.lungeCd -= dt; w.lungeT -= dt; w.bite = Math.max(0, w.bite - dt * 4);
    let tx, ty, sp = WOLF_SPEED;
    if (w.leaving) {
      const dx = w.x - player.x, dy = w.y - player.y, d = Math.hypot(dx, dy) || 1;
      tx = w.x + dx / d * 100; ty = w.y + dy / d * 100; sp = 200;
      if (d > 950) { wolves.splice(i, 1); continue; }
    } else {
      // hunt the closest exposed beaver
      if (!w.target || !targets.includes(w.target)) {
        w.target = null; let best = 1100;
        for (const t of targets) { const d = Math.hypot(t.x - w.x, t.y - w.y); if (d < best) { best = d; w.target = t; } }
      }
      if (w.target) {
        tx = w.target.x; ty = w.target.y;
        const d = Math.hypot(tx - w.x, ty - w.y);
        if (d < 120 && w.lungeCd <= 0) { w.lungeT = 0.5; w.lungeCd = 2.2; }
        if (w.lungeT > 0) sp = WOLF_LUNGE;
        if (d < 26 && w.biteCd <= 0) biteBeaver(w, w.target);
      } else {
        // nobody to eat: prowl around the edge of the dam's safe zone
        w.orbit += dt * 0.35;
        const ox = DAM_X + Math.cos(w.orbit) * (zone + 90), oy = DAM_Y + Math.sin(w.orbit) * (zone + 90);
        const nearDam = Math.hypot(player.x - DAM_X, player.y - DAM_Y) < zone + 600;
        tx = nearDam ? ox : player.x; ty = nearDam ? oy : player.y;
        sp = WOLF_SPEED * 0.6;
      }
    }
    // spacing within the pack
    for (const o of wolves) {
      if (o === w) continue;
      const dx = w.x - o.x, dy = w.y - o.y, d = Math.hypot(dx, dy);
      if (d > 0 && d < 34) { tx += dx / d * 40; ty += dy / d * 40; }
    }
    const dx = tx - w.x, dy = ty - w.y, d = Math.hypot(dx, dy) || 1;
    w.vx += (dx / d * sp - w.vx) * Math.min(1, dt * 6);
    w.vy += (dy / d * sp - w.vy) * Math.min(1, dt * 6);
    moveCollide(w, w.x + w.vx * dt, w.y + w.vy * dt, 12);
    // wolves won't set foot in the dam's safe zone
    const zd = Math.hypot(w.x - DAM_X, w.y - DAM_Y), keep = zone + 14;
    if (zd < keep && !w.leaving) { w.x = DAM_X + (w.x - DAM_X) / (zd || 1) * keep; w.y = DAM_Y + (w.y - DAM_Y) / (zd || 1) * keep; }
    if (Math.hypot(w.vx, w.vy) > 10) { w.a = Math.atan2(w.vy, w.vx); w.walk += dt * Math.hypot(w.vx, w.vy) * 0.07; }
    // wolves that fall far behind catch up from off-screen
    if (!w.leaving && Math.hypot(w.x - player.x, w.y - player.y) > 1400) {
      const a = Math.random() * 7; w.x = player.x + Math.cos(a) * 700; w.y = player.y + Math.sin(a) * 700;
    }
  }
}

function fell(t, dir, chained) {
  if (state.felled.has(t.key)) return;
  state.felled.add(t.key);
  if (hasNest(t)) popNest(t);
  hp.delete(t.key);
  const T = TYPES[t.t];
  const room = Math.max(0, cap() - state.carry);
  const gain = Math.min(room, T.wood), spilled = T.wood - gain;
  state.carry += gain; state.felledCount++;
  woodWindow.push([now, T.wood]);
  falling.push({ ...t, dir, t0: now, chained });
  floatText(t.x, t.y - T.r * 2, '+' + fmt(Math.max(1, gain)) + ' 🎒', chained ? '#ffb347' : '#fff3a0', 16 + t.t * 3);
  if (spilled > 0.5) floatText(t.x, t.y - T.r * 2 + 22, fmt(spilled) + ' dropped', '#ff8a6b', 13);
  shake = Math.max(shake, 2 + t.t * 1.5);
}

function onFallLanded(f) {
  const T = TYPES[f.t];
  for (let i = 0; i < 8 + f.t * 4; i++) chip(f.x + f.dir * T.r * 1.6 * Math.random(), f.y - Math.random() * 10, i % 2 ? '#8b5a2b' : f.t === 2 ? '#e9e4d6' : '#5fa04a');
  // TIMBER! domino
  if (Math.random() < state.lv.timber * 0.1) {
    const cand = nearbyTrees(f.x + f.dir * CELL, f.y, CELL * 0.9).filter(t => t.t <= f.t + 1);
    if (cand.length) {
      fell(cand[0], f.dir, true);
      if (Math.random() < 0.3) floatText(cand[0].x, cand[0].y - 60, 'TIMBER!', '#ffb347', 20);
    }
  }
}

function chip(x, y, c) {
  parts.push({ x, y, vx: (Math.random() - .5) * 160, vy: -Math.random() * 160 - 40, life: 0.6 + Math.random() * 0.4, t: 0, c, s: 2 + Math.random() * 3 });
}
function floatText(x, y, s, c, size) { texts.push({ x, y, s, c, size: size || 16, t: 0 }); }

function moveCollide(e, nx, ny, rad) {
  e.x = nx; e.y = ny;
  const near = nearbyTrees(e.x, e.y, rad + 20);
  for (const t of near) {
    const tr = TYPES[t.t].r * 0.4 + rad;
    const dx = e.x - t.x, dy = e.y - t.y, d = Math.hypot(dx, dy);
    if (d < tr && d > 0.001) { e.x = t.x + dx / d * tr; e.y = t.y + dy / d * tr; }
  }
}

function update(dt) {
  now += dt;
  // movement
  let mx = 0, my = 0;
  if (keys['w'] || keys['arrowup']) my -= 1;
  if (keys['s'] || keys['arrowdown']) my += 1;
  if (keys['a'] || keys['arrowleft']) mx -= 1;
  if (keys['d'] || keys['arrowright']) mx += 1;
  if (pointer) {
    const dx = pointer.touch ? pointer.x - pointer.ox : pointer.x - W / 2;
    const dy = pointer.touch ? pointer.y - pointer.oy : pointer.y - H / 2;
    const d = Math.hypot(dx, dy);
    if (d > (pointer.touch ? 8 : 20)) { mx = dx / d; my = dy / d; }
  }
  const ml = Math.hypot(mx, my);
  player.moving = ml > 0;
  if (ml > 0) {
    mx /= ml; my /= ml;
    const inWater = isWater(Math.floor(player.x / CELL), Math.floor(player.y / CELL));
    const sp = 170 * Math.pow(1.12, state.lv.speed) * (inWater ? 0.75 : 1) * weightMult();
    moveCollide(player, player.x + mx * sp * dt, player.y + my * sp * dt, 16);
    player.a = Math.atan2(my, mx);
    player.walk += dt * sp * 0.08;
  }
  state.px = player.x; state.py = player.y;

  // drop wood at the dam
  if (state.carry > 0 && Math.hypot(player.x - DAM_X, player.y - DAM_Y) < damZone()) {
    const paid = state.carry * damMult(state.lv.dam);
    state.wood += paid; state.total += paid;
    floatText(DAM_X, DAM_Y - 40, '+' + fmt(Math.max(1, paid)) + ' 🪵 STASHED', '#7fffa0', 22);
    if (state.lv.dam > 0) floatText(DAM_X, DAM_Y - 16, `(dam bonus ×${damMult(state.lv.dam).toFixed(2)})`, '#bfefff', 13);
    for (let i = 0; i < Math.min(40, 6 + state.carry / 3); i++) chip(DAM_X + (Math.random() - .5) * 60, DAM_Y - Math.random() * 20, i % 2 ? '#8b5a2b' : '#e1b77e');
    state.carry = 0; depositT = now; shake = Math.max(shake, 4);
  }

  // healing: fast at the dam, slow trickle elsewhere once you've been left alone a bit
  const atDam = Math.hypot(player.x - DAM_X, player.y - DAM_Y) < damZone();
  if (player.hp < MAX_HP) {
    const rate = atDam ? 40 : now - hurtT > 4 ? 2 : 0;
    player.hp = Math.min(MAX_HP, player.hp + rate * dt);
  }
  state.hp = player.hp;

  // wasps chase the beaver
  for (let i = wasps.length - 1; i >= 0; i--) {
    const w = wasps[i], age = now - w.born;
    if (age > WASP_LIFE) { wasps.splice(i, 1); continue; }
    w.ph += dt * 9;
    const leaving = age > WASP_LIFE - 1;
    let tx = player.x + Math.cos(w.ph * 0.7) * 18, ty = player.y - 10 + Math.sin(w.ph) * 18;
    if (leaving) { tx = w.x + (w.x - player.x); ty = w.y - 300; }
    const dx = tx - w.x, dy = ty - w.y, d = Math.hypot(dx, dy) || 1;
    const sp = w.sp * Math.pow(1.04, state.lv.speed);
    w.vx += (dx / d * sp - w.vx) * Math.min(1, dt * 3);
    w.vy += (dy / d * sp - w.vy) * Math.min(1, dt * 3);
    w.x += w.vx * dt + Math.sin(w.ph * 2.3) * 0.8; w.y += w.vy * dt + Math.cos(w.ph * 1.9) * 0.8;
    w.cd -= dt;
    if (!leaving && w.cd <= 0 && Math.hypot(w.x - player.x, w.y - (player.y - 6)) < 22) {
      w.cd = 1.1; hurtPlayer(WASP_DMG);
      if (!wasps.length) break; // fainted: swarm cleared
      w.vx = -w.vx * 1.5; w.vy = -w.vy * 1.5; // bounce off after stinging
    }
  }

  // auto-chomp
  player.chompT -= dt;
  player.chomp = Math.max(0, player.chomp - dt * 5);
  if (player.chompT <= 0 && isFull()) {
    player.chompT = 0.3;
    if (now - fullNag > 2.5 && nearbyTrees(player.x, player.y, 60).length) {
      fullNag = now; floatText(player.x, player.y - 40, 'ARMS FULL! → DAM', '#ff8a6b', 16);
    }
  }
  if (player.chompT <= 0) {
    const reach = 46 + state.lv.jaw * 6;
    const near = nearbyTrees(player.x, player.y, reach).slice(0, 1 + state.lv.jaw);
    if (near.length) {
      player.chompT = 0.22;
      player.chomp = 1;
      if (!player.moving) player.a = Math.atan2(near[0].y - player.y, near[0].x - player.x);
      for (const t of near) damage(t, dmg(state.lv.teeth), player.x);
    }
  }

  // buddies
  for (const b of buddies) {
    b.chomp = Math.max(0, b.chomp - dt * 5);
    if (inSafeZone(b.x, b.y)) b.hp = Math.min(BUDDY_HP, b.hp + 25 * dt);
    if (b.down && !isNight() && b.hp >= BUDDY_HP) { b.down = false; b.target = null; }
    if (b.down || state.buddyMode === 'sleep') {
      // go home to the dam: knocked-out buddies rest until morning, sleeping buddies until told to work
      const idx = buddies.indexOf(b), ang = idx * 2.4 + 0.6, rr = 26 + (idx % 3) * 16;
      const hx = DAM_X + Math.cos(ang) * rr * 1.4, hy = DAM_Y + 8 + Math.sin(ang) * rr * 0.6;
      const dx = hx - b.x, dy = hy - b.y, d = Math.hypot(dx, dy);
      b.moving = d > 6;
      b.target = null;
      if (b.moving) { const sp = Math.min(d / dt, b.down ? 140 : 190); b.a = Math.atan2(dy, dx); b.x += dx / d * sp * dt; b.y += dy / d * sp * dt; b.walk += dt * 11; }
      continue;
    }
    const fromP = Math.hypot(b.x - player.x, b.y - player.y);
    if (fromP > 700) { b.x = player.x + (Math.random() - .5) * 200; b.y = player.y + (Math.random() - .5) * 200; b.target = null; }
    if (b.target && state.felled.has(b.target.key)) b.target = null;
    if (!b.target) {
      const opts = nearbyTrees(player.x, player.y, 320).filter(t => !buddies.some(o => o !== b && o.target && o.target.key === t.key));
      if (opts.length) {
        opts.sort((p, q) => Math.hypot(p.x - b.x, p.y - b.y) - Math.hypot(q.x - b.x, q.y - b.y));
        b.target = opts[Math.floor(Math.random() * Math.min(3, opts.length))];
      }
    }
    b.moving = false;
    if (b.target) {
      const dx = b.target.x - b.x, dy = b.target.y - b.y, d = Math.hypot(dx, dy);
      b.a = Math.atan2(dy, dx);
      const want = TYPES[b.target.t].r * 0.4 + 18;
      if (d > want) {
        const sp = 150 * Math.pow(1.08, state.lv.speed) * (fromP > 350 ? 1.8 : 1);
        b.x += dx / d * sp * dt; b.y += dy / d * sp * dt; b.moving = true; b.walk += dt * sp * 0.08;
      } else {
        b.chompT -= dt;
        if (b.chompT <= 0 && !isFull()) { b.chompT = 0.35; b.chomp = 1; damage(b.target, dmg(state.lv.teeth) * 0.5, b.x); }
      }
    } else if (fromP > 90) {
      const dx = player.x - b.x, dy = player.y - b.y;
      b.a = Math.atan2(dy, dx); b.x += dx / fromP * 160 * dt; b.y += dy / fromP * 160 * dt; b.moving = true; b.walk += dt * 13;
    }
  }

  updateCycle(dt);
  updateWolves(dt);

  // falling trees
  for (let i = falling.length - 1; i >= 0; i--) {
    const f = falling[i];
    const p = (now - f.t0) / 0.7;
    if (p >= 1 && !f.landed) { f.landed = true; onFallLanded(f); }
    if (p >= 1.6) falling.splice(i, 1);
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]; p.t += dt; p.vy += 420 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.t > p.life) parts.splice(i, 1);
  }
  for (let i = texts.length - 1; i >= 0; i--) { texts[i].t += dt; if (texts[i].t > 1.2) texts.splice(i, 1); }
  shake = Math.max(0, shake - dt * 20);
  if (parts.length > 600) parts.splice(0, parts.length - 600);

  woodWindow = woodWindow.filter(w => now - w[0] < 5);
  woodRate = woodWindow.reduce((s, w) => s + w[1], 0) / 5;
}

// ---------- drawing ----------
function drawTree(t, x, y, alpha, hitAgo) {
  const T = TYPES[t.t], r = T.r;
  let wob = 0;
  if (hitAgo < 0.15) wob = Math.sin(hitAgo * 80) * 2.5 * (1 - hitAgo / 0.15);
  ctx.save();
  ctx.translate(x + wob, y);
  ctx.globalAlpha = alpha;
  // trunk
  const th = r * 0.9, tw = Math.max(5, r * 0.32);
  ctx.fillStyle = T.bark || '#6b4423';
  ctx.fillRect(-tw / 2, -th, tw, th);
  if (T.bark === '#e9e4d6') { ctx.fillStyle = '#333'; ctx.fillRect(-tw / 2, -th * 0.6, tw * 0.6, 2); ctx.fillRect(0, -th * 0.3, tw / 2, 2); }
  // bite marks if damaged
  const left = hp.get(t.key);
  if (left !== undefined) {
    const frac = 1 - left / T.hp;
    ctx.fillStyle = '#f3d29a';
    ctx.beginPath(); ctx.ellipse(0, -4, tw / 2 + 0.5, 3 + frac * 3, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = T.bark || '#6b4423';
    ctx.fillRect(-tw / 2 * (1 - frac * 0.7), -6 - frac * 2, tw * (1 - frac * 0.7), 4 + frac * 4);
  }
  // canopy
  if (T.shape === 'pine') {
    for (let i = 0; i < 3; i++) {
      const w = r * (1.15 - i * 0.28), yy = -th - i * r * 0.55;
      ctx.fillStyle = i % 2 ? T.leaf : T.dark;
      ctx.beginPath(); ctx.moveTo(-w, yy + r * 0.2); ctx.lineTo(w, yy + r * 0.2); ctx.lineTo(0, yy - r * 0.9); ctx.closePath(); ctx.fill();
    }
  } else {
    const cy0 = -th - r * 0.55;
    ctx.fillStyle = T.dark;
    ctx.beginPath(); ctx.arc(-r * 0.45, cy0 + r * 0.2, r * 0.65, 0, 7); ctx.arc(r * 0.45, cy0 + r * 0.2, r * 0.65, 0, 7); ctx.fill();
    ctx.fillStyle = T.leaf;
    ctx.beginPath(); ctx.arc(0, cy0 - r * 0.1, r * 0.75, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath(); ctx.arc(-r * 0.25, cy0 - r * 0.35, r * 0.3, 0, 7); ctx.fill();
  }
  if (alpha === 1 && t.cx !== undefined && hasNest(t)) {
    const nx = r * 0.5, ny = -th + 2;
    ctx.strokeStyle = '#4a3526'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(nx, ny - 10); ctx.lineTo(nx, ny - 4); ctx.stroke();
    ctx.fillStyle = '#c9b48a';
    ctx.beginPath(); ctx.ellipse(nx, ny + 4, 7, 9, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#8a7650'; ctx.lineWidth = 1;
    for (let k = -1; k <= 1; k++) { ctx.beginPath(); ctx.ellipse(nx, ny + 4 + k * 4, 6.5, 1.5, 0, 0, Math.PI); ctx.stroke(); }
    ctx.fillStyle = '#3b2412'; ctx.beginPath(); ctx.arc(nx, ny + 10, 1.8, 0, 7); ctx.fill();
    // a couple of idle wasps buzzing around it
    for (let k = 0; k < 2; k++) {
      const a = now * (5 + k) + k * 3 + t.cx;
      ctx.fillStyle = '#ffd400';
      ctx.beginPath(); ctx.arc(nx + Math.cos(a) * 12, ny + 4 + Math.sin(a * 1.3) * 10, 2, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
  // hp bar
  if (left !== undefined && alpha === 1) {
    const bw = Math.max(26, r * 1.2), frac = left / T.hp;
    ctx.fillStyle = '#0008'; ctx.fillRect(x - bw / 2, y - th - r * 2.2 - 6, bw, 5);
    ctx.fillStyle = frac > 0.5 ? '#9be35a' : frac > 0.25 ? '#ffd23f' : '#ff6b3d';
    ctx.fillRect(x - bw / 2, y - th - r * 2.2 - 6, bw * frac, 5);
  }
}

function drawWolf(w) {
  ctx.save();
  ctx.translate(w.x, w.y);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath(); ctx.ellipse(0, 6, 24, 9, 0, 0, 7); ctx.fill();
  ctx.translate(0, -6);
  ctx.rotate(w.a);
  const st = Math.sin(w.walk) * 5, lunge = w.lungeT > 0 ? 1.12 : 1;
  ctx.scale(lunge, 1 / lunge);
  // legs
  ctx.fillStyle = '#4b4e57';
  ctx.fillRect(-14 + st, -11, 6, 4); ctx.fillRect(-14 - st, 7, 6, 4);
  ctx.fillRect(8 - st, -11, 6, 4); ctx.fillRect(8 + st, 7, 6, 4);
  // tail
  ctx.fillStyle = '#5d616b';
  ctx.beginPath(); ctx.ellipse(-26, Math.sin(w.walk * 0.5) * 3, 11, 4.5, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#d8dae0'; ctx.beginPath(); ctx.arc(-35, Math.sin(w.walk * 0.5) * 3, 3, 0, 7); ctx.fill();
  // body
  ctx.fillStyle = '#7a7e88';
  ctx.beginPath(); ctx.ellipse(-2, 0, 20, 10, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#5d616b';
  ctx.beginPath(); ctx.ellipse(-4, 0, 15, 4, 0, 0, 7); ctx.fill();
  // head
  const hx = 19 + w.bite * 5;
  ctx.fillStyle = '#7a7e88';
  ctx.beginPath(); ctx.arc(hx, 0, 8.5, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.moveTo(hx + 4, -5); ctx.lineTo(hx + 15, 0); ctx.lineTo(hx + 4, 5); ctx.fill();
  ctx.fillStyle = '#d8dae0';
  ctx.beginPath(); ctx.moveTo(hx + 5, -2.5); ctx.lineTo(hx + 14, 0); ctx.lineTo(hx + 5, 2.5); ctx.fill();
  ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(hx + 15, 0, 1.8, 0, 7); ctx.fill();
  // ears
  ctx.fillStyle = '#4b4e57';
  ctx.beginPath(); ctx.moveTo(hx - 4, -5); ctx.lineTo(hx - 10, -12); ctx.lineTo(hx + 1, -8); ctx.fill();
  ctx.beginPath(); ctx.moveTo(hx - 4, 5); ctx.lineTo(hx - 10, 12); ctx.lineTo(hx + 1, 8); ctx.fill();
  if (w.bite > 0.3) { ctx.fillStyle = '#fff'; ctx.fillRect(hx + 9, -3, 3, 2); ctx.fillRect(hx + 9, 1, 3, 2); }
  ctx.restore();
}
// glowing eyes, drawn over the night darkness
function drawWolfEyes(w, alpha) {
  const hx = 19 + w.bite * 5, c = Math.cos(w.a), s = Math.sin(w.a);
  for (const side of [-3.5, 3.5]) {
    const ex = w.x + c * (hx + 3) - s * side, ey = w.y - 6 + s * (hx + 3) + c * side;
    ctx.fillStyle = `rgba(255,230,80,${alpha})`;
    ctx.beginPath(); ctx.arc(ex, ey, 2, 0, 7); ctx.fill();
    ctx.fillStyle = `rgba(255,230,80,${alpha * 0.25})`;
    ctx.beginPath(); ctx.arc(ex, ey, 5, 0, 7); ctx.fill();
  }
}

function drawWasp(w) {
  const age = now - w.born;
  const fade = Math.min(1, (WASP_LIFE - age) / 1);
  ctx.save();
  ctx.globalAlpha = Math.max(0, fade);
  ctx.translate(w.x, w.y);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.beginPath(); ctx.ellipse(0, 26, 5, 2, 0, 0, 7); ctx.fill();
  ctx.rotate(Math.atan2(w.vy, w.vx));
  // wings
  const flap = Math.sin(now * 60 + w.ph) * 0.5 + 0.5;
  ctx.fillStyle = 'rgba(230,245,255,0.75)';
  ctx.beginPath(); ctx.ellipse(-1, -4 - flap * 2, 5, 3, -0.4, 0, 7); ctx.ellipse(-1, 4 + flap * 2, 5, 3, 0.4, 0, 7); ctx.fill();
  // body
  ctx.fillStyle = '#ffd400';
  ctx.beginPath(); ctx.ellipse(0, 0, 7, 4, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#1a1a1a';
  ctx.fillRect(-3, -4, 2, 8); ctx.fillRect(1, -4, 2, 8);
  ctx.beginPath(); ctx.arc(6.5, 0, 2.6, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.moveTo(-7, -1.2); ctx.lineTo(-10, 0); ctx.lineTo(-7, 1.2); ctx.fill();
  ctx.restore();
}

function drawBeaver(b, scale, tint) {
  ctx.save();
  ctx.translate(b.x, b.y);
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath(); ctx.ellipse(0, 6, 20 * scale, 9 * scale, 0, 0, 7); ctx.fill();
  const bob = b.moving ? Math.sin(b.walk) * 1.5 : 0;
  ctx.translate(0, bob - 4);
  ctx.rotate(b.a);
  ctx.scale(scale, scale);
  const body = tint || '#8b5a2b', dark = '#5e3a1a';
  // tail
  const tailWag = b.moving ? Math.sin(b.walk * 0.7) * 0.25 : 0;
  ctx.save(); ctx.rotate(tailWag);
  ctx.fillStyle = '#4a3020';
  ctx.beginPath(); ctx.ellipse(-26, 0, 13, 9, 0, 0, 7); ctx.fill();
  ctx.strokeStyle = '#3a2418'; ctx.lineWidth = 1;
  for (let i = -6; i <= 6; i += 4) { ctx.beginPath(); ctx.moveTo(-36, i); ctx.lineTo(-16, i); ctx.stroke(); }
  ctx.restore();
  // feet
  ctx.fillStyle = dark;
  const st = b.moving ? Math.sin(b.walk) * 4 : 0;
  ctx.beginPath(); ctx.ellipse(-6 + st, -12, 5, 3.5, 0, 0, 7); ctx.ellipse(-6 - st, 12, 5, 3.5, 0, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.ellipse(8 - st, -11, 4, 3, 0, 0, 7); ctx.ellipse(8 + st, 11, 4, 3, 0, 0, 7); ctx.fill();
  // body
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.ellipse(-2, 0, 18, 13, 0, 0, 7); ctx.fill();
  if (b.logs) {
    for (let i = 0; i < b.logs; i++) {
      const lx = -8 + (i % 2) * 6, ly = -9 + (i % 4) * 5.5 - (i >= 4 ? 2 : 0);
      ctx.fillStyle = i >= 4 ? '#7a4b25' : '#8b5a2b';
      ctx.fillRect(lx - 3, ly - 2, 14, 4.5);
      ctx.fillStyle = '#e1b77e';
      ctx.beginPath(); ctx.ellipse(lx + 11, ly + 0.2, 1.6, 2.3, 0, 0, 7); ctx.fill();
    }
  }
  // head
  const hx = 15 + b.chomp * 3;
  ctx.beginPath(); ctx.arc(hx, 0, 10, 0, 7); ctx.fill();
  // ears
  ctx.fillStyle = dark;
  ctx.beginPath(); ctx.arc(hx - 4, -8, 3, 0, 7); ctx.arc(hx - 4, 8, 3, 0, 7); ctx.fill();
  // snout
  ctx.fillStyle = '#a8764a';
  ctx.beginPath(); ctx.ellipse(hx + 7, 0, 5, 6, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#2b1a10';
  ctx.beginPath(); ctx.arc(hx + 11, 0, 2.2, 0, 7); ctx.fill();
  // teeth
  ctx.fillStyle = '#fffbe8';
  const tl = 4 + b.chomp * 2;
  ctx.fillRect(hx + 11, -2.6, tl, 2.4); ctx.fillRect(hx + 11, 0.2, tl, 2.4);
  // eyes
  ctx.fillStyle = '#111';
  ctx.beginPath(); ctx.arc(hx + 3, -5, 1.8, 0, 7); ctx.arc(hx + 3, 5, 1.8, 0, 7); ctx.fill();
  ctx.restore();
}

function draw() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const sx = (Math.random() - .5) * shake, sy = (Math.random() - .5) * shake;
  const camX = player.x - W / 2 + sx, camY = player.y - H / 2 + sy;
  const distFade = Math.min(1, Math.hypot(player.x, player.y) / (CELL * 140));
  // ground gets darker the deeper you go
  const g = Math.round(122 - distFade * 50), r = Math.round(170 - distFade * 80);
  ctx.fillStyle = `rgb(${Math.round(110 - distFade * 50)},${r},${g - 40})`;
  ctx.fillRect(0, 0, W, H);
  ctx.translate(-camX, -camY);

  const c0x = Math.floor(camX / CELL) - 2, c1x = Math.floor((camX + W) / CELL) + 2;
  const c0y = Math.floor(camY / CELL) - 2, c1y = Math.floor((camY + H) / CELL) + 3;

  // ground patches
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    const h = hash(cx, cy, 9);
    if (h < 0.35) {
      ctx.fillStyle = 'rgba(30,70,20,0.13)';
      ctx.beginPath(); ctx.ellipse((cx + hash(cx, cy, 10)) * CELL, (cy + hash(cx, cy, 11)) * CELL, 20 + h * 40, 12 + h * 20, 0, 0, 7); ctx.fill();
    } else if (h > 0.93) {
      ctx.fillStyle = h > 0.97 ? '#ffe36e' : '#f5f0ff';
      ctx.beginPath(); ctx.arc((cx + hash(cx, cy, 12)) * CELL, (cy + hash(cx, cy, 13)) * CELL, 2.5, 0, 7); ctx.fill();
    }
  }

  // river (smooth band)
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let cy = c0y - 1; cy <= c1y + 1; cy += 0.5) {
    const x = (riverXf(cy) + 0.5) * CELL, y = (cy + 0.5) * CELL;
    if (cy === c0y - 1) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#c9b27a'; ctx.lineWidth = CELL * 3 + 14; ctx.stroke();
  ctx.strokeStyle = '#3d8fc4'; ctx.lineWidth = CELL * 3; ctx.stroke();
  // pond behind the dam
  const pr = pondR();
  if (pr > 0) {
    ctx.fillStyle = '#c9b27a';
    ctx.beginPath(); ctx.ellipse(0.5 * CELL, (-pr + 0.5) * CELL, (pr * 1.4 + 1.5) * CELL + 7, (pr + 0.5) * CELL + 7, 0, Math.PI, 0); ctx.fill();
    ctx.fillStyle = '#3683b8';
    ctx.beginPath(); ctx.ellipse(0.5 * CELL, (-pr + 0.5) * CELL, (pr * 1.4 + 1.5) * CELL, (pr + 0.5) * CELL, 0, 0, 7); ctx.fill();
  }
  // shimmer
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 2;
  for (let cy = c0y; cy <= c1y; cy++) {
    const ph = (now * 0.8 + hash(0, cy, 5) * 6) % 3;
    const x = (riverXf(cy) + 0.5 + (hash(1, cy, 6) - 0.5) * 2) * CELL, y = (cy + ph / 3) * CELL;
    ctx.beginPath(); ctx.moveTo(x - 8, y); ctx.lineTo(x + 8, y); ctx.stroke();
  }
  drawDam();

  // stumps
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    const key = cx + ',' + cy;
    if (!state.felled.has(key)) continue;
    if (hash(cx, cy, 1) > 0.62 || isWater(cx, cy)) continue;
    const x = (cx + 0.2 + hash(cx, cy, 2) * 0.6) * CELL, y = (cy + 0.2 + hash(cx, cy, 3) * 0.6) * CELL;
    const d = Math.hypot(cx, cy), maxT = Math.min(5, 1 + Math.floor(d / 20));
    const t = Math.min(maxT, Math.floor(Math.pow(hash(cx, cy, 4), 1.4) * (maxT + 1)));
    const tw = Math.max(5, TYPES[t].r * 0.32);
    ctx.fillStyle = TYPES[t].bark || '#6b4423';
    ctx.beginPath(); ctx.ellipse(x, y - 2, tw / 2 + 1, tw / 3 + 1, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#e8c48a';
    ctx.beginPath(); ctx.ellipse(x, y - 4, tw / 2 - 0.5, tw / 3 - 0.5, 0, 0, 7); ctx.fill();
  }

  // y-sorted sprites
  const sprites = [];
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    const t = treeAt(cx, cy);
    if (t) sprites.push({ y: t.y, f: () => {
      // shadow
      const R = TYPES[t.t].r;
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.beginPath(); ctx.ellipse(t.x + 4, t.y, R * 0.8, R * 0.35, 0, 0, 7); ctx.fill();
      drawTree(t, t.x, t.y, 1, hitT.has(t.key) ? now - hitT.get(t.key) : 9);
    } });
  }
  for (const f of falling) sprites.push({ y: f.y, f: () => {
    const p = Math.min(1, (now - f.t0) / 0.7), e = p * p;
    const fade = Math.max(0, 1 - Math.max(0, (now - f.t0) / 0.7 - 1) / 0.6);
    ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.dir * e * Math.PI / 2 * 0.95); ctx.translate(-f.x, -f.y);
    drawTree(f, f.x, f.y, fade, 9);
    ctx.restore();
  } });
  for (const b of buddies) sprites.push({ y: b.y, f: () => {
    drawBeaver(b, 0.8, b.down ? '#7d6a5a' : '#9c6a3a');
    if (b.down || (state.buddyMode === 'sleep' && !b.moving)) {
      ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#c9d6ff';
      ctx.fillText(b.down && !inSafeZone(b.x, b.y) ? '🩹' : 'z z z', b.x, b.y - 24 - Math.sin(now * 3 + buddies.indexOf(b)) * 3);
    } else if (b.hp < BUDDY_HP) {
      ctx.fillStyle = '#0008'; ctx.fillRect(b.x - 12, b.y - 30, 24, 4);
      ctx.fillStyle = '#ff6b8a'; ctx.fillRect(b.x - 12, b.y - 30, 24 * b.hp / BUDDY_HP, 4);
    }
  } });
  for (const w of wolves) sprites.push({ y: w.y, f: () => drawWolf(w) });
  for (const w of wasps) sprites.push({ y: w.y + 30, f: () => drawWasp(w) });
  player.logs = state.carry <= 0 ? 0 : Math.max(1, Math.ceil(Math.min(1, state.carry / cap()) * 6));
  const hurtFlash = now - hurtT < 0.15 ? '#d0453a' : null;
  const blink = now < invulnUntil && Math.floor(now * 12) % 2 === 0;
  if (!blink) sprites.push({ y: player.y, f: () => drawBeaver(player, 1, hurtFlash) });
  sprites.sort((a, b) => a.y - b.y);
  for (const s of sprites) s.f();

  for (const p of parts) {
    ctx.globalAlpha = 1 - p.t / p.life;
    ctx.fillStyle = p.c; ctx.fillRect(p.x - p.s / 2, p.y - p.s / 2, p.s, p.s);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = 'center';
  for (const t of texts) {
    ctx.globalAlpha = Math.min(1, 2 - t.t * 1.6);
    ctx.font = `900 ${t.size}px Trebuchet MS, sans-serif`;
    ctx.lineWidth = 4; ctx.strokeStyle = '#3b2412';
    const y = t.y - t.t * 50;
    ctx.strokeText(t.s, t.x, y); ctx.fillStyle = t.c; ctx.fillText(t.s, t.x, y);
  }
  ctx.globalAlpha = 1;

  drawBuddyIcons();
  drawNight(camX, camY);

  // hurt vignette
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const hurtA = Math.max(0, 0.45 - (now - hurtT) * 1.2) + (player.hp < 30 ? 0.12 + Math.sin(now * 6) * 0.06 : 0);
  if (hurtA > 0) {
    const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(200,30,20,0)'); vg.addColorStop(1, `rgba(200,30,20,${hurtA})`);
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
  }

  // arrow to dam when far away
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const dx = 0.5 * CELL - player.x, dy = 0.5 * CELL - player.y, dd = Math.hypot(dx, dy);
  if (Math.abs(dx) > W / 2 || Math.abs(dy) > H / 2) {
    const a = Math.atan2(dy, dx);
    const pulse = isFull() ? 1 + Math.sin(now * 8) * 0.25 : 1;
    const ax = W / 2 + Math.cos(a) * Math.min(W / 2 - 40, H / 2 - 40) * 1.0;
    const ay = H / 2 + Math.sin(a) * Math.min(W / 2 - 40, H / 2 - 40) * 1.0;
    ctx.save(); ctx.translate(ax, ay); ctx.rotate(a); ctx.scale(pulse * (isFull() ? 1.4 : 1), pulse * (isFull() ? 1.4 : 1));
    ctx.fillStyle = isFull() ? '#ff8a6b' : '#7fd3ff'; ctx.strokeStyle = '#1b3b52'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-10, -11); ctx.lineTo(-5, 0); ctx.lineTo(-10, 11); ctx.closePath(); ctx.stroke(); ctx.fill();
    ctx.restore();
    ctx.font = '900 12px Trebuchet MS, sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 3; ctx.strokeStyle = '#1b3b52'; const lbl = `DAM ${fmt(dd / CELL * 3)}m`;
    ctx.strokeText(lbl, ax, ay + 30);
    ctx.fillStyle = isFull() ? '#ff8a6b' : '#7fd3ff'; ctx.fillText(lbl, ax, ay + 30);
  }
}

// ---------- buddy command buttons at the dam ----------
const ICON_R = 20;
function buddyIcons() {
  return [
    { mode: 'sleep', x: DAM_X - 30, y: DAM_Y + 66, ic: '💤', lbl: 'SLEEP' },
    { mode: 'work',  x: DAM_X + 30, y: DAM_Y + 66, ic: '🪓', lbl: 'WORK' },
  ];
}
function setBuddyMode(mode) {
  if (state.buddyMode === mode) return;
  state.buddyMode = mode;
  for (const b of buddies) b.target = null;
  floatText(DAM_X, DAM_Y + 20, mode === 'sleep' ? 'Buddies: nap time 💤' : 'Buddies: back to work! 🪓', mode === 'sleep' ? '#c9d6ff' : '#fff3a0', 16);
  save();
}
function iconAt(sx, sy) {
  if (!buddies.length) return null;
  const wx = sx + player.x - W / 2, wy = sy + player.y - H / 2;
  return buddyIcons().find(ic => Math.hypot(wx - ic.x, wy - ic.y) < ICON_R + 6) || null;
}
function drawBuddyIcons() {
  if (!buddies.length) return;
  const hover = pointer ? null : mouseAt && iconAt(mouseAt.x, mouseAt.y);
  for (const ic of buddyIcons()) {
    const on = state.buddyMode === ic.mode;
    const r = ICON_R * (hover === ic ? 1.1 : 1);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.arc(ic.x, ic.y + 3, r, 0, 7); ctx.fill();
    ctx.fillStyle = on ? (ic.mode === 'sleep' ? '#4a5bb0' : '#d98a2b') : '#8a5a2e';
    ctx.strokeStyle = on ? '#fff3dc' : '#3b2412'; ctx.lineWidth = on ? 3 : 2;
    ctx.beginPath(); ctx.arc(ic.x, ic.y, r, 0, 7); ctx.fill(); ctx.stroke();
    ctx.font = `${Math.round(r * 0.95)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.globalAlpha = on ? 1 : 0.7;
    ctx.fillText(ic.ic, ic.x, ic.y + 1);
    ctx.globalAlpha = 1; ctx.textBaseline = 'alphabetic';
    ctx.font = '900 11px Trebuchet MS, sans-serif';
    ctx.lineWidth = 3; ctx.strokeStyle = '#3b2412';
    ctx.strokeText(ic.lbl, ic.x, ic.y + r + 13); ctx.fillStyle = on ? '#fff3a0' : '#e8d4b0'; ctx.fillText(ic.lbl, ic.x, ic.y + r + 13);
  }
}

const darkCv = document.createElement('canvas');
const dctx = darkCv.getContext('2d');
function drawNight(camX, camY) {
  const dk = darkness();
  if (dk <= 0) return;
  if (darkCv.width !== cv.width || darkCv.height !== cv.height) { darkCv.width = cv.width; darkCv.height = cv.height; }
  dctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  dctx.globalCompositeOperation = 'source-over';
  dctx.clearRect(0, 0, W, H);
  dctx.fillStyle = `rgba(8,12,40,${0.72 * dk})`;
  dctx.fillRect(0, 0, W, H);
  dctx.globalCompositeOperation = 'destination-out';
  const light = (wx, wy, r) => {
    const x = wx - camX, y = wy - camY;
    if (x < -r || y < -r || x > W + r || y > H + r) return;
    const g = dctx.createRadialGradient(x, y, r * 0.25, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,0.95)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    dctx.fillStyle = g; dctx.beginPath(); dctx.arc(x, y, r, 0, 7); dctx.fill();
  };
  light(player.x, player.y, 210);
  for (const b of buddies) light(b.x, b.y, 80);
  light(DAM_X, DAM_Y, damZone() + 60);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(darkCv, 0, 0);
  ctx.restore();
  for (const w of wolves) drawWolfEyes(w, dk);
}

function drawDam() {
  const L = state.lv.dam;
  const rows = Math.min(14, 1 + Math.floor(Math.sqrt(L) * 2));
  const width = damWidth();
  const cx = 0.5 * CELL, baseY = 0.5 * CELL + 14;
  for (let r = 0; r < rows; r++) {
    const w = width * (1 - r * 0.03);
    const n = Math.max(3, Math.round(w / 34));
    for (let i = 0; i < n; i++) {
      const lx = cx - w / 2 + (i + 0.5) * (w / n) + (r % 2 ? 6 : -6);
      const ly = baseY - r * 7;
      const ang = (hash(i, r, 21) - 0.5) * 0.5;
      ctx.save(); ctx.translate(lx, ly); ctx.rotate(ang);
      ctx.fillStyle = r % 2 ? '#7a4b25' : '#8b5a2b';
      ctx.fillRect(-20, -4, 40, 8);
      ctx.fillStyle = '#e1b77e';
      ctx.beginPath(); ctx.ellipse(20, 0, 2.5, 4, 0, 0, 7); ctx.fill();
      ctx.restore();
    }
  }
  if (darkness() > 0 && state.carry <= 0) {
    ctx.strokeStyle = `rgba(255,214,120,${0.6 * darkness()})`; ctx.lineWidth = 3; ctx.setLineDash([4, 10]);
    ctx.beginPath(); ctx.arc(DAM_X, DAM_Y, damZone(), 0, 7); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 4; ctx.strokeStyle = '#1b1b3b';
    ctx.strokeText('SAFE ZONE', DAM_X, DAM_Y - damZone() - 8); ctx.fillStyle = '#ffd678'; ctx.fillText('SAFE ZONE', DAM_X, DAM_Y - damZone() - 8);
  }
  if (state.carry > 0) {
    const pz = 1 + Math.sin(now * 4) * 0.04;
    ctx.strokeStyle = 'rgba(127,255,160,0.7)'; ctx.lineWidth = 3; ctx.setLineDash([10, 8]);
    ctx.beginPath(); ctx.arc(DAM_X, DAM_Y, damZone() * pz, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 4; ctx.strokeStyle = '#1b3b20';
    const lbl = darkness() > 0 ? 'DROP WOOD · SAFE ZONE' : 'DROP WOOD HERE';
    ctx.strokeText(lbl, DAM_X, DAM_Y - damZone() - 8); ctx.fillStyle = '#7fffa0'; ctx.fillText(lbl, DAM_X, DAM_Y - damZone() - 8);
  }
  if (L > 0) {
    ctx.font = '900 14px Trebuchet MS, sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 4; ctx.strokeStyle = '#3b2412';
    const s = `THE DAM · LV ${L}`;
    ctx.strokeText(s, cx, baseY + 26); ctx.fillStyle = '#ffd98a'; ctx.fillText(s, cx, baseY + 26);
  }
}

function drawJoystick() {
  if (!pointer || !pointer.touch) return;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = 'rgba(255,248,230,0.15)'; ctx.strokeStyle = 'rgba(255,248,230,0.5)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(pointer.ox, pointer.oy, JOY_R, 0, 7); ctx.fill(); ctx.stroke();
  ctx.fillStyle = 'rgba(255,217,138,0.85)'; ctx.strokeStyle = '#3b2412';
  ctx.beginPath(); ctx.arc(pointer.x, pointer.y, 26, 0, 7); ctx.fill(); ctx.stroke();
}

// ---------- loop ----------
let last = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - last) / 1000); last = t;
  update(dt);
  draw();
  drawJoystick();
  requestAnimationFrame(frame);
}
refreshUI();
requestAnimationFrame(frame);

// debug hook for testing
window.__beaver = { setBuddyMode, buddyIcons, state, player, buy, UPS, wasps, popNest, treeAt, hasNest, wolves, buddies, inSafeZone };
})();

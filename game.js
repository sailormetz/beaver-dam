// Dam Beaver — a stupid, mindless tree-chomping game.
(() => {
'use strict';

const cv = document.getElementById('c');
const ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  // the layout viewport: unlike innerWidth it doesn't shrink if the browser ever zooms the page
  W = document.documentElement.clientWidth || window.innerWidth; H = document.documentElement.clientHeight || window.innerHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  cv.style.width = W + 'px'; cv.style.height = H + 'px';
}
window.addEventListener('resize', resize); resize();
// Phones: stray taps must never zoom or scroll the page. CSS (touch-action, the viewport tag) covers
// most browsers; iOS Safari ignores user-scalable=no, so block its pinch and double-tap gestures here too.
const noZoom = e => e.preventDefault();
for (const ev of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick']) document.addEventListener(ev, noZoom, { passive: false });
document.addEventListener('touchmove', e => { if (e.touches.length > 1 || (e.scale && e.scale !== 1)) e.preventDefault(); }, { passive: false });
let lastTouchEnd = 0;
document.addEventListener('touchend', e => {
  // a second tap within 300ms is iOS's double-tap zoom; keep buttons working by clicking them ourselves
  const t = performance.now();
  if (t - lastTouchEnd < 300 && e.cancelable) { e.preventDefault(); const b = e.target.closest && e.target.closest('button'); if (b && !b.disabled) b.click(); }
  lastTouchEnd = t;
}, { passive: false });
// if the page got zoomed anyway (an older browser), snap it back by re-applying the viewport tag
if (window.visualViewport) visualViewport.addEventListener('resize', () => {
  if (visualViewport.scale > 1.01) {
    const m = document.querySelector('meta[name=viewport]'), c = m.content;
    m.content = c + ', maximum-scale=1.0'; setTimeout(() => { m.content = c; }, 50);
  }
  resize();
});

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
  { name: 'Sapling', hp: 3,    wood: 1,   r: 13, leaf: '#6dbb4f', dark: '#4f9a3a', shape: 'round' },
  { name: 'Pine',    hp: 10,   wood: 3,   r: 18, leaf: '#2f7d44', dark: '#235f33', shape: 'pine' },
  { name: 'Birch',   hp: 28,   wood: 8,   r: 21, leaf: '#9ccf5e', dark: '#78ad40', shape: 'round', bark: '#e9e4d6' },
  { name: 'Oak',     hp: 80,   wood: 22,  r: 27, leaf: '#3f8f35', dark: '#2e7128', shape: 'round' },
  { name: 'Redwood', hp: 250,  wood: 70,  r: 31, leaf: '#2b6a3a', dark: '#1f4f2b', shape: 'pine', bark: '#8b3a1e' },
  { name: 'Ancient', hp: 1100, wood: 320, r: 40, leaf: '#1f5a4a', dark: '#153f34', shape: 'round', bark: '#4a3526' },
];

const riverXf = (cy) => Math.sin(cy * 0.08) * 4 + Math.sin(cy * 0.023) * 9;

const DAM_X = 0.5 * CELL, DAM_Y = 0.5 * CELL;
// Every dam (home or built) works the same way; these take a dam level (default: the home dam's).
const damWidth = (lv = state.lv.dam) => (3 + Math.min(lv, 12) * 0.35) * CELL;
// A dam's circle: its pond and its safe zone are the same ring, 10% of the starting size bigger per level.
const DAM_R0 = 150;
const ICON_R = 20; // dam buttons (SLEEP / WORK / UPGRADES)
const damZone = (lv = state.lv.dam) => DAM_R0 * (1 + 0.1 * lv);
// Player-built water: canal cells dug off the river, and new dams placed on those canals.
const canals = new Set();          // 'cx,cy'
const outposts = [];               // built dams: { cx, cy, x, y, lv, pd: [dx, dy] pond direction }
const campOver = new Map();       // hunter camps changed by the player (see huntCamp)
let campDebt = [];                 // seconds until each razed camp is replaced somewhere new
let campsDirty = false;
const chestClear = new Set();      // 'cx,cy' cells kept clear around treasure chests
const blasted = new Set();         // 'cx,cy' cliff cells the demolition crew blew up
const CANAL_COST = 100, DAM_MIN_GAP = 12 * CELL;
const outpostCost = () => Math.round(2000 * Math.pow(1.8, outposts.length));
const totalLv = () => state.lv.dam + outposts.reduce((n, o) => n + o.lv, 0);
let buildDirty = false;
let widenOld = null;
// Nurseries: beaver lodges built in a dam's pond. Each one raises a kit every NURSERY_T (5 minutes)
// while there's fish for it; a dam holds 2 per level.
const nurseries = [];              // { x, y, t } t = seconds toward the next kit
const NURSERY_BASE = 5000, NURSERY_G = 1.35, NURSERY_PER_LV = 2, NURSERY_GAP = 64;
const nurseryCost = () => Math.round(NURSERY_BASE * Math.pow(NURSERY_G, nurseries.length));
// Water is a beaver highway: beavers swim much faster than they waddle. Wolves hate it.
const SWIM = 1.6, WOLF_WADE = 0.7;
// frozen water (blizzard) counts as land; snow drifts slow you on land
const inWaterAt = (x, y) => { const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL); return isWater(cx, cy) && !frozenAt(cx, cy); };
const swim = (x, y) => inWaterAt(x, y) ? SWIM : stormSlow(x, y);
// a dam's pond fills its whole circle (cells whose centre is inside it)
function inPond(cx, cy, dcx, dcy, lv) {
  return Math.hypot(cx - dcx, cy - dcy) * CELL <= damZone(lv) - 8;
}
function isWater(cx, cy) {
  if (canals.has(cx + ',' + cy)) return true;
  if (Math.abs(cx - Math.round(riverXf(cy))) <= 1) return true;
  if (state.storm && floodAt(cx, cy)) return true; // the marsh flood swells the river
  if (inPond(cx, cy, 0, 0, state.lv.dam)) return true;
  for (const o of outposts) if (inPond(cx, cy, o.cx, o.cy, o.lv)) return true;
  return false;
}
// where a built dam's pond goes: along the canal, on the side away from the river (else north, like home)
function pondDir(cx, cy) {
  const horiz = canals.has((cx - 1) + ',' + cy) || canals.has((cx + 1) + ',' + cy);
  const vert = canals.has(cx + ',' + (cy - 1)) || canals.has(cx + ',' + (cy + 1));
  if (horiz && !vert) return [cx >= riverXf(cy) ? 1 : -1, 0];
  return [0, -1];
}

// ---------- terrain: cliffs (impassable) ----------
// Both get denser the farther you are from the dam, ramping up alongside the tree tiers
// (nothing within 10 cells of the dam, full density by ~120 cells where ancient trees live).
function vnoise(x, y, sd) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, sd), b = hash(xi + 1, yi, sd), c = hash(xi, yi + 1, sd), d = hash(xi + 1, yi + 1, sd);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const T_NONE = 0, T_CLIFF = 1;
const terrainMemo = new Map();
function rawTerrain(cx, cy) {
  const d = Math.hypot(cx, cy);
  if (d < 10) return T_NONE;
  if (Math.abs(cx - riverXf(cy)) < 3.5) return T_NONE; // keep river banks clear
  const k = Math.min(1, (d - 10) / 110);
  // cliffs: thin winding ridges of noise, broken up by a second noise so there are always ways around
  const n = vnoise(cx / 11, cy / 11, 40);
  const ridge = 1 - Math.abs(2 * n - 1);
  const gap = vnoise(cx / 6, cy / 6, 41);
  if (ridge > 0.98 - 0.075 * k && gap > 0.55 - 0.17 * k) return T_CLIFF;
  return T_NONE;
}
function terrain(cx, cy) {
  const key = cx * 100003 + cy;
  let t = terrainMemo.get(key);
  if (t === undefined) {
    if (terrainMemo.size > 60000) terrainMemo.clear();
    t = rawTerrain(cx, cy); terrainMemo.set(key, t);
  }
  if (t !== T_NONE && (isWater(cx, cy) || blasted.has(cx + ',' + cy))) return T_NONE;
  return t;
}
const isCliff = (cx, cy) => terrain(cx, cy) === T_CLIFF;
// push a circle (x, y, rad) out of any cliff cells it overlaps
function cliffPush(e, rad) {
  const cx0 = Math.floor((e.x - rad) / CELL), cx1 = Math.floor((e.x + rad) / CELL);
  const cy0 = Math.floor((e.y - rad) / CELL), cy1 = Math.floor((e.y + rad) / CELL);
  for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
    if (!isCliff(cx, cy)) continue;
    const L = cx * CELL, T = cy * CELL, R = L + CELL, B = T + CELL;
    const px = Math.max(L, Math.min(e.x, R)), py = Math.max(T, Math.min(e.y, B));
    let dx = e.x - px, dy = e.y - py, d = Math.hypot(dx, dy);
    if (d >= rad) continue;
    if (d < 0.001) { // center inside the block: shove out the nearest side
      const opts = [[e.x - L, -1, 0], [R - e.x, 1, 0], [e.y - T, 0, -1], [B - e.y, 0, 1]].sort((a, b) => a[0] - b[0])[0];
      e.x += opts[1] * (opts[0] + rad); e.y += opts[2] * (opts[0] + rad);
    } else { e.x = px + dx / d * rad; e.y = py + dy / d * rad; }
  }
}

// ---------- vehicles: trucks and harvesters ----------
// Trucks drive in a convoy behind you (each trails the one ahead). Harvesters drive out in front,
// side by side, chopping everything they pass (and the nearest trees around you when you stop).
// Wounded ones, and all of them on SLEEP, park at the nearest dam; they get repaired in a dam ring.
let playerIdle = 0;
function updateTrucks(dt) {
  let lead = player;
  playerIdle = player.moving ? 0 : playerIdle + dt;
  const harvs = vehicles.filter(t => t.kind === 'harvester' && !t.down);
  const room = riding() ? 95 : 0; // the Earth Mover you ride is big: everyone else keeps clear of it
  vehicles.forEach((t, i) => {
    if (t.kind === 'mover') return; // driven by you (updateMover)
    const MX = vehHp(t.kind);
    if (inSafeZone(t.x, t.y)) t.hp = Math.min(MX, t.hp + 30 * dt);
    if (t.down && t.hp >= MX) { t.down = false; floatText(t.x, t.y - 44, `${VEH[t.kind].ic} repaired! back to work`, '#9be3ff', 14); refreshUI(); }
    t.chomp = Math.max(0, (t.chomp || 0) - dt * 4);
    const fromP = Math.hypot(t.x - player.x, t.y - player.y);
    const sp = 200 * Math.pow(1.08, state.lv.speed) * (fromP > 350 ? 1.8 : 1) * stormSlow(t.x, t.y, true);
    if (t.down || state.buddyMode === 'sleep') {
      const hd = nearestDam(t.x, t.y), ang = 0.4 + i * 0.9;
      kitWalk(t, hd.x + Math.cos(ang) * (hd.r * 0.55), hd.y + Math.sin(ang) * (hd.r * 0.35) + 10, t.down ? 130 : sp, dt);
    } else if (t.kind === 'harvester') {
      updateHarvester(t, harvs, sp, fromP, dt);
    } else if (t.kind === 'grinder') {
      updateGrinder(t, harvs, sp, fromP, dt);
    } else if (t.kind === 'gunner') {
      // rides on your left flank, a little behind
      if (fromP > 2400) { t.x = player.x - Math.cos(player.a) * 120; t.y = player.y - Math.sin(player.a) * 120; t.nav = null; }
      const side = 105 * vehScale(t) + room, tx = player.x - Math.cos(player.a) * 30 + Math.sin(player.a) * side, ty = player.y - Math.sin(player.a) * 30 - Math.cos(player.a) * side;
      kitWalk(t, tx, ty, sp * 1.1, dt, 14);
    } else {
      if (fromP > 2400) { t.x = player.x - Math.cos(player.a) * 120; t.y = player.y - Math.sin(player.a) * 120; t.nav = null; }
      const gap = (lead === player ? 95 + room : 80) * vehScale(t), dx = t.x - lead.x, dy = t.y - lead.y, d = Math.hypot(dx, dy) || 1;
      if (d > gap + 8) kitWalk(t, lead.x + dx / d * gap, lead.y + dy / d * gap, sp, dt, 4);
      else t.moving = false;
      lead = t;
    }
    if (t.moving) t.smoke = (t.smoke || 0) + dt;
    if (t.kind === 'gunner') updateWarWagon(t, dt);
    for (const b of t.kits) { b.x = t.x; b.y = t.y; }
  });
}

function updateHarvester(t, harvs, sp, fromP, dt) {
  if (fromP > 2400) { t.x = player.x + Math.cos(player.a) * 120; t.y = player.y + Math.sin(player.a) * 120; t.nav = null; }
  const k = harvs.indexOf(t), n = harvs.length, side = (k - (n - 1) / 2) * 84;
  const ahead = 115 * vehScale(t) + (riding() ? 120 : 0);
  let tx = player.x + Math.cos(player.a) * ahead - Math.sin(player.a) * side;
  let ty = player.y + Math.sin(player.a) * ahead + Math.cos(player.a) * side;
  // its wood goes in your pouch, so with the pouch full it just rides along, cutter off
  t.full = isFull();
  // you've stopped: go clear the nearest standing trees around you instead of idling
  if (playerIdle > 0.8 && !t.full) {
    if (t.goal && state.felled.has(t.goal.key)) t.goal = null;
    if (!t.goal) {
      const taken = new Set(harvs.filter(o => o !== t && o.goal).map(o => o.goal.key));
      const opts = nearbyTrees(player.x, player.y, 260).filter(tr => !taken.has(tr.key));
      opts.sort((p, q) => Math.hypot(p.x - t.x, p.y - t.y) - Math.hypot(q.x - t.x, q.y - t.y));
      t.goal = opts[0] || null;
    }
    if (t.goal) { tx = t.goal.x; ty = t.goal.y; }
  } else t.goal = null;
  const stop = t.goal ? 40 : 10;
  kitWalk(t, tx, ty, sp * 1.15, dt, stop);
  if (!t.moving && t.goal) t.a = Math.atan2(t.goal.y - t.y, t.goal.x - t.x);
  // the cutter at the front chops up to HARV_TREES trees in reach
  t.chompT = (t.chompT || 0) - dt;
  if (t.chompT <= 0 && !t.full) {
    const sz = t.step || 1, sc = vehScale(t);
    const fx = t.x + Math.cos(t.a) * 38 * sc, fy = t.y + Math.sin(t.a) * 38 * sc;
    const near = nearbyTrees(fx, fy, harvReach() * (1 + 0.3 * (sz - 1))).slice(0, harvTrees() * sz); // each size cuts like one more harvester
    if (near.length) {
      t.chompT = HARV_CD; t.chomp = 1;
      for (const tr of near) damage(tr, harvDmg() * harvPow(), t.x);
      for (let i = 0; i < 3; i++) chip(fx + (Math.random() - .5) * 30, fy - 6, i % 2 ? '#d9a066' : '#6dbb4f');
    }
  }
}

// ---------- the Earth Mover ----------
// You ride inside: your stick turns it, and it rolls at MOVER_SPEED whatever your Zoomies or load.
// Cliffs stop it, but its grinder chews any cliff block in front (CLIFF_HP each, about 3s), and every
// tree it reaches is flattened into the hopper. It does no damage to foes.
const moverSmoke = []; // { x, y, r, t, life } big puffs from the stacks (no gravity, unlike chips)
function moverBlocked(x, y) {
  const cx0 = Math.floor((x - MOVER_R) / CELL), cx1 = Math.floor((x + MOVER_R) / CELL);
  const cy0 = Math.floor((y - MOVER_R) / CELL), cy1 = Math.floor((y + MOVER_R) / CELL);
  for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
    if (!isCliff(cx, cy)) continue;
    const nx = Math.max(cx * CELL, Math.min(x, cx * CELL + CELL)), ny = Math.max(cy * CELL, Math.min(y, cy * CELL + CELL));
    if (Math.hypot(x - nx, y - ny) < MOVER_R) return true;
  }
  return false;
}
// a cliff block that's gone: open ground (rubble) from now on, saved with the build
function openCliff(cx, cy) {
  blasted.add(cx + ',' + cy); buildDirty = true; cliffDmg.delete(cx + ',' + cy);
  for (const k of buddies) k.nav = null; // re-plan routes: there's a new way through
  for (const h of hunters) h.nav = null;
  for (const t of vehicles) t.nav = null;
}
// grind every cliff block in the grinder's reach (the front half of the machine) for `amt` damage
// wear one cliff block down by amt (CLIFF_HP each); at 0 it turns to rubble for good
function chewCliff(cx, cy, amt, quake = 9) {
  const k = cx + ',' + cy, d = (cliffDmg.get(k) || 0) + amt;
  const bx = (cx + 0.5) * CELL, by = (cy + 0.5) * CELL;
  if (Math.random() < 0.5) parts.push({ x: bx + (Math.random() - .5) * 40, y: by - 10, vx: (Math.random() - .5) * 220, vy: -80 - Math.random() * 160, life: 0.5, t: 0, c: Math.random() < 0.3 ? '#ffd23f' : Math.random() < 0.5 ? '#8d8d92' : '#a09c93', s: 2 + Math.random() * 4 });
  if (d < CLIFF_HP) { cliffDmg.set(k, d); return; }
  openCliff(cx, cy);
  for (let i = 0; i < 26; i++) { const a = Math.random() * 7, v = 80 + Math.random() * 200; parts.push({ x: bx, y: by - 8, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 90, life: 0.6 + Math.random() * 0.5, t: 0, c: i % 3 ? '#8d8d92' : '#6e6e74', s: 3 + Math.random() * 6 }); }
  floatText(bx, by - 30, '💥 CRUNCH!', '#ffd23f', 18);
  shake = Math.max(shake, quake);
}
function moverGrind(t, amt) {
  const gx = t.x + Math.cos(t.a) * MOVER_R * 0.55, gy = t.y + Math.sin(t.a) * MOVER_R * 0.55, R = MOVER_R + 14;
  let hit = 0;
  for (let cy = Math.floor((gy - R) / CELL); cy <= Math.floor((gy + R) / CELL); cy++) for (let cx = Math.floor((gx - R) / CELL); cx <= Math.floor((gx + R) / CELL); cx++) {
    if (!isCliff(cx, cy)) continue;
    const nx = Math.max(cx * CELL, Math.min(gx, cx * CELL + CELL)), ny = Math.max(cy * CELL, Math.min(gy, cy * CELL + CELL));
    if (Math.hypot(gx - nx, gy - ny) >= R) continue;
    hit++;
    chewCliff(cx, cy, amt);
  }
  return hit;
}

// ---------- the grinder ----------
// Runs in front of the harvester (or of you, with no harvester out), on the line you're facing. Cliffs stop
// its body, and its drum chews every cliff block it's pressed against, across its whole width: face a cliff
// and it eats a way through. It never cuts trees or hurts foes.
const GRIND_BODY = 26; // body radius against cliffs, × vehScale
function grindBlocked(x, y, R) {
  for (let cy = Math.floor((y - R) / CELL); cy <= Math.floor((y + R) / CELL); cy++) for (let cx = Math.floor((x - R) / CELL); cx <= Math.floor((x + R) / CELL); cx++) {
    if (!isCliff(cx, cy)) continue;
    const nx = Math.max(cx * CELL, Math.min(x, cx * CELL + CELL)), ny = Math.max(cy * CELL, Math.min(y, cy * CELL + CELL));
    if (Math.hypot(x - nx, y - ny) < R) return true;
  }
  return false;
}
function updateGrinder(t, harvs, sp, fromP, dt) {
  const sc = vehScale(t), R = GRIND_BODY * sc, ca = Math.cos(player.a), sa = Math.sin(player.a);
  if (fromP > 2400) { t.x = player.x + ca * 160; t.y = player.y + sa * 160; if (grindBlocked(t.x, t.y, R)) { t.x = player.x; t.y = player.y; } t.nav = null; }
  // its spot: just past the harvester's cutter, or a little ahead of you
  const h = harvs[0], ahead = (h ? 115 * vehScale(h) + 62 * vehScale(h) : 70) + (riding() ? 120 : 0) + 34 * sc + 12;
  let tx = player.x + ca * ahead, ty = player.y + sa * ahead;
  // a cliff just past its spot, on the line you're facing: lean into it so the drum bites
  for (let k = 0; k <= 3; k++) {
    const px = tx + ca * k * 24, py = ty + sa * k * 24;
    if (isCliff(Math.floor(px / CELL), Math.floor(py / CELL))) { tx = px + ca * 30; ty = py + sa * 30; break; }
  }
  const dx = tx - t.x, dy = ty - t.y, d = Math.hypot(dx, dy);
  t.moving = false;
  // catching up from far off (you fainted, it fell behind): drive round the cliffs, drum off
  if (fromP > 420) { kitWalk(t, tx, ty, sp * 1.3, dt, 10); t.grinding = false; return; }
  if (d > 6) {
    const near = d < 30; // nearly there: hold your heading and just nudge into place
    const da = angDiff(near ? player.a : Math.atan2(dy, dx), t.a);
    t.a += Math.sign(da) * Math.min(Math.abs(da), 5 * dt);
    if (near || Math.abs(da) < 1.3) {
      const v = Math.min(d, sp * 1.2 * dt), ux = near ? dx / d : Math.cos(t.a), uy = near ? dy / d : Math.sin(t.a), mx = ux * v, my = uy * v;
      if (!grindBlocked(t.x + mx, t.y + my, R)) { t.x += mx; t.y += my; t.moving = true; }
      else if (!grindBlocked(t.x + mx, t.y, R)) { t.x += mx; t.moving = true; }
      else if (!grindBlocked(t.x, t.y + my, R)) { t.y += my; t.moving = true; }
    }
    if (t.moving) t.walk = (t.walk || 0) + sp * 1.2 * dt * 0.05;
  }
  // the drum: a bar across the front, as wide as grindHalfW; every cliff block touching it wears down
  const hw = grindHalfW(t.step || 1), f = R + 12, c = Math.cos(t.a), s = Math.sin(t.a);
  const x1 = t.x + c * f - s * hw, y1 = t.y + s * f + c * hw, x2 = t.x + c * f + s * hw, y2 = t.y + s * f - c * hw;
  const amt = grindDps(t.step || 1) * dt;
  let hit = 0;
  const lo = (a, b) => Math.floor((Math.min(a, b) - CELL) / CELL), hi = (a, b) => Math.floor((Math.max(a, b) + CELL) / CELL);
  for (let cy = lo(y1, y2); cy <= hi(y1, y2); cy++) for (let cx = lo(x1, x2); cx <= hi(x1, x2); cx++) {
    if (!isCliff(cx, cy)) continue;
    if (segDist((cx + 0.5) * CELL, (cy + 0.5) * CELL, x1, y1, x2, y2) > CELL * 0.5 + 4) continue;
    hit++;
    chewCliff(cx, cy, amt, 5);
  }
  t.grinding = hit > 0;
  if (hit) t.chomp = 1;
}
function updateMover(t, mx, my, dt) {
  const MX = vehHp('mover');
  if (inSafeZone(t.x, t.y)) t.hp = Math.min(MX, t.hp + 400 * dt); // the dam crews patch it up fast
  t.chomp = Math.max(0, (t.chomp || 0) - dt * 3);
  const steer = mx || my;
  t.moving = false;
  if (steer) {
    // a big machine turns gradually toward where you point
    const want = Math.atan2(my, mx), da = angDiff(want, t.a);
    t.a += Math.sign(da) * Math.min(Math.abs(da), MOVER_TURN * dt);
    const v = MOVER_SPEED * dt, dx = Math.cos(t.a) * v, dy = Math.sin(t.a) * v;
    // pointing well behind you: turn on the spot first instead of driving off the wrong way
    if (Math.abs(da) < 1.6) {
      if (!moverBlocked(t.x + dx, t.y + dy)) { t.x += dx; t.y += dy; t.moving = true; }
      else if (!moverBlocked(t.x + dx, t.y)) { t.x += dx; t.moving = true; }   // slide along the wall
      else if (!moverBlocked(t.x, t.y + dy)) { t.y += dy; t.moving = true; }
    }
    if (t.moving) t.walk = (t.walk || 0) + v * 0.05;
    // the grinder only runs while you drive
    if (moverGrind(t, MOVER_CLIFF_DPS * dt)) t.chomp = 1;
  }
  // flatten every tree it reaches: whole trees, straight into the hopper
  t.chompT = (t.chompT || 0) - dt;
  if (t.chompT <= 0) {
    t.chompT = 0.1;
    const fx = t.x + Math.cos(t.a) * 36, fy = t.y + Math.sin(t.a) * 36, before = state.carry;
    let n = 0;
    for (const tr of nearbyTrees(fx, fy, MOVER_R * 1.25)) { fell(tr, Math.cos(t.a + Math.PI / 2) * (tr.x - t.x) + Math.sin(t.a + Math.PI / 2) * (tr.y - t.y) >= 0 ? 1 : -1, false, undefined, true); n++; }
    if (n) { t.chomp = 1; t.gain = (t.gain || 0) + state.carry - before; t.spill = (t.spill || 0) + (isFull() ? n : 0); }
  }
  // one tally of the wood every so often, not a number per tree
  t.gainT = (t.gainT || 0) + dt;
  if (t.gainT > 0.7) {
    if (t.gain >= 1) floatText(t.x, t.y - 140, `+${fmt(t.gain)} 🏭`, '#fff3a0', 20);
    else if (t.spill) floatText(t.x, t.y - 140, 'HOPPER FULL → DAM', '#ff8a6b', 17);
    t.gain = 0; t.spill = 0; t.gainT = 0;
  }
  // smoke from the three stacks, faster when it works
  t.smokeT = (t.smokeT || 0) - dt;
  if (t.smokeT <= 0) {
    t.smokeT = t.moving || t.chomp > 0 ? 0.09 : 0.3;
    const sx = -62 * MOVER_SC, sy = [-30, 0, 30][Math.floor(Math.random() * 3)] * MOVER_SC, c = Math.cos(t.a), sn = Math.sin(t.a);
    moverSmoke.push({ x: t.x + sx * c - sy * sn, y: t.y + sx * sn + sy * c - 14, r: 10, t: 0, life: 2.2, vx: (Math.random() - .5) * 16 - c * 20, vy: -34 - Math.random() * 14, dark: t.hp < MX * WOUNDED });
  }
  for (const b of t.kits) { b.x = t.x; b.y = t.y; }
  // you're inside
  player.x = t.x; player.y = t.y; player.a = t.a; player.moving = t.moving;
}
function updateMoverSmoke(dt) {
  for (let i = moverSmoke.length - 1; i >= 0; i--) {
    const p = moverSmoke[i]; p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += 16 * dt;
    if (p.t > p.life) moverSmoke.splice(i, 1);
  }
  if (moverSmoke.length > 120) moverSmoke.splice(0, moverSmoke.length - 120);
}

// ---------- war wagon guns ----------
const wwFx = [];     // { k: 'line'|'bolt'|'beam', x1, y1, x2, y2, t0, T, c, w, pts }
const wwShells = []; // { x0, y0, x1, y1, t, T, foe, dmg, tier, lob }
const wwVoids = [];  // { x, y, t, dmg, r }
// every foe the turret can see: what warriors can hit, plus eagles at any height
function wwTargets(x, y, r) {
  const out = foesNear(x, y, r);
  for (const e of eagles) if (e.alt >= 0.5 && Math.hypot(e.x - x, e.y - y) < r) out.push(e);
  return out;
}
const footY = f => f.y - 10 - (f.alt || 0) * 70; // where a shot lands on a foe (eagles fly high)
function updateWarWagon(t, dt) {
  const tier = t.step || 1, W = WW[tier], sc = vehScale(t);
  t.gunCd = (t.gunCd || 0) - dt; t.hatchCd = (t.hatchCd || 0) - dt; t.beam = Math.max(0, (t.beam || 0) - dt); t.recoil = Math.max(0, (t.recoil || 0) - dt * 5);
  if (t.ta === undefined) t.ta = t.a;
  const foes = wwTargets(t.x, t.y, wwRange(tier));
  let foe = t.foe && foes.includes(t.foe) ? t.foe : null;
  if (!foe) { let bd = 1e9; for (const f of foes) { const d = Math.hypot(f.x - t.x, f.y - t.y); if (d < bd) { bd = d; foe = f; } } }
  t.foe = foe;
  const want = foe ? Math.atan2(footY(foe) - (t.y - 14), foe.x - t.x) : t.a, d = angDiff(want, t.ta);
  t.ta += Math.max(-6 * dt, Math.min(6 * dt, d));
  if (!foe) return;
  // the crew pops out of the hatches and shoots too: one shot each a second, like a spear jab at range
  if (t.hatchCd <= 0 && t.kits.length) {
    t.hatchCd = 1 / t.kits.length;
    const tg = foes[Math.floor(Math.random() * foes.length)], hx = t.x + (Math.random() - .5) * 30 * sc, hy = t.y - 18 * sc;
    wwFx.push({ k: 'line', x1: hx, y1: hy, x2: tg.x, y2: footY(tg), t0: now, T: 0.12, c: '255,230,170', w: 2 });
    hitFoe(tg, jabDmg() * 0.6, t, true);
  }
  if (Math.abs(d) > 0.25 || t.gunCd > 0) return;
  t.gunCd = W.cd; t.recoil = 1;
  const dmg = W.dps * W.cd * wwMult(tier), reach = (34 + 3 * tier) * sc;
  const mx = t.x + Math.cos(t.ta) * reach, my = t.y - 14 * sc + Math.sin(t.ta) * reach, fx = foe.x, fy = footY(foe);
  const flash = (c) => { for (let i = 0; i < 3; i++) parts.push({ x: mx, y: my, vx: Math.cos(t.ta) * 80 + (Math.random() - .5) * 40, vy: Math.sin(t.ta) * 80 - 20, life: 0.2, t: 0, c, s: 3 }); };
  if (W.k === 'mg' || W.k === 'chain') {
    wwFx.push({ k: 'line', x1: mx, y1: my, x2: fx + (Math.random() - .5) * 10, y2: fy + (Math.random() - .5) * 10, t0: now, T: 0.08, c: '255,225,120', w: W.k === 'mg' ? 2 : 3 });
    flash('#ffe14d'); hitFoe(foe, dmg, t, true);
    if (W.r) { for (const f of foesNear(foe.x, foe.y, W.r)) if (f !== foe) hitFoe(f, dmg * 0.4, t); booms.push({ x: foe.x, y: foe.y, t0: now, r: 14 }); }
  } else if (W.k === 'shell' || W.k === 'plasma' || W.k === 'void') {
    const lob = W.k !== 'shell';
    wwShells.push({ x0: mx, y0: my, x1: fx, y1: fy, t: 0, T: lob ? 0.55 : 0.25, foe, dmg, tier, lob });
    flash(W.k === 'shell' ? '#ffb347' : W.k === 'plasma' ? '#7dffb0' : '#c08aff'); shake = Math.max(shake, W.k === 'shell' ? 2 + tier * 0.4 : 2);
  } else if (W.k === 'ion') {
    // lightning jumps from the target to up to 4 more foes nearby, 60% as strong each jump
    const pts = [[mx, my], [fx, fy]], hit = [foe]; hitFoe(foe, dmg, t, true);
    let cur = foe;
    for (let j = 0; j < 4; j++) {
      const nx = foesNear(cur.x, cur.y, 170).filter(f => !hit.includes(f)).sort((p, q) => Math.hypot(p.x - cur.x, p.y - cur.y) - Math.hypot(q.x - cur.x, q.y - cur.y))[0];
      if (!nx) break; hit.push(nx); pts.push([nx.x, footY(nx)]); hitFoe(nx, dmg * 0.6, t); cur = nx;
    }
    wwFx.push({ k: 'bolt', pts, t0: now, T: 0.22, c: '150,220,255', w: 3 });
  } else if (W.k === 'rail') {
    // a slug straight through everything on the line, out to full range
    const R = wwRange(tier), ex = mx + Math.cos(t.ta) * R, ey = my + Math.sin(t.ta) * R;
    for (const f of wwTargets(t.x, t.y, R + 40)) if (segDist(f.x, footY(f), mx, my, ex, ey) < 26) hitFoe(f, dmg, t, true);
    wwFx.push({ k: 'line', x1: mx, y1: my, x2: ex, y2: ey, t0: now, T: 0.35, c: '120,200,255', w: 7 }); shake = Math.max(shake, 4);
  } else if (W.k === 'laser') {
    // a beam that sweeps onto the target and burns everything it crosses
    t.beam = 0.15;
    const ex = fx + Math.cos(now * 9) * 20, ey = fy + Math.sin(now * 7) * 14;
    for (const f of wwTargets(t.x, t.y, wwRange(tier) + 40)) if (segDist(f.x, footY(f), mx, my, ex, ey) < 30) { f.wwAcc = (f.wwAcc || 0) + dmg; if (f.wwAcc >= 30) { hitFoe(f, f.wwAcc, t, true); f.wwAcc = 0; } }
    t.beamTo = [mx, my, ex, ey];
    if (Math.random() < 0.5) parts.push({ x: ex, y: ey, vx: (Math.random() - .5) * 120, vy: -40 - Math.random() * 60, life: 0.35, t: 0, c: Math.random() < 0.5 ? '#fff6c0' : '#ff9a4d', s: 3 });
  }
}
function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy || 1, k = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / L));
  return Math.hypot(px - (x1 + dx * k), py - (y1 + dy * k));
}
function updateWarFx(dt) {
  for (let i = wwShells.length - 1; i >= 0; i--) {
    const m = wwShells[i]; m.t += dt;
    if (m.foe && (m.foe.hp > 0)) { m.x1 = m.foe.x; m.y1 = footY(m.foe); } // shells home in on their target
    if (m.t < m.T) continue;
    wwShells.splice(i, 1);
    const W = WW[m.tier], ex = m.x1, ey = m.y1 + 10;
    if (W.k === 'void') { wwVoids.push({ x: ex, y: ey, t: 0, dmg: m.dmg, r: W.r }); continue; }
    if (m.foe && m.foe.hp > 0) hitFoe(m.foe, m.dmg, player, true);
    for (const f of foesNear(ex, ey, W.r)) if (f !== m.foe) {
      hitFoe(f, m.dmg * 0.6, player);
      if (W.kb) { const dx = f.x - ex, dy = f.y - ey, d = Math.hypot(dx, dy) || 1; f.x += dx / d * 35; f.y += dy / d * 35; }
      if (W.k === 'plasma') { f.burnT = 3; f.burnDps = W.dps * 0.12; f.burnBy = player; }
    }
    if (W.k === 'plasma' && m.foe) { m.foe.burnT = 3; m.foe.burnDps = W.dps * 0.12; m.foe.burnBy = player; }
    booms.push({ x: ex, y: ey, t0: now, r: W.r * 0.6 });
    const col = W.k === 'plasma' ? ['#7dffb0', '#2fd08a'] : ['#ffb347', '#555'];
    for (let k = 0; k < 14; k++) { const a = Math.random() * 7, v = 80 + Math.random() * 160; parts.push({ x: ex, y: ey - 6, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: 0.5, t: 0, c: col[k % 2], s: 3 + Math.random() * 3 }); }
    shake = Math.max(shake, 3 + m.tier * 0.3);
  }
  // black holes: drag everything in for 0.8s, then pop
  for (let i = wwVoids.length - 1; i >= 0; i--) {
    const v = wwVoids[i]; v.t += dt;
    for (const f of foesNear(v.x, v.y, v.r * 1.3)) { const dx = v.x - f.x, dy = v.y - f.y, d = Math.hypot(dx, dy) || 1; if (d > 12) { f.x += dx / d * 240 * dt; f.y += dy / d * 240 * dt; } }
    if (v.t < 0.8) continue;
    wwVoids.splice(i, 1);
    for (const f of foesNear(v.x, v.y, v.r)) hitFoe(f, v.dmg, player);
    booms.push({ x: v.x, y: v.y, t0: now, r: v.r * 0.7 }); shake = Math.max(shake, 7);
    for (let k = 0; k < 20; k++) { const a = Math.random() * 7, sp = 100 + Math.random() * 200; parts.push({ x: v.x, y: v.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.6, t: 0, c: k % 2 ? '#c08aff' : '#2a0a40', s: 4 }); }
  }
}
function drawWarFx() {
  for (let i = wwFx.length - 1; i >= 0; i--) {
    const F = wwFx[i], k = (now - F.t0) / F.T;
    if (k >= 1) { wwFx.splice(i, 1); continue; }
    ctx.strokeStyle = `rgba(${F.c},${1 - k})`; ctx.lineWidth = F.w * (1 - k * 0.5); ctx.lineCap = 'round';
    ctx.beginPath();
    if (F.k === 'bolt') { // jagged lightning through every point
      ctx.moveTo(F.pts[0][0], F.pts[0][1]);
      for (let j = 1; j < F.pts.length; j++) { const [ax, ay] = F.pts[j - 1], [bx, by] = F.pts[j]; for (let s2 = 1; s2 <= 4; s2++) ctx.lineTo(ax + (bx - ax) * s2 / 4 + (s2 < 4 ? (Math.random() - .5) * 22 : 0), ay + (by - ay) * s2 / 4 + (s2 < 4 ? (Math.random() - .5) * 22 : 0)); }
    } else { ctx.moveTo(F.x1, F.y1); ctx.lineTo(F.x2, F.y2); }
    ctx.stroke();
    if (F.w >= 7) { ctx.strokeStyle = `rgba(255,255,255,${1 - k})`; ctx.lineWidth = 2; ctx.stroke(); }
  }
  for (const m of wwShells) {
    const k = m.t / m.T, x = m.x0 + (m.x1 - m.x0) * k, y = m.y0 + (m.y1 - m.y0) * k - (m.lob ? Math.sin(k * Math.PI) * 80 : 0), W = WW[m.tier];
    ctx.fillStyle = W.k === 'plasma' ? '#7dffb0' : W.k === 'void' ? '#2a0a40' : '#3a3a3a';
    ctx.beginPath(); ctx.arc(x, y, W.k === 'shell' ? 4 : 7, 0, 7); ctx.fill();
    if (W.k !== 'shell') { ctx.strokeStyle = W.k === 'plasma' ? '#e0fff0' : '#c08aff'; ctx.lineWidth = 2; ctx.stroke(); }
  }
  for (const v of wwVoids) {
    const k = v.t / 0.8, R = v.r * (1.2 - k * 0.6);
    ctx.fillStyle = 'rgba(40,10,70,0.35)'; ctx.beginPath(); ctx.arc(v.x, v.y, R, 0, 7); ctx.fill();
    ctx.strokeStyle = '#c08aff'; ctx.lineWidth = 2;
    for (let j = 0; j < 3; j++) { ctx.beginPath(); ctx.arc(v.x, v.y, R * (0.3 + j * 0.3), now * 6 + j, now * 6 + j + 4); ctx.stroke(); }
    ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(v.x, v.y, 10 + k * 6, 0, 7); ctx.fill();
  }
  for (const t of vehicles) if (t.kind === 'gunner' && t.beam > 0 && t.beamTo) { // the orbital laser
    const [x1, y1, x2, y2] = t.beamTo;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,120,60,0.45)'; ctx.lineWidth = 18; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.strokeStyle = '#fff6c0'; ctx.lineWidth = 6; ctx.stroke();
    ctx.fillStyle = 'rgba(255,200,120,0.5)'; ctx.beginPath(); ctx.arc(x2, y2, 22 + Math.sin(now * 30) * 4, 0, 7); ctx.fill();
  }
}

// ---------- kit pathfinding (around cliffs) ----------
// Kits walk straight at their goal while nothing blocks the way. When a cliff is in the way they
// follow an A* path over the cell grid (8-way, no corner cutting), re-planned when the goal moves.
// Is the straight line clear of cliffs for a body of radius r?
function clearLine(x0, y0, x1, y1, r = 14) {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
  if (len < 1) return true;
  const nx = -dy / len * r, ny = dx / len * r, steps = Math.ceil(len / 14);
  for (let i = 0; i <= steps; i++) {
    const x = x0 + dx * i / steps, y = y0 + dy * i / steps;
    if (isCliff(Math.floor(x / CELL), Math.floor(y / CELL)) ||
        isCliff(Math.floor((x + nx) / CELL), Math.floor((y + ny) / CELL)) ||
        isCliff(Math.floor((x - nx) / CELL), Math.floor((y - ny) / CELL))) return false;
  }
  return true;
}
const NAV_MAX = 6000; // node budget per search (~a 75-cell-wide area)
function findPath(x0, y0, x1, y1) {
  const sx = Math.floor(x0 / CELL), sy = Math.floor(y0 / CELL);
  let gx = Math.floor(x1 / CELL), gy = Math.floor(y1 / CELL);
  if (isCliff(gx, gy)) { // goal inside a cliff (e.g. a dam spot hugging one): aim for a free neighbour
    let best = null, bd = 1e9;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) if (!isCliff(gx + ox, gy + oy)) { const d = Math.hypot(gx + ox - sx, gy + oy - sy); if (d < bd) { bd = d; best = [gx + ox, gy + oy]; } }
    if (!best) return null; [gx, gy] = best;
  }
  const K = (x, y) => x * 100003 + y;
  const h = (x, y) => { const ax = Math.abs(x - gx), ay = Math.abs(y - gy); return Math.max(ax, ay) + 0.414 * Math.min(ax, ay); };
  const g = new Map(), from = new Map(), heap = [];
  const push = n => { heap.push(n); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p].f <= n.f) break; heap[i] = heap[p]; i = p; } heap[i] = n; };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++; if (heap[c].f >= last.f) break; heap[i] = heap[c]; i = c; } heap[i] = last; } return top; };
  g.set(K(sx, sy), 0); push({ x: sx, y: sy, f: h(sx, sy) });
  let n = 0, found = false;
  while (heap.length && n++ < NAV_MAX) {
    const c = pop(), ck = K(c.x, c.y), cg = g.get(ck);
    if (c.x === gx && c.y === gy) { found = true; break; }
    if (c.f - h(c.x, c.y) > cg + 1e-6) continue; // stale heap entry
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      if (!ox && !oy) continue;
      const nx = c.x + ox, ny = c.y + oy;
      if (isCliff(nx, ny)) continue;
      if (ox && oy && (isCliff(c.x + ox, c.y) || isCliff(c.x, c.y + oy))) continue; // no corner cutting
      const ng = cg + (ox && oy ? 1.414 : 1), nk = K(nx, ny);
      if (ng < (g.has(nk) ? g.get(nk) : Infinity)) { g.set(nk, ng); from.set(nk, [c.x, c.y]); push({ x: nx, y: ny, f: ng + h(nx, ny) }); }
    }
  }
  if (!found) return null;
  const path = [];
  for (let x = gx, y = gy; x !== sx || y !== sy;) {
    path.push([(x + 0.5) * CELL, (y + 0.5) * CELL]);
    [x, y] = from.get(K(x, y));
  }
  path.reverse();
  path[path.length - 1] = [x1, y1];
  return path;
}
// Where should kit b head next on its way to (tx, ty)? Returns a point; null if unreachable.
function navTo(b, tx, ty) {
  const nv = b.nav || (b.nav = { at: -9, gx: 0, gy: 0, path: null, fail: false });
  const goalMoved = Math.hypot(tx - nv.gx, ty - nv.gy) > CELL * 1.5;
  if (goalMoved || now - nv.at > 0.4) {
    nv.at = now;
    if (clearLine(b.x, b.y, tx, ty)) { nv.path = null; nv.fail = false; nv.gx = tx; nv.gy = ty; }
    else if (goalMoved || !nv.path || now - (nv.plan || -9) > 3) {
      nv.gx = tx; nv.gy = ty; nv.plan = now;
      nv.path = findPath(b.x, b.y, tx, ty); nv.fail = !nv.path;
    }
    // shortcut: skip waypoints we can already see past
    while (nv.path && nv.path.length > 1 && clearLine(b.x, b.y, nv.path[1][0], nv.path[1][1])) nv.path.shift();
  }
  if (nv.fail) return null;
  if (!nv.path) return [tx, ty];
  while (nv.path.length > 1 && Math.hypot(nv.path[0][0] - b.x, nv.path[0][1] - b.y) < 18) nv.path.shift();
  return nv.path[0];
}
// Walk kit b toward (tx, ty) at speed sp, around cliffs. Stops within `stop` px.
// Returns false if no path was found (it then walks straight and slides along the cliff, as before).
function kitWalk(b, tx, ty, sp, dt, stop = 6) {
  const d0 = Math.hypot(tx - b.x, ty - b.y);
  b.moving = false;
  if (d0 <= stop) return true;
  const w = navTo(b, tx, ty) || [tx, ty];
  const dx = w[0] - b.x, dy = w[1] - b.y, d = Math.hypot(dx, dy);
  if (d < 0.5) return true;
  const step = Math.min(d, sp * swim(b.x, b.y) * dt);
  b.a = Math.atan2(dy, dx); b.x += dx / d * step; b.y += dy / d * step;
  b.moving = true; b.walk += step * 0.08;
  if (stormIs('W') && !inSafeZone(b.x, b.y)) { const I = stormAt(b.x, b.y); b.x += Math.cos(windA) * 60 * I * dt; b.y += Math.sin(windA) * 60 * I * dt; }
  cliffPush(b, 12);
  return !b.nav.fail;
}

// ---------- biomes (purely visual) ----------
// The world drifts into a different look in each direction: north = snow, east = pine forest,
// south = marsh, west = colorful autumn woods. Blending starts ~18 cells out and is complete
// by ~90 cells; the boundaries between directions wobble with noise so they aren't straight lines.
const biomeMemo = new Map();
function biome(cx, cy) {
  const key = cx * 100003 + cy;
  let b = biomeMemo.get(key);
  if (b) return b;
  if (biomeMemo.size > 80000) biomeMemo.clear();
  const d = Math.hypot(cx, cy);
  let k = Math.min(1, Math.max(0, (d - 18) / 72));
  k = k * k * (3 - 2 * k);
  const a = Math.atan2(cy, cx) + (vnoise(cx / 18, cy / 18, 90) - 0.5) * 1.3;
  const c = Math.cos(a), sn = Math.sin(a);
  // 4th powers, normalized: each direction owns its quadrant, with soft seams between them
  const N = Math.max(0, -sn) ** 4, E = Math.max(0, c) ** 4, S = Math.max(0, sn) ** 4, Wd = Math.max(0, -c) ** 4, sum = N + E + S + Wd;
  b = { N: N / sum * k, E: E / sum * k, S: S / sum * k, W: Wd / sum * k, dir: { N: N / sum, E: E / sum, S: S / sum, W: Wd / sum } };
  b.base = 1 - k;
  biomeMemo.set(key, b);
  return b;
}
// pick one biome for this cell, weighted by the blend (so mixed zones get a mix of looks)
function pickBiome(cx, cy, seed) {
  const b = biome(cx, cy), r = hash(cx, cy, seed);
  if (r < b.N) return 'N';
  if (r < b.N + b.E) return 'E';
  if (r < b.N + b.E + b.S) return 'S';
  if (r < b.N + b.E + b.S + b.W) return 'W';
  return 'base';
}
const GROUND = { base: [110, 170, 82], N: [226, 234, 240], E: [66, 112, 70], S: [94, 118, 84], W: [150, 160, 78] };
const groundMemo = new Map();
function groundCol(cx, cy) {
  const key = cx * 100003 + cy;
  let c = groundMemo.get(key);
  if (c) return c;
  if (groundMemo.size > 80000) groundMemo.clear();
  const b = biome(cx, cy), v = (vnoise(cx / 3, cy / 3, 97) - 0.5) * 10;
  const ch = i => Math.round(GROUND.base[i] * b.base + GROUND.N[i] * b.N + GROUND.E[i] * b.E + GROUND.S[i] * b.S + GROUND.W[i] * b.W + v);
  c = `rgb(${ch(0)},${ch(1)},${ch(2)})`;
  groundMemo.set(key, c);
  return c;
}
const AUTUMN = [['#e8892b', '#b8621c'], ['#d4452c', '#a12f1d'], ['#f0c23a', '#c99a1f'], ['#e0a040', '#b07a25'], ['#c2552e', '#8f3a1c'], ['#a8c24a', '#7f9a30']];
const styleMemo = new Map();
// a tree keeps its type (HP, wood, size); only the look changes with the biome
function treeLook(t) {
  let st = styleMemo.get(t.key + ':' + t.t);
  if (st) return st;
  if (styleMemo.size > 40000) styleMemo.clear();
  const T = TYPES[t.t], bi = pickBiome(t.cx, t.cy, 95), h = hash(t.cx, t.cy, 98);
  if (bi === 'E') st = { ...T, shape: 'pine', leaf: h < 0.5 ? '#2f6e44' : '#3a7a4a', dark: h < 0.5 ? '#1f5232' : '#275c36', bark: T.bark === '#e9e4d6' ? '#6b4423' : T.bark };
  else if (bi === 'N') st = { ...T, shape: 'pine', leaf: '#2d5e5a', dark: '#1e4542', snow: true, bark: '#5a4636' };
  else if (bi === 'S') st = { ...T, shape: 'willow', leaf: h < 0.5 ? '#7f9c4c' : '#6f8f44', dark: '#566f33', bark: '#5a4a3a' };
  else if (bi === 'W') { const p = AUTUMN[Math.floor(h * AUTUMN.length)]; st = { ...T, shape: 'round', leaf: p[0], dark: p[1] }; }
  else st = T;
  styleMemo.set(t.key + ':' + t.t, st);
  return st;
}

function treeAt(cx, cy) {
  if (blasted.size && blasted.has(cx + ',' + cy)) return null; // rubble, not forest
  if (Math.abs(cx - START_CX) <= 1 && Math.abs(cy) <= 1) return null;
  if (isWater(cx, cy)) return null;
  if (isCliff(cx, cy)) return null;
  if (hash(cx, cy, 1) > 0.62) return null;
  if (campClearing(cx, cy)) return null;
  const key = cx + ',' + cy;
  if (state.felled.has(key) || chestClear.has(key)) return null;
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
  { id: 'carry',  ic: '🎒', nm: 'Thicc Tail',    ds: l => `Carry ${fmt(carryCap(l))} → ${fmt(carryCap(l + 1))}${activeTrucks() ? ` (×${fmt(1 + truckBoost() * activeTrucks())} with trucks)` : ''} · max load slow ${Math.round(maxSlow(l) * 100)}%`, base: 20, g: 1.75, max: 40 },
  { id: 'jaw',    ic: '😮', nm: 'Bigger Jaw',    ds: l => `Chomp ${1 + l} → ${2 + l} trees at once`,   base: 40, g: 2.5, max: 6 },
  { id: 'speed',  ic: '💨', nm: 'Zoomies',       ds: l => `Waddle speed +8%`,                           base: 15, g: 1.6, max: 15 },
  { id: 'spear',  ic: '🗡️', nm: 'Sharper Spears', ds: l => `Warrior jab ${fmt(spearDmg(l))} → ${fmt(spearDmg(l + 1))} dmg`, base: 90, g: 1.9, max: 25 },
  { id: 'kteeth', ic: '🪓', nm: 'Kit Teeth',     ds: l => `Worker chomp ${dmgStr(kitDmg(l))} → ${dmgStr(kitDmg(l + 1))}`, base: 30, g: 1.7, max: 40 },
  { id: 'kcarry', ic: '🧺', nm: 'Kit Pouches',   ds: l => `Worker carry ${fmt(kitCap(l))} → ${fmt(kitCap(l + 1))}`, base: 40, g: 1.75, max: 40 },
  { id: 'timber', ic: '🌲', nm: 'TIMBER!',       ds: l => `Domino chance ${l * 6}% → ${(l + 1) * 6}%`, base: 80, g: 2.0, max: 8 },
  { id: 'dam',    ic: '🏗️', nm: 'Grow the Dam',  ds: l => `This dam: +6 kits of fish · wood ×${damMult(l).toFixed(1)} → ×${damMult(l + 1).toFixed(1)}`, base: 50, g: 1.55, max: 9999 },
];
const dmg = l => Math.pow(1.4, l);
// workers have their own teeth and pouch; they haul full loads to the nearest dam themselves
const kitDmg = l => 0.35 * Math.pow(1.4, l);
const kitCap = l => Math.round(8 * Math.pow(1.38, l));
const dmgStr = d => d < 100 ? d.toFixed(1) : fmt(d);
const damMult = l => 1 + l * 0.2;
// Family: a bigger dam means a bigger pond, more fish, room for more kits (like AoE houses).
// every dam level, at any dam, adds fish for 6 more kits
const popCap = () => 2 + totalLv() * 6;
// Linear on purpose: enemies don't scale, so exponential spears made warriors shred everything.
// lv0 10 · lv5 25 · lv10 40 · lv25 85 (upgrade cost still grows ×1.9 a level)
const spearDmg = l => 10 + 3 * l;
// Warriors surround a foe: RING_N evenly spaced slots in reach (RING_R out), extras wait on an outer
// ring. FOE_GUARD caps jabs per foe to about one per slot per second, however many crowd in.
const RING_N = 6, RING_R = 38, RING_OUT_R = 74, FOE_GUARD = 0.16;
// Slot around `foe` for warrior b: attackers are ordered by where they stand around it, so nobody
// has to cross through it, and spread evenly from a fixed base angle (so the ring doesn't spin).
function ringSlot(b, foe) {
  const ring = buddies.filter(o => o === b || (o.job === 'warrior' && !o.down && o.foe === foe && Math.hypot(o.x - foe.x, o.y - foe.y) < 220));
  if (foe.ringBase === undefined) foe.ringBase = Math.atan2(b.y - foe.y, b.x - foe.x);
  const rel = o => ((Math.atan2(o.y - foe.y, o.x - foe.x) - foe.ringBase) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  // the closest RING_N get the inner ring; the rest queue outside
  ring.sort((p, q) => Math.hypot(p.x - foe.x, p.y - foe.y) - Math.hypot(q.x - foe.x, q.y - foe.y));
  const inner = ring.slice(0, RING_N), outer = ring.slice(RING_N);
  const mine = inner.includes(b) ? inner : outer;
  mine.sort((p, q) => rel(p) - rel(q));
  const n = mine.length, i = mine.indexOf(b), R = mine === inner ? RING_R : RING_OUT_R;
  const ang = foe.ringBase + (i + 0.5) * Math.PI * 2 / n;
  return [foe.x + Math.cos(ang) * R, foe.y + Math.sin(ang) * R];
}
const carryCap = l => Math.round(15 * Math.pow(1.38, l));
// Truckers: 4 kits drive one truck that follows you; every truck with you adds +200% of your pouch
// Harvesters: 8 kits drive a big tree-chopping machine that runs ahead of you; its wood goes in your pouch.
// Both are "vehicles" (one list; `kind` is the kits' job) that share kits, damage, repair and wrecks.
const TRUCK_KITS = 4, TRUCK_BOOST = 2, TRUCK_HP = 240;
// The grinder: a squat, wide rock-eating machine that runs in front of the harvester and only chews cliffs.
// Lv1–100, a size every 10 levels (10 sizes), 4 more kits a size. Width and speed grow with size and level.
const GRIND_KITS = 4, GRIND_HP = 360;
const HARV_KITS = 8, HARV_HP = 480, HARV_CD = 0.25, HARV_REACH = 70, HARV_TREES = 5;
const harvDmg = () => 4 + 4 * dmg(state.lv.teeth); // per tree per chop: ~35× your own chopping at Sharper Teeth 0
const VEH = {
  trucker:   { kits: TRUCK_KITS, hp: TRUCK_HP, ic: '🚚', nm: 'truck' },
  harvester: { kits: HARV_KITS,  hp: HARV_HP,  ic: '🚜', nm: 'harvester' },
  gunner:    { kits: 6,          hp: 700,      ic: '🪖', nm: 'war wagon' },
  mover:     { kits: 100,        hp: 15000,    ic: '🏭', nm: 'Earth Mover' },
  grinder:   { kits: GRIND_KITS, hp: GRIND_HP, ic: '⛏️', nm: 'grinder' },
};
const isVehJob = j => j === 'trucker' || j === 'harvester' || j === 'gunner' || j === 'mover' || j === 'grinder';
// The Earth Mover: a factory on wheels crewed by 100 kits. You ride inside and steer; it rolls at its own fixed
// speed (Zoomies and a heavy load don't change it), flattens every tree it touches into its hopper and grinds
// through cliffs, which have HP only it can wear down (about 3s a block). It doesn't hurt foes.
const MOVER_SPEED = 200, MOVER_TURN = 2.6, MOVER_R = 104, MOVER_SC = 1.25; // px/s, rad/s, body radius against cliffs, drawing scale
const CLIFF_HP = 100, MOVER_CLIFF_DPS = 34;                 // a block lasts CLIFF_HP / MOVER_CLIFF_DPS ≈ 2.9s
const MOVER_HOPPER = 10;                                     // hopper = 10 × your pouch (at least 50K)
const cliffDmg = new Map();                                 // 'cx,cy' → damage taken (not saved: a half-eaten block heals on reload)
const riding = () => vehicles.find(o => o.kind === 'mover');
// The War Wagon: 6 warriors crew one fighting vehicle that transforms as it levels (Lv1 Humvee → Lv10 Starbreaker).
// Its turret alone out-damages its 6 warriors on foot; the crew also shoots from the hatches (jabDmg × 0.6 each).
// dps = turret damage per second, cd = seconds between shots, r = splash radius
const WW = [null,
  { nm: 'Humvee',                  w: '.50 cal machine gun',          dps: 130,  hp: 700,  cd: 0.15, k: 'mg' },
  { nm: 'Bradley',                 w: '25mm chain gun, small blasts', dps: 180,  hp: 950,  cd: 0.25, k: 'chain', r: 40 },
  { nm: 'Sherman',                 w: '75mm cannon, splash',          dps: 240,  hp: 1250, cd: 1.2,  k: 'shell', r: 70 },
  { nm: 'T-34',                    w: '85mm cannon, bigger splash',   dps: 310,  hp: 1600, cd: 1.0,  k: 'shell', r: 80 },
  { nm: 'Panzer VI Tiger',         w: '88mm, huge splash, knockback', dps: 390,  hp: 2000, cd: 1.1,  k: 'shell', r: 100, kb: 1 },
  { nm: 'Specter Plasma Tank',     w: 'plasma mortar, sets foes ablaze', dps: 490, hp: 2500, cd: 0.9, k: 'plasma', r: 95 },
  { nm: 'Ion Strider',             w: 'chain lightning, 5 targets',   dps: 610,  hp: 3100, cd: 0.45, k: 'ion' },
  { nm: 'Railhammer',              w: 'railgun, pierces a whole line', dps: 760, hp: 3800, cd: 0.9,  k: 'rail' },
  { nm: 'Void Lancer',             w: 'black-hole shell pulls foes in', dps: 940, hp: 4600, cd: 1.4,  k: 'void', r: 140 },
  { nm: 'Starbreaker Dreadnought', w: 'sweeping orbital laser',       dps: 1150, hp: 5500, cd: 0.1,  k: 'laser' },
];
const WW_MAX = WW.length - 1;
// unlocked = the biggest size / highest level you've bought; step = how many crews are aboard right now (0 = parked).
// You crew any step from 1 up to what's unlocked, one full crew of free kits at a time, so a size-3 truck can run as size 1.
const vehOut = kind => vehicles.find(o => o.kind === kind);
const unlocked = kind => kind === 'gunner' ? (state.vsize.gunner ? wwTier(state.vlv.gunner) : 0) : state.vsize[kind];
const vstep = kind => { const t = vehOut(kind); return t ? t.step : 0; };
// War wagon levels: Lv1–100 (vlv.gunner, 0 = never built). Each machine is a level (WW tier 1–10) and takes 10 upgrades:
// Lv1–10 Humvee, Lv11–20 Bradley … Lv91–100 Starbreaker. Every upgrade inside a machine is +2.5% damage and HP.
const wwTier = L => L === undefined ? (vstep('gunner') || unlocked('gunner') || 1) : Math.max(1, Math.min(WW_MAX, Math.ceil(L / VEH_PER_SIZE))); // no arg: the machine running now
const wwStep = (L = state.vlv.gunner) => L > 0 ? (L - 1) % VEH_PER_SIZE : 0;              // upgrades bought inside the top machine, 0–9
// a machine below your top one runs fully upgraded; the top one at the upgrades you've bought
const wwMult = (tier = wwTier(), L = state.vlv.gunner) => 1 + 0.025 * (tier < wwTier(L) ? VEH_PER_SIZE - 1 : wwStep(L));
const wwRange = (tier = wwTier()) => 320 + 15 * tier;
const vehMaxLv = kind => kind === 'gunner' ? WW_MAX * VEH_PER_SIZE : kind === 'mover' ? 0 : kind === 'grinder' ? GRIND_MAX : VEH_MAX; // truck/harvester Lv1–50, grinder and war wagon Lv1–100; the Earth Mover has no upgrades
const vehSizeMax = kind => kind === 'gunner' || kind === 'mover' ? 1 : kind === 'grinder' ? GRIND_SIZE_MAX : VEH_SIZE_MAX;    // one war wagon, one Earth Mover, no sizes
// You own at most one truck and one harvester, each with ONE upgrade track: Lv1 (built at a dam) … Lv50.
// Every level powers up its job a little; every 10 levels it grows a size (Lv1–10 size 1, Lv11–20 size 2 … Lv41–50
// size 5), and each size needs twice the crew of the one before (truck 4, 8, 16, 32, 64 kits; harvester 8 … 128).
// A size works like one more vehicle of the old kind. Parking keeps it, crewing it again is free, a wreck kills its
// crew and knocks it back 10 levels (from size 1: gone).
const VEH_BUILD = { trucker: 1500, harvester: 4000, gunner: 6000, mover: 1000000, grinder: 3000 }, VEH_UP = { trucker: 800, harvester: 2000, gunner: 200, mover: 0, grinder: 1000 }, VEH_UP_G = { trucker: 1.08, harvester: 1.08, gunner: 1.05, mover: 1, grinder: 1.05 }, VEH_MAX = 50, VEH_SIZE_MAX = 5, VEH_PER_SIZE = 10, GRIND_MAX = 100, GRIND_SIZE_MAX = 10;
const isSized = kind => kind === 'trucker' || kind === 'harvester' || kind === 'grinder'; // one level track, a size every 10 levels
const sizeOfLv = (L, kind) => L > 0 ? Math.min(vehSizeMax(kind), Math.ceil(L / VEH_PER_SIZE)) : 0;  // Lv1–10 → 1, Lv11–20 → 2 …
const vsize = kind => state.vsize[kind];
const vehCost = kind => Math.round(VEH_BUILD[kind] * Math.pow(1.5, state.vsize[kind]));   // build price (the war wagon / Earth Mover)
const vehUpCost = (kind, l) => Math.round(VEH_UP[kind] * Math.pow(VEH_UP_G[kind], l - 1)); // going from Lv l to l+1
// kits it takes: truck/harvester double every size, the war wagon 6 more warriors every level (Lv1 6 … Lv10 60)
const crewOf = (kind, st = vstep(kind) || 1) => kind === 'trucker' || kind === 'harvester' ? VEH[kind].kits * Math.pow(2, st - 1) : VEH[kind].kits * st; // grinder: 4 more a size
const crewAdd = (kind, cur) => crewOf(kind, cur + 1) - (cur ? crewOf(kind, cur) : 0); // kits the next step takes
const stepFor = (kind, n) => { let st = 0; while (st < vehSizeMax(kind) * (kind === 'gunner' ? WW_MAX : 1) && crewOf(kind, st + 1) <= n) st++; return st; };
const vl = kind => Math.max(0, (state.vlv[kind] || 0) - 1); // levels past Lv1 (what the slow per-level bonuses use)
const vehHp = (kind, st = vstep(kind) || 1) => kind === 'gunner' ? Math.round(WW[st].hp * wwMult(st)) : Math.round(VEH[kind].hp * (1 + 0.02 * vl(kind)) * st);
const truckBoost = (l = vl('trucker')) => 2 + 0.05 * l;                        // +200% carry per size, +5% a level
const harvPow = (l = vl('harvester')) => 1 + 0.04 * l;                         // chop damage ×
const harvTrees = (l = vl('harvester')) => HARV_TREES + Math.floor(l / 10);    // trees per chop, per size
const harvReach = (l = vl('harvester')) => HARV_REACH + 0.8 * l;
// grinder: half the width of its drum (px) and cliff damage per second; size st and levels past Lv1 l
const grindHalfW = (st = vstep('grinder') || 1, l = vl('grinder')) => 30 + 12 * (st - 1) + 0.3 * l;   // 60px wide → ~6 cells at Lv100
const grindDps = (st = vstep('grinder') || 1, l = vl('grinder')) => 20 * (1 + 0.03 * l) * (1 + 0.1 * (st - 1)); // 5s a block → ~0.7s
const vehScale = t => t.kind === 'grinder' ? 1 + 0.06 * ((t.step || 1) - 1) : t.kind === 'gunner' ? 1 + 0.035 * ((t.step || wwTier()) - 1) : 1 + 0.16 * ((t.step || 1) - 1); // bigger vehicles look bigger
const vehicles = []; // { kind, x, y, a, hp, down, kits: [buddies], nav, walk, moving }
// the truck counts once per size (a size-2 truck carries like two of the old trucks)
const activeTrucks = () => { const t = state.buddyMode === 'work' && vehicles.find(o => o.kind === 'trucker' && !o.down); return t ? t.step : 0; };
const pouchCap = () => Math.round(carryCap(state.lv.carry) * (1 + truckBoost() * activeTrucks()));
// riding the Earth Mover, your pouch is its hopper
const cap = () => riding() ? Math.max(50000, pouchCap() * MOVER_HOPPER) : pouchCap();
const isFull = () => state.carry >= cap() - 0.001;
// Weight slowdown: based on how full the pouch is (carry / capacity), not raw wood, so it stays
// relevant at every stage. Curved (^1.3) so a light load is mild and a full load really drags:
// 25% full ≈ -7%, 50% ≈ -18%, 75% ≈ -31%, full = -45% at Thicc Tail 0.
// Each Thicc Tail level shaves 1% off the max penalty, down to -30%.
const maxSlow = l => Math.max(0.30, 0.45 - l * 0.01);
const weightMult = () => 1 - maxSlow(state.lv.carry) * Math.pow(Math.min(1, state.carry / cap()), 1.3);
const cost = (u, l) => Math.ceil(u.base * Math.pow(u.g, l));

const state = {
  wood: 0, carry: 0, total: 0, felledCount: 0, hp: 100, cycle: 0, buddyMode: 'work',
  lv: { teeth: 0, carry: 0, jaw: 0, speed: 0, spear: 0, kteeth: 0, kcarry: 0, timber: 0, dam: 0 },
  vsize: { trucker: 0, harvester: 0, gunner: 0, mover: 0, grinder: 0 }, // vehicle size (0 = not built yet, up to VEH_SIZE_MAX)
  vlv: { trucker: 0, harvester: 0, gunner: 0, mover: 0, grinder: 0 },
  kills: 0, lost: 0,                  // running tallies: enemies killed, beavers lost  // vehicle upgrade levels
  gear: Array(10).fill(0),
  day: 0,      // days survived (storms come every STORM_EVERY)
  storm: null, // { k: 'N'|'E'|'S'|'W', t: seconds left }
  equip: { armor: -1, weapon: -1 }, // GEAR index worn in each slot (-1 = none) // warrior gear levels, one per GEAR item (0 = not found yet)
  fam: { idle: 0, worker: 0, warrior: 0, trucker: 0, harvester: 0, gunner: 0, mover: 0, grinder: 0 }, // kits by job (truckers in 4s, harvesters in 8s)
  mates: 0,      // females found so far (each one is farther out)
  females: [],   // [{ st: 'wild'|'follow'|'nest', x, y, t }]: several wild at once, up to FOLLOW_MAX following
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
const NURSERY_T = 300;       // a nursery's kit takes 5 minutes (2.5 day/night cycles)
const WOLF_DMG = 15, WOLF_BITE_CD = 1.3, WOLF_SPEED = 150, WOLF_LUNGE = 235, PACK = 3, BUDDY_HP = 45;
const WOUNDED = 0.5; // a kit at or below half HP limps home to heal; at 0 it dies for good
const WOLF_HP = 120, WARRIOR_HP = 80, JAB_CD = 1.0, GESTATION = 120; // one full day + night
const famSize = () => state.fam.idle + state.fam.worker + state.fam.warrior + state.fam.trucker + state.fam.harvester + state.fam.gunner + state.fam.mover + state.fam.grinder;
const wolves = [];
// Zombies: slow, tanky undead beavers that come in hordes. Lots of HP, weak bites, shamble at well
// under half your speed. Two hordes rise each night (at dusk and at midnight) and crumble at dawn;
// guards rise around every unopened treasure chest whenever you come near, day or night.
const ZOMBIE_HP = 220, ZOMBIE_DMG = 6, ZOMBIE_BITE_CD = 1.2, ZOMBIE_SPEED = 70, ZOMBIE_AGGRO = 650, ZOMBIE_MAX = 90;
const zombies = [];
// Warrior gear: 10 treasures out in the wild, each farther than the last (marked ❓ on the map).
// Opening one unlocks that gear at Lv1 for every warrior; upgrade it to Lv10 at any dam.
const GEAR = [
  { id: 'armor', slot: 'armor',  ic: '🛡️', nm: 'Bark Armor',    d: 50,  base: 150, ds: l => `Warriors take ${l * 5}% less damage` },
  { id: 'sword', slot: 'weapon',  ic: '⚔️', nm: 'Iron Sword',    d: 75,  base: 200, ds: l => `+${l * 3} damage per jab` },
  { id: 'helm', slot: 'armor',   ic: '⛑️', nm: 'Acorn Helmet',  d: 100,  base: 220, ds: l => `+${l * 15} warrior HP` },
  { id: 'boots', slot: 'armor',  ic: '👢', nm: 'Swift Boots',   d: 130,  base: 250, ds: l => `+${l * 6}% speed, jabs ${l * 4}% faster` },
  { id: 'moss', slot: 'armor',   ic: '🌿', nm: 'Moss Cloak',    d: 160,  base: 300, ds: l => `Warriors heal ${(0.5 + 0.5 * l).toFixed(1)} HP/s anywhere` },
  { id: 'thorns', slot: 'armor', ic: '🌵', nm: 'Thorn Mail',    d: 190, base: 350, ds: l => `Biters take ${3 + 3 * l} back` },
  { id: 'torch', slot: 'weapon',  ic: '🔥', nm: 'Torch',         d: 225, base: 450, ds: l => `Jabs set foes on fire: ${2 * l}/s for 3s (zombies ×1.5)` },
  { id: 'musket', slot: 'weapon', ic: '🔫', nm: 'Beaver Musket', d: 260, base: 550, ds: l => `A ${6 + 4 * l}-dmg shot every 2.5s, hits eagles up high` },
  { id: 'bombs', slot: 'weapon',  ic: '💣', nm: 'Bomb Satchel',  d: 300, base: 650, ds: l => `Lob a bomb every 8s: ${10 + 5 * l} to every foe it lands near` },
  { id: 'saber', slot: 'weapon',  ic: '✨', nm: 'Glow Saber',    d: 350, base: 800, ds: l => `+${l * 3} dmg, each jab also slices 2 more foes in reach` },
];
const GEAR_MAX = 10, GEAR_G = 1.55;
const gearIx = Object.fromEntries(GEAR.map((g, i) => [g.id, i]));
// Warriors wear one armor and wield one weapon at a time (state.equip); only those two take effect.
const gearLv = id => { const i = gearIx[id]; return state.equip[GEAR[i].slot] === i ? state.gear[i] : 0; };
const equippedSum = () => ['armor', 'weapon'].reduce((a, k) => a + (state.equip[k] >= 0 ? state.gear[state.equip[k]] : 0), 0);
const gearCost = (g, l) => Math.ceil(g.base * Math.pow(GEAR_G, l - 1)); // l → l+1
const jabDmg = () => spearDmg(state.lv.spear) + 3 * gearLv('sword') + 3 * gearLv('saber');
// Eagles: always out, day and night. Each one owns a territory and circles over it; get too close
// and it dive-bombs you (or any beaver). Tougher than wolves: more HP, bigger hits, and spears only
// reach it when it swoops low.
const EAGLE_HP = 260, EAGLE_DMG = 25, EAGLE_AGGRO = 165, EAGLE_LEASH = 520, EAGLE_RESPAWN = 240, EAGLE_CHUNK = 20;
const eagles = [];
const deadEagles = new Map(); // territory key -> time killed
let nightSpawned = false, warned = false, hordeTwo = false;
const isNight = () => state.cycle >= DAY_LEN;
// 0 = full day, 1 = full night, with a 6s dusk/dawn fade
function darkness() {
  const c = state.cycle;
  if (c < DAY_LEN - 6) return 0;
  if (c < DAY_LEN) return (c - (DAY_LEN - 6)) / 6;
  if (c < CYCLE - 6) return 1;
  return (CYCLE - c) / 6;
}
// every dam (the main one plus outposts) is a safe zone and a wood drop-off
function allDams() {
  const out = [{ x: DAM_X, y: DAM_Y, cx: 0, cy: 0, r: damZone(), lv: state.lv.dam, pd: [0, -1], main: true, n: 1 }];
  outposts.forEach((o, i) => out.push({ x: o.x, y: o.y, cx: o.cx, cy: o.cy, r: damZone(o.lv), lv: o.lv, pd: o.pd, main: false, ref: o, n: i + 2 }));
  return out;
}
function damAt(x, y) { for (const d of allDams()) if (Math.hypot(x - d.x, y - d.y) < d.r) return d; return null; }
const inSafeZone = (x, y) => !!damAt(x, y);
function nearestDam(x, y) {
  let best = null, bd = Infinity;
  for (const d of allDams()) { const dd = Math.hypot(x - d.x, y - d.y); if (dd < bd) { bd = dd; best = d; } }
  return best;
}
// the dam you're standing in (or the closest one): what "Grow the Dam" upgrades
const curDam = () => damAt(player.x, player.y) || nearestDam(player.x, player.y);
const lvOf = u => u.id === 'dam' ? curDam().lv : state.lv[u.id];
function pushOutOfZones(e, pad) {
  for (const d of allDams()) {
    const zd = Math.hypot(e.x - d.x, e.y - d.y), keep = d.r + pad;
    if (zd < keep) { e.x = d.x + (e.x - d.x) / (zd || 1) * keep; e.y = d.y + (e.y - d.y) / (zd || 1) * keep; }
  }
}
const wasps = [];
const nestPopped = new Set();
let hurtT = -9, invulnUntil = 0;
const hasNest = t => t.t > 0 && hash(t.cx, t.cy, 30) < NEST_CHANCE && !nestPopped.has(t.key);

// ---------- save (browser cookies) ----------
const COOKIE_AGE = 60 * 60 * 24 * 365 * 2; // 2 years
function setCookie(name, val) {
  document.cookie = `${name}=${val}; max-age=${COOKIE_AGE}; path=/; SameSite=Lax`;
}
function getCookie(name) {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? m[1] : null;
}
function delCookie(name) { document.cookie = `${name}=; max-age=0; path=/; SameSite=Lax`; }

// The forest map (every felled tree) is too big for cookies: cookies ride along on every request,
// and a big one gets the page refused. So progress lives in cookies, and the stump map lives in
// localStorage, packed as one 256-bit bitmap per 16×16-cell chunk (≈45 bytes per chunk).
const CH = 16;
function encodeFelled() {
  const chunks = new Map();
  for (const k of state.felled) {
    const i = k.indexOf(','), cx = +k.slice(0, i), cy = +k.slice(i + 1);
    const kx = Math.floor(cx / CH), ky = Math.floor(cy / CH), ck = kx + ',' + ky;
    let a = chunks.get(ck);
    if (!a) { a = new Uint8Array(CH * CH / 8); chunks.set(ck, a); }
    const bit = (cy - ky * CH) * CH + (cx - kx * CH);
    a[bit >> 3] |= 1 << (bit & 7);
  }
  const o = {};
  for (const [ck, a] of chunks) o[ck] = btoa(String.fromCharCode(...a));
  return JSON.stringify(o);
}
function decodeFelled(str) {
  const o = JSON.parse(str), out = [];
  for (const ck in o) {
    const [kx, ky] = ck.split(',').map(Number), bin = atob(o[ck]);
    for (let bit = 0; bit < CH * CH; bit++) {
      if (bin.charCodeAt(bit >> 3) & (1 << (bit & 7))) out.push((kx * CH + bit % CH) + ',' + (ky * CH + Math.floor(bit / CH)));
    }
  }
  return out;
}

function load() {
  if (/[?&]reset\b/.test(location.search)) {
    delCookie('db_save'); delCookie('db_felled'); delCookie('db_panel');
    localStorage.removeItem('dambeaver'); localStorage.removeItem('db_forest'); localStorage.removeItem('db_build'); localStorage.removeItem('db_camps');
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
    try { const fm = localStorage.getItem('db_forest'); if (fm) felled = felled.concat(decodeFelled(fm)); } catch (e) {}
    try {
      const bd = JSON.parse(localStorage.getItem('db_build') || 'null');
      if (bd) {
        for (const k of bd.c || []) canals.add(k);
        if (!bd.w && canals.size) widenOld = [...canals]; // canals from before they were 2 wide: widened once, below
        for (const k of bd.x || []) blasted.add(k);
        for (const [cx, cy, lv, px, py] of bd.d || []) outposts.push({ cx, cy, x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL, lv: lv || 1, pd: px === undefined ? pondDir(cx, cy) : [px, py] });
        for (const [x, y, t] of bd.n || []) nurseries.push({ x, y, t: t || 0 });
      }
    } catch (e) {}
    try {
      const cm = JSON.parse(localStorage.getItem('db_camps') || 'null');
      if (cm) {
        for (const [k, cx, cy] of cm.o || []) campOver.set(k, cx === undefined ? null : { key: k, cx, cy, x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL });
        campDebt = (cm.d || []).slice();
      }
    } catch (e) {}
    if (!s) return;
    Object.assign(state.lv, s.lv || {});
    // Kit Teeth briefly started at the player's teeth level; saves from before kv 1 start it from scratch
    if (!s.kv) state.lv.kteeth = 0;
    if (s.fam) Object.assign(state.fam, s.fam);
    if (Array.isArray(s.vh)) { const [a, b, c, d] = s.vh; state.vsize.trucker = Math.min(VEH_SIZE_MAX, a | 0); state.vsize.harvester = Math.min(VEH_SIZE_MAX, b | 0); /* older saves: vehicles owned → size */ state.vlv.trucker = c | 0; state.vlv.harvester = d | 0;
      // vv 2: one track, vlv = Lv1–50 and the size follows it. Older saves had size 1–5 plus a separate Lv0–10:
      // land on the same size, as far into it as the old level went
      for (const k of ['trucker', 'harvester']) {
        const sz = state.vsize[k], ol = state.vlv[k];
        state.vlv[k] = s.vv >= 2 ? Math.min(VEH_MAX, ol) : sz ? Math.min(sz * VEH_PER_SIZE, (sz - 1) * VEH_PER_SIZE + 1 + ol) : 0;
        state.vsize[k] = sizeOfLv(state.vlv[k], k);
      }
      state.vlv.grinder = Math.min(GRIND_MAX, s.vh[7] | 0); state.vsize.grinder = sizeOfLv(state.vlv.grinder, 'grinder'); state.vsize.gunner = Math.min(1, s.vh[4] | 0);
      // vv 3: the war wagon is Lv1–100. Before, vh[5] was its machine Lv0–9: start at that machine, no upgrades yet
      { const g = s.vh[5] | 0; state.vlv.gunner = s.vv >= 3 ? Math.min(WW_MAX * VEH_PER_SIZE, g) : (state.vsize.gunner || g) ? Math.min(WW_MAX - 1, g) * VEH_PER_SIZE + 1 : 0; } state.vsize.mover = Math.min(1, s.vh[6] | 0); }
    if (Array.isArray(s.g)) s.g.forEach((l, i) => { if (i < state.gear.length) state.gear[i] = Math.max(0, Math.min(GEAR_MAX, l | 0)); }); // warrior gear (saves before gear have none)
    state.day = s.dy | 0;
    state.kills = s.kk | 0; state.lost = s.kl | 0; // saves before the tallies start at 0
    if (Array.isArray(s.st) && 'NESW'.includes(s.st[0]) && s.st[1] > 0) state.storm = { k: s.st[0], t: Math.min(CYCLE, s.st[1]) };
    if (Array.isArray(s.eq)) { state.equip.armor = s.eq[0]; state.equip.weapon = s.eq[1]; }
    else if (state.lv.buddy) state.fam.worker = state.lv.buddy; // old saves: bought buddies become workers
    delete state.lv.buddy;
    state.mates = s.mates || 0;
    // females: compact [st, x, y, t] (st 0 wild, 1 follow, 2 nest); older saves had a single `mate`
    const ST = ['wild', 'follow', 'nest'];
    if (Array.isArray(s.fem)) state.females = s.fem.filter(f => Array.isArray(f) && typeof f[1] === 'number').map(f => ({ st: ST[f[0]] || 'wild', x: f[1], y: f[2], t: f[3] || 0 }));
    else if (s.mate && typeof s.mate.x === 'number') state.females = [{ st: s.mate.st || 'wild', x: s.mate.x, y: s.mate.y, t: s.mate.t || 0 }];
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
    lv: state.lv, hp: Math.ceil(player.hp), cycle: Math.round(state.cycle), buddyMode: state.buddyMode, fam: state.fam, mates: state.mates, kv: 1, vv: 3, dy: state.day, kk: state.kills, kl: state.lost, st: state.storm ? [state.storm.k, Math.round(state.storm.t)] : 0, g: state.gear, eq: [state.equip.armor, state.equip.weapon], vh: [state.vsize.trucker, state.vsize.harvester, state.vlv.trucker, state.vlv.harvester, state.vsize.gunner, state.vlv.gunner, state.vsize.mover, state.vlv.grinder],
    fem: state.females.map(f => [['wild', 'follow', 'nest'].indexOf(f.st), Math.round(f.x), Math.round(f.y), Math.round(f.t || 0)]), px: Math.round(state.px), py: Math.round(state.py),
  })));
  if (buildDirty || nurseries.length) { // nurseries tick, so their progress is written every save
    try { localStorage.setItem('db_build', JSON.stringify({ w: 2, c: [...canals], x: [...blasted], d: outposts.map(o => [o.cx, o.cy, o.lv, o.pd[0], o.pd[1]]), n: nurseries.map(n => [Math.round(n.x), Math.round(n.y), Math.round(n.t)]) })); buildDirty = false; } catch (e) {}
  }
  if (campsDirty) {
    try { localStorage.setItem('db_camps', JSON.stringify({ o: [...campOver].map(([k, c]) => c ? [k, c.cx, c.cy] : [k]), d: campDebt.map(Math.round) })); campsDirty = false; } catch (e) {}
  }
  if (state.felled.size !== savedFelled) {
    try { localStorage.setItem('db_forest', encodeFelled()); savedFelled = state.felled.size; delCookie('db_felled'); } catch (e) {}
  }
}
let savedFelled = -1;
load();
// old 1-wide canals: add the cell beside each one, across its run (east of a north–south stretch, south of an east–west one)
if (widenOld) {
  for (const k of widenOld) {
    const [cx, cy] = k.split(',').map(Number), w = (x, y) => isWater(x, y);
    const nV = w(cx, cy - 1) || w(cx, cy + 1), nH = w(cx - 1, cy) || w(cx + 1, cy);
    const [sx, sy] = nH && !nV ? [cx, cy + 1] : [cx + 1, cy];
    if (!isCliff(sx, sy) && !isWater(sx, sy)) canals.add(sx + ',' + sy);
  }
  widenOld = null; buildDirty = true;
}
setInterval(save, 4000);
window.addEventListener('beforeunload', save);
window.addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });

if (isCliff(Math.floor(state.px / CELL), Math.floor(state.py / CELL))) { state.px = (START_CX + 0.5) * CELL; state.py = 0.5 * CELL; }
const player = { x: state.px, y: state.py, a: 0, moving: false, chomp: 0, chompT: 0, walk: 0, hp: state.hp };
const maxHpOf = b => b.job === 'warrior' ? WARRIOR_HP + 15 * gearLv('helm') : BUDDY_HP;
function newKit(job, x, y) {
  const b = { job, hp: 0, down: false, carry: 0, logs: 0, x, y, a: Math.random() * 7, target: null, chompT: Math.random(), chomp: 0, jab: 0, jabCd: 0, walk: 0, moving: false };
  b.hp = maxHpOf(b);
  buddies.push(b);
  return b;
}
// Build the family from the saved job counts.
function syncBuddies() {
  buddies.length = 0;
  for (const job of ['worker', 'warrior', 'idle', 'trucker', 'harvester', 'gunner', 'mover', 'grinder']) for (let i = 0; i < state.fam[job]; i++) {
    newKit(job, DAM_X + (Math.random() - .5) * 80, DAM_Y + (Math.random() - .5) * 40);
  }
}
syncBuddies();
// Put the crew back in its vehicle on load: as many full crews as it has aboard (up to what's unlocked), the rest rest.
// Saves from when you could own several trucks or harvesters merge into one, one size per old vehicle.
function syncVehicles() {
  vehicles.length = 0;
  for (const kind in VEH) {
    const tk = buddies.filter(b => b.job === kind);
    if (!isSized(kind)) state.vsize[kind] = Math.min(vehSizeMax(kind), Math.max(state.vsize[kind], Math.floor(tk.length / VEH[kind].kits)));
    const st = Math.min(unlocked(kind), stepFor(kind, tk.length));
    if (st >= 1) {
      const t = makeVehicle(kind, tk.splice(0, crewOf(kind, st)), DAM_X + 120 + vehicles.length * 40, DAM_Y + 40);
      if (kind === 'mover') { t.x = player.x; t.y = player.y; } // you were riding it
    }
    for (const b of tk) { b.job = 'idle'; state.fam[kind]--; state.fam.idle++; } // leftovers rest
  }
}
function makeVehicle(kind, kits, x, y) {
  const st = Math.max(1, stepFor(kind, kits.length));
  const t = { truck: true, kind, step: st, x, y, a: 0, ta: 0, hp: vehHp(kind, st), down: false, kits, walk: 0, moving: false, chompT: 0, chomp: 0 };
  for (const b of kits) { b.job = kind; b.target = null; b.hauling = false; b.x = x; b.y = y; }
  vehicles.push(t);
  return t;
}
syncVehicles();
// Anyone currently out following/working (workers, warriors, or autonomous vehicles — everyone SLEEP/WORK governs).
const hasActiveFam = () => !!(state.fam.worker || state.fam.warrior || vehicles.some(t => t.kind !== 'mover'));
// Move one kit into a job ('worker' | 'warrior' | 'idle'). Takes an idle kit first, else one from the other job.
function assign(job, dir) {
  if (isVehJob(job)) return vehStep(job, dir);
  let from;
  if (dir < 0) { if (!state.fam[job]) return; from = job; job = 'idle'; }
  else { if (!state.fam.idle) return nag('🍼 No free kits: tap − on another job first'); from = 'idle'; }
  if (from === job) return;
  // prefer someone who's at home and healthy
  const pool = buddies.filter(b => b.job === from).sort((p, q) => (p.down - q.down) || (inSafeZone(q.x, q.y) - inSafeZone(p.x, p.y)));
  const b = pool[0]; if (!b) return;
  const f = b.hp / maxHpOf(b), wake = dir > 0 && !hasActiveFam() && state.buddyMode === 'sleep';
  state.fam[from]--; state.fam[job]++;
  b.job = job; b.target = null; b.hp = f * maxHpOf(b);
  if (wake) state.buddyMode = 'work';
  floatText(b.x, b.y - 30, job === 'warrior' ? '🗡️ warrior!' : job === 'worker' ? '🪓 worker!' : '🏠 resting', job === 'warrior' ? '#ffb3a0' : '#fff3a0', 13);
  refreshUI(); save();
}

// Crews only ever come from free (resting) kits: to crew a vehicle, free kits from other jobs with − first.
const crewPool = () => buddies.filter(b => b.job === 'idle').sort((p, q) => (p.down - q.down) || (inSafeZone(q.x, q.y) - inSafeZone(p.x, p.y)) || (Math.hypot(p.x - player.x, p.y - player.y) - Math.hypot(q.x - player.x, q.y - player.y)));
const nag = (msg) => { if (now - lockNag > 1.5) { lockNag = now; floatText(player.x, player.y - 44, msg, '#ffd678', 15); } };
const stepName = (kind, st) => kind === 'gunner' ? `Lv${st} ${WW[st].nm}` : kind === 'mover' ? 'the Earth Mover' : `size ${st} ${VEH[kind].nm}`;
const vehLabel = kind => stepName(kind, vstep(kind) || unlocked(kind) || 1);
const vehLast = {}; // the step it ran at before you parked it (R/T/Y sends it back out at that)
// + puts one more full crew of free kits aboard (sending it out at step 1); − sends one crew home (parking it from step 1).
function vehStep(kind, d, quiet) {
  const V = VEH[kind], max = unlocked(kind);
  let t = vehOut(kind);
  const cur = t ? t.step : 0;
  if (d < 0) {
    if (!t) return;
    if (cur <= 1) return assignVehicle(kind, -1);
    const n = crewAdd(kind, cur - 1), off = t.kits.splice(t.kits.length - n, n), f = t.hp / vehHp(kind);
    off.forEach((b, i) => { b.job = 'idle'; b.down = false; b.hp = maxHpOf(b); b.x = t.x + (i - off.length / 2) * 12; b.y = t.y + 14; });
    state.fam[kind] -= off.length; state.fam.idle += off.length;
    t.step--; t.hp = f * vehHp(kind);
    if (!quiet) floatText(t.x, t.y - 44, `${V.ic} down to ${stepName(kind, t.step)} · ${off.length} kits freed`, '#fff3a0', 15);
    refreshUI(); save(); return;
  }
  if (!max) return nag(`${V.ic} Build a ${V.nm} first (Vehicles, at a dam)`);
  if (cur >= max) return nag(kind === 'gunner' ? `🪖 Lv${max} is the highest you've unlocked` : kind === 'mover' ? '🏭 The Earth Mover is already rolling' : `${V.ic} Size ${max} is the biggest you've unlocked (Lv${max * VEH_PER_SIZE + 1} grows it)`);
  const need = crewAdd(kind, cur), kits = crewPool().slice(0, need);
  if (kits.length < need) return nag(`🍼 ${stepName(kind, cur + 1)} needs ${need} more free kits (${state.fam.idle} free): tap − on another job first`);
  const wake = kind !== 'mover' && !hasActiveFam() && state.buddyMode === 'sleep';
  for (const b of kits) { state.fam.idle--; state.fam[kind]++; }
  if (!t) {
    // the Earth Mover rolls up to you and you climb in; the others start where their crew is (never inside a cliff)
    const mv = kind === 'mover';
    let x = mv ? player.x : kits.reduce((a, b) => a + b.x, 0) / kits.length;
    let y = mv ? player.y : kits.reduce((a, b) => a + b.y, 0) / kits.length;
    if (!mv) {
      const bad = (px, py) => isCliff(Math.floor(px / CELL), Math.floor(py / CELL)) || (kind === 'grinder' && grindBlocked(px, py, GRIND_BODY));
      if (bad(x, y) || Math.hypot(x - kits[0].x, y - kits[0].y) > 200) { x = kits[0].x; y = kits[0].y; }
      if (bad(x, y)) { x = player.x; y = player.y; }
    }
    t = makeVehicle(kind, kits, x, y); t.a = mv ? player.a : t.a; t.ta = t.a;
    if (mv && moverBlocked(t.x, t.y)) moverGrind(t, 999); // too tight a spot: it clears room for itself
    else if (!mv) { cliffPush(t, 14); for (const b of t.kits) { b.x = t.x; b.y = t.y; } }
    if (wake) state.buddyMode = 'work';
    if (!quiet) floatText(t.x, t.y - (mv ? 120 : 44), mv ? '🏭 EARTH MOVER ROLLS OUT! You\'re driving' : kind === 'gunner' ? `🪖 ${WW[1].nm.toUpperCase()} ROLLS OUT!` : kind === 'trucker' ? `🚚 TRUCK OUT! +${Math.round(truckBoost() * 100)}% carry` : kind === 'grinder' ? '⛏️ GRINDER OUT! Face a cliff to chew through it' : '🚜 HARVESTER OUT! Clears the way ahead', '#9be3ff', mv ? 22 : 18);
    if (mv) shake = Math.max(shake, 10);
    for (let i = 0; i < 12; i++) chip(t.x + (Math.random() - .5) * 50, t.y - 6, i % 2 ? '#d94c3a' : '#ffd23f');
  } else {
    const f = t.hp / vehHp(kind);
    for (const b of kits) { b.job = kind; b.target = null; b.hauling = false; t.kits.push(b); }
    t.step++; t.hp = f * vehHp(kind);
    if (!quiet) floatText(t.x, t.y - 44, kind === 'gunner' ? `🪖 → ${WW[t.step].nm.toUpperCase()}!` : `${V.ic} ${V.nm.toUpperCase()} → SIZE ${t.step}`, '#9be3ff', 17);
  }
  refreshUI(); save();
}
// Park it (all crews rest), or send it back out at the step it last ran at, as far as your free kits go.
function assignVehicle(kind, dir) {
  const V = VEH[kind], t = vehOut(kind);
  if (dir < 0) {
    if (!t) return;
    vehLast[kind] = t.step;
    vehicles.splice(vehicles.indexOf(t), 1);
    const N = t.kits.length;
    t.kits.forEach((b, i) => { b.job = 'idle'; b.down = false; b.hp = maxHpOf(b); b.x = t.x + (i - N / 2) * 12; b.y = t.y + 10; });
    state.fam[kind] -= N; state.fam.idle += N;
    if (kind === 'mover') { player.x = t.x; player.y = t.y; moveCollide(player, player.x, player.y, 16); } // you climb out where it stood
    floatText(t.x, t.y - 40, `🏠 ${V.nm} parked (still yours), ${N} kits free`, '#fff3a0', 14);
    refreshUI(); save(); return;
  }
  if (t) return;
  const want = Math.min(unlocked(kind), vehLast[kind] || unlocked(kind));
  vehStep(kind, 1);
  for (let i = 1; i < want && vehOut(kind) && state.fam.idle >= crewAdd(kind, i); i++) vehStep(kind, 1, true);
}
// Build the vehicle or unlock the next size, at a dam. Unlocking takes no kits: crew the extra size with + when you want it.
function buyVehSize(kind) {
  const V = VEH[kind], sz = state.vsize[kind], c = vehCost(kind);
  if (sz >= vehSizeMax(kind)) return;
  if (!inSafeZone(player.x, player.y)) return nag(`🔒 ${sz ? 'Grow' : 'Build'} your ${V.nm} at a dam`);
  if (state.wood < c) return nag(`${V.ic} That costs 🪵${fmt(c)}`);
  state.wood -= c; state.vsize[kind]++;
  if (isSized(kind) || kind === 'gunner') state.vlv[kind] = Math.max(1, state.vlv[kind]); // a rebuilt war wagon keeps its levels
  if (!sz) {
    floatText(player.x, player.y - 70, `${V.ic} ${(kind === 'gunner' ? WW[1].nm : V.nm).toUpperCase()} BUILT! -🪵${fmt(c)}`, '#ffe08a', 18);
    if (state.fam.idle >= crewAdd(kind, 0)) vehStep(kind, 1); // crew it straight away if enough kits are free
  } else floatText(player.x, player.y - 70, `${V.ic} SIZE ${sz + 1} UNLOCKED · + crews it (${V.kits} free kits)`, '#ffe08a', 17);
  refreshUI(); save();
}

// ---------- input ----------
const keys = {};
window.addEventListener('keydown', e => {
  if (e.key.toLowerCase() === 'm' || (e.key === 'Escape' && mapOpen)) { setMap(!mapOpen); return; }
  if (e.key.toLowerCase() === 'g' || (e.key === 'Escape' && gearMenuOpen)) { setGearMenu(!gearMenuOpen); return; }
  if (mapOpen || gearMenuOpen) return;
  keys[e.key.toLowerCase()] = true;
  const n = parseInt(e.key, 10);
  if (n >= 1 && n <= UPS.length) buy(UPS[n - 1]);
  if (e.key === 'Escape' && !document.getElementById('panel').classList.contains('hidden')) { setPanel(true); return; }
  if (e.key.toLowerCase() === 'u') { if (document.getElementById('panel').classList.contains('hidden')) openUpgrades(); else setPanel(true); }
  if (e.key.toLowerCase() === 'b') toggleBuild();
  if (e.key.toLowerCase() === 'c') setDigging(!digging);
  if (e.key.toLowerCase() === 'v') placeOutpost();
  if (e.key.toLowerCase() === 'x') assignVehicle('grinder', vehicles.some(o => o.kind === 'grinder') ? -1 : 1);
  if (e.key.toLowerCase() === 'n') placeNursery();
  if (e.key.toLowerCase() === 'q') assign('worker', 1);
  if (e.key.toLowerCase() === 'e') assign('warrior', 1);
  if (e.key.toLowerCase() === 'r') assignVehicle('trucker', vehicles.some(o => o.kind === 'trucker') ? -1 : 1); // crew / park
  if (e.key.toLowerCase() === 't') assignVehicle('harvester', vehicles.some(o => o.kind === 'harvester') ? -1 : 1);
  if (e.key.toLowerCase() === 'y') assignVehicle('gunner', vehicles.some(o => o.kind === 'gunner') ? -1 : 1);
  if (e.key.toLowerCase() === 'f') assignVehicle('mover', vehicles.some(o => o.kind === 'mover') ? -1 : 1);
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault();
});
window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
// Phones/tablets: touch & hold anywhere, drag in a direction to steer (floating joystick).
// Desktop: click & hold to walk toward the cursor.
const IS_TOUCH = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window || navigator.maxTouchPoints > 0;
document.body.classList.toggle('touch', IS_TOUCH);
const NARROW = matchMedia('(max-width: 700px)');
const buildEl = document.getElementById('build');
const JOY_R = 60;
let pointer = null; // { id, x, y, ox, oy }
let mouseAt = null;
cv.addEventListener('pointerdown', e => {
  const ic = iconAt(e.clientX, e.clientY);
  if (ic) { if (ic.mode === 'ups') openUpgrades(); else setBuddyMode(ic.mode); e.preventDefault(); return; }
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
// The panel is a full-screen menu of collapsible sections; which ones are open is remembered.
let secOpen = {};
try { secOpen = JSON.parse(localStorage.getItem('db_secs') || '{}'); } catch (e) {}
function section(id, title, openByDefault) {
  const el = document.createElement('div');
  el.className = 'sec' + ((secOpen[id] ?? openByDefault) ? ' open' : '');
  el.innerHTML = `<button class="secHead"><span class="secT">${title}</span><span class="secB" id="sb_${id}"></span><span class="secArr">▸</span></button><div class="secBody"></div>`;
  el.querySelector('.secHead').onclick = () => {
    el.classList.toggle('open'); secOpen[id] = el.classList.contains('open');
    try { localStorage.setItem('db_secs', JSON.stringify(secOpen)); } catch (e) {}
  };
  upsEl.appendChild(el);
  return el.querySelector('.secBody');
}
const secFam = section('fam', '🦫 Family', true), secVeh = section('veh', '🚚 Vehicles', true), secYou = section('you', '🐾 You', true),
  secKits = section('kits', '🍼 Kits &amp; Warriors', false), secDam = section('dam', '🏗️ This Dam', false);
// Family: who's in the family and what they do
const famEl = document.createElement('div');
famEl.className = 'fam';
// One kit budget: every kit is either free (resting at a dam) or in exactly one job. + only ever uses free kits,
// − always frees them, so the big "free" number is all you need to watch.
const KJOBS = [
  { j: 'worker', ic: '🪓', nm: 'Workers', key: 'Q', col: '#e0a040', ds: 'chomp trees near you and haul wood home' },
  { j: 'warrior', ic: '🗡️', nm: 'Warriors', key: 'E', col: '#e0604a', ds: 'follow you and fight' },
  { j: 'trucker', ic: '🚚', nm: 'Truck crew', key: 'R', col: '#5aa8e0', veh: true },
  { j: 'harvester', ic: '🚜', nm: 'Harvester crew', key: 'T', col: '#7fd37a', veh: true },
  { j: 'gunner', ic: '🪖', nm: 'War wagon crew', key: 'Y', col: '#b48be8', veh: true },
  { j: 'grinder', ic: '⛏️', nm: 'Grinder crew', key: 'X', col: '#e0734f', veh: true },
  { j: 'mover', ic: '🏭', nm: 'Earth Mover crew', key: 'F', col: '#9aa3ad', veh: true },
];
famEl.innerHTML = `<div class="kBudget"><div class="kTop"><span class="kFreeN" id="kFree">0</span><span class="kFreeL">free kits<br><small id="kTotal"></small></span></div>
  <div class="kBar" id="kBar"></div></div>
  <div class="kRows">${KJOBS.map(k => `<div class="kRow" id="kr_${k.j}"><span class="kDot" style="background:${k.col}"></span><span class="kIc">${k.ic}</span>
    <div class="kTx"><b>${k.nm} <i>[${k.key}]</i></b><small class="kDs"></small></div><b class="kN"></b>
    <button class="kB" data-j="${k.j}" data-d="-1" aria-label="Free ${k.veh ? 'one crew of' : 'one'} ${k.nm}">−</button><button class="kB plus" data-j="${k.j}" data-d="1" aria-label="Add ${k.veh ? 'one crew to' : 'one'} ${k.nm}">+</button></div>`).join('')}</div>
  <div class="famHint">+ only ever uses free kits · − frees them · vehicles take a whole crew per tap (truck 4, harvester 8, war wagon 6, grinder 4, Earth Mover 100)</div>
  <button class="kAll" id="kAll">🏠 Everyone rests (free every kit)</button>
  <div class="famNote" id="famNote"></div>`;
famEl.querySelectorAll('.kB').forEach(b => { b.onclick = () => assign(b.dataset.j, +b.dataset.d); });
famEl.querySelector('#kAll').onclick = () => {
  for (const t of vehicles.slice()) assignVehicle(t.kind, -1);
  for (const j of ['worker', 'warrior']) while (state.fam[j]) assign(j, -1);
};
secFam.appendChild(famEl);
// Warrior Gear lives in its own menu (⚔️ button, or G): equip anywhere, upgrade at a dam.
// The dam panel just links to it.
const gearEl = document.createElement('button');
gearEl.className = 'up gearLink';
gearEl.innerHTML = `<span class="ic">⚔️</span><span><div class="nm">Warrior Gear</div><div class="ds" id="gearLinkDs"></div></span><span><div class="cost">Open ›</div><div class="key">[G]</div></span>`;
gearEl.onclick = () => setGearMenu(true);
secKits.appendChild(gearEl);
const gearMenuEl = document.getElementById('gearMenu'), gearListEl = document.getElementById('gearList');
let gearMenuOpen = false;
function setGearMenu(open) {
  gearMenuOpen = open;
  gearMenuEl.classList.toggle('hidden', !open);
  if (open) {
    if (typeof mapOpen !== 'undefined' && mapOpen) setMap(false);
    document.getElementById('help').classList.add('hidden');
    for (const k in keys) keys[k] = false;
    renderGearMenu();
  }
  last = performance.now();
}
function equipGear(i) {
  const g = GEAR[i];
  if (!state.gear[i]) return;
  state.equip[g.slot] = state.equip[g.slot] === i ? -1 : i; // tap the worn one again to take it off
  renderGearMenu(); refreshUI(); save();
}
function renderGearMenu() {
  if (!gearMenuOpen) return;
  const safe = inSafeZone(player.x, player.y);
  const slotBox = slot => {
    const i = state.equip[slot], g = GEAR[i];
    return `<div class="gSlot"><div class="gSlotT">${slot === 'armor' ? '🛡️ Armor' : '⚔️ Weapon'}</div>` +
      (g ? `<div class="gSlotI">${g.ic}</div><div class="gSlotN">${g.nm} Lv${state.gear[i]}</div><div class="gSlotD">${g.ds(state.gear[i])}</div>` : `<div class="gSlotI">—</div><div class="gSlotN">Nothing ${slot === 'armor' ? 'worn' : 'equipped'}</div>`) + '</div>';
  };
  const card = i => {
    const g = GEAR[i], l = state.gear[i];
    if (!l) return `<div class="gCard unknown"><div class="gIc">❓</div><div class="gTx"><b>Unknown treasure</b><span>Somewhere ~${g.d} cells from home · look for ❓ on the 🗺️ map</span></div></div>`;
    const on = state.equip[g.slot] === i, maxed = l >= GEAR_MAX, c = gearCost(g, l);
    const upOk = !maxed && safe && state.wood >= c;
    return `<div class="gCard${on ? ' on' : ''}"><div class="gIc">${g.ic}</div><div class="gTx"><b>${g.nm} <i>Lv${l}</i></b><span>${maxed ? g.ds(l) + ' · MAXED' : g.ds(l) + ' → ' + g.ds(l + 1)}</span></div>` +
      `<div class="gBtns"><button data-eq="${i}" class="${on ? 'on' : ''}">${on ? '✓ Equipped' : 'Equip'}</button>` +
      `<button data-up="${i}" ${upOk ? '' : 'disabled'}>${maxed ? 'Maxed' : `⬆ 🪵${fmt(c)}`}</button></div></div>`;
  };
  const list = slot => GEAR.map((g, i) => g.slot === slot ? card(i) : '').join('');
  const found = state.gear.filter(l => l).length;
  gearListEl.innerHTML = `<div class="gSlots">${slotBox('armor')}${slotBox('weapon')}</div>` +
    `<div class="gNote">All your warriors wear the same loadout: one armor and one weapon. ${found}/${GEAR.length} treasures found. ${safe ? 'You\'re at a dam: upgrades available.' : '⬆ Upgrades only at a dam.'}</div>` +
    `<h4>🛡️ Armor</h4>${list('armor')}<h4>⚔️ Weapons</h4>${list('weapon')}`;
  gearListEl.querySelectorAll('[data-eq]').forEach(b => { b.onclick = () => equipGear(+b.dataset.eq); });
  gearListEl.querySelectorAll('[data-up]').forEach(b => { b.onclick = () => { buyGear(+b.dataset.up); renderGearMenu(); }; });
}
document.getElementById('gearBtn').onclick = () => setGearMenu(true);
document.getElementById('gearX').onclick = () => setGearMenu(false);
// Vehicles: one card each, with crew/park, size and an upgrade track for whatever it does
const VUP = [
  { kind: 'trucker', ic: '🚚', up: 'Upgrade truck', what: n => `+${Math.round(truckBoost() * n * 100)}% carry`, ds: L => `+${Math.round(truckBoost(L - 1) * 100)}% carry · ${Math.round(TRUCK_HP * (1 + 0.02 * (L - 1)))} HP (per size)` },
  { kind: 'harvester', ic: '🚜', up: 'Upgrade harvester', what: n => `cuts ${harvTrees() * n} trees at once`, ds: L => `${Math.round(harvPow(L - 1) * 100)}% chop · ${harvTrees(L - 1)} trees · ${Math.round(HARV_HP * (1 + 0.02 * (L - 1)))} HP` },
  { kind: 'gunner', ic: '🪖', up: L => `Upgrade ${WW[wwTier(L)].nm} <span class="lv">${wwStep(L)}/10 → ${wwStep(L) + 1}</span>`, what: n => `${WW[n].w} · ${Math.round(WW[n].dps * wwMult(n))} dmg/s`,
    ds: L => { const T = wwTier(L), m = wwMult(T, L); return `${Math.round(WW[T].dps * m)} dmg/s · ${Math.round(WW[T].hp * m)} HP`; } },
  { kind: 'grinder', ic: '⛏️', up: 'Upgrade grinder', what: n => `${(grindHalfW(n) * 2 / CELL).toFixed(1)} cells wide · ${(CLIFF_HP / grindDps(n)).toFixed(1)}s a block`,
    ds: L => `${(grindHalfW(sizeOfLv(L, 'grinder'), L - 1) * 2 / CELL).toFixed(1)} cells wide · ${(CLIFF_HP / grindDps(sizeOfLv(L, 'grinder'), L - 1)).toFixed(1)}s a block · ${Math.round(GRIND_HP * (1 + 0.02 * (L - 1)))} HP` },
  { kind: 'mover', ic: '🏭', up: '', what: () => 'you\'re driving · eats trees and cliffs', ds: () => '' },
];
const vehCards = VUP.map(v => {
  const el = document.createElement('div');
  el.className = 'vCard';
  el.innerHTML = `<div class="vTop"><span class="vIc">${v.ic}</span><div class="vTx"><b class="vNm"></b><div class="vDs"></div></div><div class="vSt"></div></div>
    <div class="vStep"><button class="kB" data-s="-1" aria-label="One crew fewer">−</button><div class="vStepL"><b></b><small></small></div><button class="kB plus" data-s="1" aria-label="One crew more">+</button></div>
    <div class="vBtns"><button class="vSize"></button></div>
    <button class="up gear vUp"><span class="ic">🛠️</span><span><div class="nm"></div><div class="ds"></div></span><span><div class="cost"></div></span></button>`;
  el.querySelectorAll('[data-s]').forEach(b => { b.onclick = () => vehStep(v.kind, +b.dataset.s); });
  el.querySelector('.vSize').onclick = () => buyVehSize(v.kind);
  el.querySelector('.vUp').onclick = () => buyVehUp(v);
  secVeh.appendChild(el);
  return el;
});
const vehNote = document.createElement('div');
vehNote.className = 'famHint';
vehNote.textContent = 'Truck and harvester: one upgrade track, Lv1–50; every 10 levels it grows a size, and each size needs twice the crew (truck 4 → 64 kits, harvester 8 → 128). Grinder: Lv1–100, a size every 10 levels, 4 more kits a size (4 → 40). War wagon: 10 levels, each a new machine needing 6 more kits, and 10 upgrades to reach the next (each +2.5% damage and HP). − / + choose the size or machine that rides, from 1 up to what you have unlocked. Crews only come from free kits. A wreck kills the crew aboard and knocks the truck, harvester or grinder back 10 levels (the war wagon is lost, but keeps its levels for a rebuild; a wrecked Earth Mover is gone, all 100 kits with it).';
secVeh.appendChild(vehNote);
function buyVehUp(v) {
  const l = state.vlv[v.kind];
  if (l >= vehMaxLv(v.kind) || !state.vsize[v.kind] || !inSafeZone(player.x, player.y)) return;
  const c = vehUpCost(v.kind, l);
  if (state.wood < c) return;
  state.wood -= c; state.vlv[v.kind]++;
  if (isSized(v.kind)) state.vsize[v.kind] = sizeOfLv(state.vlv[v.kind], v.kind);
  for (const t of vehicles) if (t.kind === v.kind) t.hp = Math.min(vehHp(v.kind), t.hp + vehHp(v.kind) * 0.1);
  // every 10th war wagon upgrade unlocks the next machine: + crews it (6 more free kits) when you want it
  if (v.kind === 'gunner') {
    const L = state.vlv.gunner, T = wwTier(L);
    if (wwStep(L) === 0) floatText(player.x, player.y - 50, `🪖 LEVEL ${T}: ${WW[T].nm.toUpperCase()} UNLOCKED! + crews it (6 free kits)`, '#ffe08a', 18);
    else floatText(player.x, player.y - 50, `🪖 ${WW[T].nm} upgrade ${wwStep(L)}/10 · +${Math.round(wwStep(L) * 2.5)}%`, '#ffe08a', 16);
  }
  else if (state.vlv[v.kind] % VEH_PER_SIZE === 1) floatText(player.x, player.y - 50, `${v.ic} SIZE ${state.vsize[v.kind]} UNLOCKED! + crews it (${crewAdd(v.kind, state.vsize[v.kind] - 1)} more free kits)`, '#ffe08a', 18);
  else floatText(player.x, player.y - 50, `${v.ic} ${VEH[v.kind].nm} Lv${state.vlv[v.kind]}!`, '#ffe08a', 18);
  refreshUI(); save();
}
function refreshKits(fs, capN) {
  const free = state.fam.idle;
  $('kFree').textContent = free;
  famEl.querySelector('.kBudget').classList.toggle('has', free > 0);
  $('kTotal').textContent = `of ${fs} kits · fish for ${capN}`;
  // the bar: one segment per job, free kits last
  const segs = KJOBS.map(k => [k.col, state.fam[k.j], k.ic]).concat([['#d8c8a8', free, '🍼']]);
  $('kBar').innerHTML = fs ? segs.filter(x => x[1]).map(([c, n, ic]) => `<span style="flex:${n};background:${c}">${n / fs > 0.09 ? ic + n : ''}</span>`).join('') : '<span style="flex:1;background:#0003">no kits yet: lead a female ♀ to a dam</span>';
  for (const k of KJOBS) {
    const row = $('kr_' + k.j), n = state.fam[k.j];
    row.querySelector('.kN').textContent = n;
    row.classList.toggle('zero', !n);
    if (!k.veh) {
      row.querySelector('.kDs').textContent = k.ds;
      row.querySelector('[data-d="-1"]').disabled = !n;
      row.querySelector('[data-d="1"]').disabled = !free;
      continue;
    }
    const V = VEH[k.j], max = unlocked(k.j), t = vehOut(k.j), st = t ? t.step : 0, ww = k.j === 'gunner';
    const now_ = st ? (ww ? `Lv${st} ${WW[st].nm}` : `size ${st}`) : 'parked';
    row.querySelector('.kDs').textContent = !max ? `build it first (Vehicles below)` : k.j === 'mover' ? (st ? 'rolling · you\'re driving' : `parked · needs ${V.kits} free kits`) : `${now_}${t && t.down ? ' (repairing)' : t && state.buddyMode === 'sleep' ? ' (sleeping)' : ''} · ${ww ? `up to Lv${max}` : `up to size ${max}`}${st < max ? ` · next step ${crewAdd(k.j, st)} kits` : ''}`;
    row.querySelector('[data-d="-1"]').disabled = !st;
    row.querySelector('[data-d="1"]').disabled = !max || st >= max || free < crewAdd(k.j, st);
  }
  $('kAll').disabled = !(state.fam.worker || state.fam.warrior || vehicles.length);
}
function refreshVeh(safeNow) {
  const free = state.fam.idle;
  VUP.forEach((v, i) => {
    const el = vehCards[i], V = VEH[v.kind], sz = state.vsize[v.kind], max = unlocked(v.kind), t = vehOut(v.kind), st = t ? t.step : 0;
    const l = state.vlv[v.kind], maxed = l >= vehMaxLv(v.kind), c = vehCost(v.kind), szMax = sz >= vehSizeMax(v.kind), ww = v.kind === 'gunner', mv = v.kind === 'mover';
    el.classList.toggle('out', !!t); el.classList.toggle('none', !max);
    el.querySelector('.vNm').innerHTML = `${V.nm[0].toUpperCase() + V.nm.slice(1)} ${!max ? '<i>not built</i>' : ww ? `<i>Lv${max} ${WW[max].nm} · ${wwStep(l)}/10</i>` : mv ? '' : `<i>Lv${l} · size ${max}</i>`}`;
    el.querySelector('.vDs').textContent = !max ? (mv ? `A factory on wheels. You ride inside and steer; it rolls at its own speed, flattens every tree into a hopper 10× your pouch and grinds through cliffs (about 3s a block). Doesn't fight. ${fmt(VEH.mover.hp)} HP. Crew of 100.` : ww ? `Drives beside you and blasts every foe in range. 10 levels, each a new machine (Humvee → Starbreaker) needing 6 more kits; 10 upgrades per level to reach the next.` : v.kind === 'grinder' ? `Runs in front of the harvester (or you) and grinds up any cliff its drum is pressed against: face a cliff to chew through it. Rubble stays open for good. Never touches trees or foes. Lv1–100: a size every 10 levels, wider and faster; each size needs 4 more kits.` : v.kind === 'trucker' ? `Follows you and multiplies your pouch. Grows a size every 10 levels; each size needs twice the crew (${V.kits}, ${V.kits * 2}, ${V.kits * 4}…).` : `Drives ahead of you and mows down trees. Grows a size every 10 levels; each size needs twice the crew (${V.kits}, ${V.kits * 2}, ${V.kits * 4}…).`)
      : t ? `${t.kits.length} kits aboard · ${v.what(st)}` : `Parked · + sends it out (${crewAdd(v.kind, 0)} free kits)`;
    el.querySelector('.vSt').textContent = !max ? '' : t ? (t.down ? '🔧 repairing' : !mv && state.buddyMode === 'sleep' ? '💤 sleeping' : '✅ out') : '🅿️ parked';
    const stepEl = el.querySelector('.vStep');
    stepEl.style.display = max ? '' : 'none';
    stepEl.querySelector('b').textContent = !t ? '🅿️ Parked' : ww ? `Lv${st} ${WW[st].nm}` : mv ? '🏭 Rolling' : `Size ${st}`;
    const add = crewAdd(v.kind, st);
    stepEl.querySelector('small').textContent = mv ? `${t ? t.kits.length : 0} kits aboard · + takes ${V.kits} free kits (${free} free)` : `${t ? t.kits.length : 0} kits aboard · up to ${ww ? 'Lv' + max : 'size ' + max}${st < max ? ` · + takes ${add} (${free} free)` : ''}`;
    stepEl.querySelector('[data-s="-1"]').disabled = !st;
    stepEl.querySelector('[data-s="1"]').disabled = st >= max || free < add;
    const sb = el.querySelector('.vSize');
    sb.style.display = sz && (ww || mv || isSized(v.kind)) ? 'none' : ''; // truck/harvester grow through their levels
    sb.textContent = szMax ? 'Biggest size unlocked' : sz ? `⬆ Unlock size ${sz + 1} · 🪵${fmt(c)}` : `🔨 Build · 🪵${fmt(c)}`;
    sb.disabled = szMax || !safeNow || state.wood < c;
    const ub = el.querySelector('.vUp');
    const grows = (isSized(v.kind) || ww) && !maxed && l % VEH_PER_SIZE === 0; // the next level grows it a size (war wagon: a new machine)
    ub.classList.toggle('grow', grows);
    ub.querySelector('.nm').innerHTML = ww && grows ? `⬆ Level ${wwTier(l + 1)}: ${WW[wwTier(l + 1)].nm.toUpperCase()}!` : ww ? v.up(l) : grows ? `⬆ Lv${l + 1}: SIZE ${sizeOfLv(l + 1, v.kind)}!` : `${v.up} <span class="lv">Lv${l}${maxed ? '' : ' → ' + (l + 1)}</span>`;
    ub.querySelector('.ds').textContent = maxed ? `${v.ds(l)} · MAXED` : ww && grows ? `${WW[wwTier(l + 1)].w} · ${WW[wwTier(l + 1)].dps} dmg/s · ${WW[wwTier(l + 1)].hp} HP · crew ${6 * wwTier(l + 1)}` : grows ? `Bigger: ${v.what(sizeOfLv(l + 1, v.kind))} · crew ${crewOf(v.kind, sizeOfLv(l + 1, v.kind))} kits` : `${v.ds(l)} → ${v.ds(l + 1)}`;
    ub.querySelector('.cost').textContent = maxed ? '—' : '🪵' + fmt(vehUpCost(v.kind, l));
    ub.style.display = sz && !mv ? '' : 'none';
    ub.disabled = maxed || state.wood < vehUpCost(v.kind, l) || !safeNow;
  });
}
function buyGear(i) {
  const g = GEAR[i], l = state.gear[i];
  if (!l || l >= GEAR_MAX) return;
  if (!inSafeZone(player.x, player.y)) {
    if (now - lockNag > 1.5) { lockNag = now; floatText(player.x, player.y - 44, '🔒 Upgrades only in a safe zone', '#ffd678', 15); }
    return;
  }
  const c = gearCost(g, l);
  if (state.wood < c) return;
  state.wood -= c; state.gear[i]++;
  floatText(player.x, player.y - 50, `${g.ic} ${g.nm} Lv${state.gear[i]}!`, '#ffe08a', 18);
  refreshUI(); save();
}
function refreshGear() {
  const nm = slot => state.equip[slot] >= 0 ? `${GEAR[state.equip[slot]].ic} Lv${state.gear[state.equip[slot]]}` : '—';
  $('gearLinkDs').textContent = `Armor ${nm('armor')} · Weapon ${nm('weapon')} · ${state.gear.filter(l => l).length}/${GEAR.length} found`;
}
let lockNag = -9;
delCookie('db_panel'); // old open/closed preference, no longer used
const btns = UPS.map((u, i) => {
  const b = document.createElement('button');
  b.className = 'up';
  b.innerHTML = `<span class="ic">${u.ic}</span><span><div class="nm">${u.nm} <span class="lv"></span></div><div class="ds"></div></span><span><div class="cost"></div><div class="key">[${i + 1}]</div></span>`;
  b.onclick = () => buy(u);
  (u.id === 'dam' ? secDam : ['kteeth', 'kcarry', 'spear'].includes(u.id) ? secKits : secYou).appendChild(b);
  return b;
});
// The Family & Upgrades panel only opens inside a dam's safe ring (UPGRADES button under the dam, or U),
// and closes itself as soon as you walk out.
function setPanel(hidden) {
  if (!hidden && !inSafeZone(player.x, player.y)) hidden = true;
  document.getElementById('panel').classList.toggle('hidden', hidden);
  document.body.classList.toggle('panelOpen', !hidden);
  if (!hidden && buildEl.classList.contains('open')) setBuild(false); // full-screen panel: one thing at a time
}
function openUpgrades() {
  if (!inSafeZone(player.x, player.y)) {
    if (now - lockNag > 1.5) { lockNag = now; floatText(player.x, player.y - 44, '🔒 Walk into a dam ring to upgrade', '#ffd678', 15); }
    return;
  }
  setPanel(false); refreshUI();
}
document.getElementById('toggle').onclick = () => setPanel(true);
document.getElementById('pClose').onclick = () => setPanel(true); // always on screen, in thumb reach
setPanel(true);
function buy(u) {
  const l = lvOf(u);
  if (l >= u.max) return;
  if (!inSafeZone(player.x, player.y)) {
    if (now - lockNag > 1.5) { lockNag = now; floatText(player.x, player.y - 44, '🔒 Upgrades only in a safe zone', '#ffd678', 15); }
    return;
  }
  const c = cost(u, l);
  if (state.wood < c) return;
  state.wood -= c;
  if (u.id === 'dam') {
    const d = curDam();
    if (d.main) state.lv.dam++; else { d.ref.lv++; buildDirty = true; }
    floatText(d.x, d.y - 20, 'DAM GROWS!', '#7fd3ff', 26);
    floatText(d.x, d.y + 6, `🐟 more fish: room for ${popCap()} kits`, '#bfefff', 15);
    shake = Math.max(shake, 6);
  } else state.lv[u.id]++;
  refreshUI();
}
const $ = id => document.getElementById(id);
const $wood = $('wood'), $trees = $('treeN'), $ring = $('ring'), $ringArc = $('ringArc'), $ringIc = $('ringIc');
const $hpFill = $('hpFill'), $carryFill = $('carryFill'), $carry = $('carry');
const RING_C = 2 * Math.PI * 19;
function refreshUI() {
  const safeNow = inSafeZone(player.x, player.y);
  if (!safeNow && !document.getElementById('panel').classList.contains('hidden')) setPanel(true);
  UPS.forEach((u, i) => {
    const b = btns[i], l = lvOf(u), maxed = l >= u.max, c = cost(u, l);
    b.querySelector('.lv').textContent = l ? `Lv${l}` : '';
    b.querySelector('.ds').textContent = maxed ? 'MAXED' : u.ds(l);
    b.querySelector('.cost').textContent = maxed ? '—' : '🪵' + fmt(c);
    b.disabled = maxed || state.wood < c || !safeNow;
  });
  refreshGear();
  refreshVeh(safeNow);
  refreshBuild();
  $wood.textContent = '🪵 ' + fmt(Math.floor(state.wood));
  const capN = popCap(), fs = famSize();
  $('famHud').textContent = `🦫 ${fs}/${capN}`;
  $('sb_fam').textContent = `${fs} / ${capN} 🐟`;
  refreshKits(fs, capN);
  // section badges: how many things you could buy right now
  const canBuy = list => list.filter(b => !b.disabled).length;
  const badge = (id, n, extra = '') => { $('sb_' + id).textContent = (n ? `${n} ⬆` : '') + extra; };
  const ub = id => btns[UPS.findIndex(u => u.id === id)];
  badge('you', canBuy(['teeth', 'carry', 'jaw', 'speed', 'timber'].map(ub)));
  badge('kits', canBuy(['kteeth', 'kcarry', 'spear'].map(ub)));
  badge('dam', canBuy([ub('dam')]), ` Lv${curDam().lv}`);
  badge('veh', vehCards.reduce((n, el) => n + [...el.querySelectorAll('.vSize, .vUp')].filter(b => !b.disabled && b.style.display !== 'none').length, 0));
  $('pWood').textContent = '🪵 ' + fmt(Math.floor(state.wood));
  const fol = byState('follow').length, nests = byState('nest');
  const parts = [];
  if (nests.length) {
    const growing = nests.filter(nestHasRoom);
    if (!growing.length) parts.push('🐟 Not enough fish for kits: grow the dam');
    else {
      const left = Math.ceil(GESTATION - Math.max(...growing.map(f => f.t)));
      parts.push(`🪺 ${nests.length} nesting · kits in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` + (growing.length < nests.length ? ' · 🐟 need fish for the rest' : ''));
    }
  }
  if (fol) parts.push(`💕 Leading ${fol}/${FOLLOW_MAX}: bring them to a dam`);
  if (fol < FOLLOW_MAX) parts.push('♀ Find females: follow the faint pink arrows');
  let note = parts.join(' · ');
  if (state.fam.idle) note = `🍼 ${state.fam.idle} kit${state.fam.idle > 1 ? 's' : ''} need a job! · ` + note;
  $('famNote').textContent = note;
  $trees.textContent = '🌲 ' + state.felledCount.toLocaleString();
  refreshTally();
  // day/night ring drains through the current phase
  const night = isNight();
  const phaseLeft = night ? CYCLE - state.cycle : DAY_LEN - state.cycle;
  const frac = phaseLeft / (night ? NIGHT_LEN : DAY_LEN);
  $ringArc.style.strokeDasharray = `${RING_C * frac} ${RING_C}`;
  $ringArc.style.stroke = night ? '#5b5bd6' : '#ffd23f';
  $ringIc.textContent = night ? '🌙' : '☀️';
  $ring.classList.toggle('dusk', !night && phaseLeft <= 10);
  $ring.setAttribute('aria-label', night ? `Night, ${Math.ceil(phaseLeft)}s to dawn` : `Day, ${Math.ceil(phaseLeft)}s to night`);
  const hpF = Math.max(0, player.hp) / MAX_HP;
  $hpFill.style.width = (hpF * 100) + '%';
  $hpFill.style.background = hpF > 0.5 ? '#ff6b8a' : hpF > 0.25 ? '#ff8a3d' : '#ff3d3d';
  const f = Math.min(1, state.carry / cap());
  $carryFill.style.width = (f * 100) + '%';
  $carryFill.style.background = f >= 1 ? '#ff6b3d' : f > 0.75 ? '#ffd23f' : '#9be35a';
  $carry.classList.toggle('full', f >= 1);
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
// help: hidden until you tap the little ? in the bottom-right corner
const helpEl = document.getElementById('help');
const setHelp = open => helpEl.classList.toggle('hidden', !open);
document.getElementById('helpBtn').onclick = e => { e.stopPropagation(); setHelp(helpEl.classList.contains('hidden')); };
document.getElementById('helpX').onclick = e => { e.stopPropagation(); setHelp(false); };

// ---------- building: canals and new dams ----------
// Canal digging is a toggle: while it's on, every dry cell you step onto that touches water becomes
// canal (so canals always branch off the river), until you run out of wood or switch it off.
let digging = false;
function canalSpot() {
  const cx = Math.floor(player.x / CELL), cy = Math.floor(player.y / CELL);
  const spot = { cx, cy, ok: false, why: '' };
  if (isWater(cx, cy)) spot.why = 'Walk onto the bank';
  else if (isCliff(cx, cy)) spot.why = "Can't dig rock";
  else if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => isWater(cx + dx, cy + dy))) {
    // walking diagonally: if water touches only at a corner, dig one connecting cell too
    for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      if (!isWater(cx + dx, cy + dy)) continue;
      const via = [[cx + dx, cy], [cx, cy + dy]].find(([x, y]) => !isCliff(x, y) && !isWater(x, y));
      if (via) { spot.via = via; break; }
    }
    if (!spot.via) spot.why = 'Stand next to water';
  }
  if (spot.why) return spot;
  if (state.wood < CANAL_COST * (spot.via ? 2 : 1)) spot.why = `Need ${CANAL_COST * (spot.via ? 2 : 1)} 🪵 in stash`;
  else { spot.ok = true; spot.why = 'Digs where you stand'; }
  return spot;
}
function setDigging(on) {
  if (on && state.wood < CANAL_COST) { floatText(player.x, player.y - 44, `Need ${CANAL_COST} 🪵 in stash`, '#ff8a6b', 14); on = false; }
  if (on && !buildEl.classList.contains('open')) setBuild(true);
  if (on === digging) { refreshBuild(); return; }
  digging = on;
  floatText(player.x, player.y - 44, on ? '🌊 Digging ON: walk to dig' : 'Digging off', on ? '#7fd3ff' : '#e8d4b0', 15);
  refreshBuild();
}
function updateDigging() {
  if (!digging) return;
  const sp = canalSpot();
  if (sp.ok) digCanal(sp);
  if (state.wood < CANAL_COST) { digging = false; floatText(player.x, player.y - 60, 'Out of wood: digging off', '#ff8a6b', 16); refreshBuild(); }
}
// Drop a new dam (a full dam, starting at Lv1) on the nearest canal cell you dug.
function outpostSpot() {
  const pcx = Math.floor(player.x / CELL), pcy = Math.floor(player.y / CELL);
  let best = null, bd = CELL * 1.4;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const cx = pcx + dx, cy = pcy + dy;
    if (!canals.has(cx + ',' + cy)) continue;
    const x = (cx + 0.5) * CELL, y = (cy + 0.5) * CELL, d = Math.hypot(x - player.x, y - player.y);
    if (d < bd) { bd = d; best = { cx, cy, x, y }; }
  }
  const spot = best || { cx: pcx, cy: pcy, x: (pcx + 0.5) * CELL, y: (pcy + 0.5) * CELL };
  spot.ok = false;
  if (!best) spot.why = 'Stand by a canal you dug';
  else if (allDams().some(d => Math.hypot(d.x - spot.x, d.y - spot.y) < DAM_MIN_GAP)) spot.why = 'Too close to another dam';
  else if (state.wood < outpostCost()) spot.why = `Need ${fmt(outpostCost())} 🪵 in stash`;
  else { spot.ok = true; spot.why = 'A new Lv1 dam: drop-off, safe, +6 fish'; }
  return spot;
}
// Canals are 2 cells wide: each dug cell brings the one beside it (across the way you're walking,
// on the side of the cell you're standing in) for free.
function canalSide(cx, cy) {
  const vert = Math.abs(Math.sin(player.a)) > Math.abs(Math.cos(player.a));
  const f = vert ? player.x / CELL - cx : player.y / CELL - cy, d = f >= 0.5 ? 1 : -1;
  const sx = vert ? cx + d : cx, sy = vert ? cy : cy + d;
  return isCliff(sx, sy) || isWater(sx, sy) ? null : [sx, sy];
}
function widenCanal(cx, cy, side) {
  if (side) { canals.add(side[0] + ',' + side[1]); for (let i = 0; i < 4; i++) chip((side[0] + 0.5) * CELL + (Math.random() - .5) * 40, (side[1] + 0.5) * CELL - Math.random() * 10, i % 2 ? '#7fc3ef' : '#8b6a3a'); }
}
function digCanal(sp) {
  if (sp.via) digCanal({ cx: sp.via[0], cy: sp.via[1] });
  state.wood -= CANAL_COST;
  const side = canalSide(sp.cx, sp.cy);
  canals.add(sp.cx + ',' + sp.cy); buildDirty = true; // saved by the regular 4s autosave
  widenCanal(sp.cx, sp.cy, side);
  const x = (sp.cx + 0.5) * CELL, y = (sp.cy + 0.5) * CELL;
  for (let i = 0; i < 12; i++) chip(x + (Math.random() - .5) * 40, y - Math.random() * 10, i % 2 ? '#7fc3ef' : '#8b6a3a');
  floatText(x, y - 30, '-' + CANAL_COST + ' 🪵', '#7fd3ff', 13);
}
function placeOutpost() {
  const sp = outpostSpot();
  if (!sp.ok) { floatText(player.x, player.y - 44, sp.why, '#ff8a6b', 14); return; }
  state.wood -= outpostCost();
  outposts.push({ cx: sp.cx, cy: sp.cy, x: sp.x, y: sp.y, lv: 1, pd: pondDir(sp.cx, sp.cy) }); buildDirty = true;
  for (let i = 0; i < 30; i++) chip(sp.x + (Math.random() - .5) * 70, sp.y - Math.random() * 20, i % 2 ? '#8b5a2b' : '#e1b77e');
  floatText(sp.x, sp.y - 50, `🦫 DAM ${outposts.length + 1} BUILT! +6 kits of fish`, '#7fffa0', 22);
  shake = Math.max(shake, 6);
  refreshUI(); save();
}
// ---------- nursery ----------
const nurseriesAt = d => nurseries.filter(n => Math.hypot(n.x - d.x, n.y - d.y) < d.r);
// a lodge goes where you're standing, inside a dam's circle, off the dam itself and its buttons
function nurserySpot() {
  const x = player.x, y = player.y, d = damAt(x, y), spot = { x, y, ok: false, d };
  if (!d) { spot.why = "Stand inside a dam's circle"; return spot; }
  const cap = NURSERY_PER_LV * d.lv, have = nurseriesAt(d).length;
  // the dam's logs, in the dam's own frame (u along the logs, v toward the pond side)
  const rx = x - d.x, ry = y - d.y, v = rx * d.pd[0] + ry * d.pd[1], u = rx * d.pd[1] - ry * d.pd[0];
  const rows = Math.min(14, 1 + Math.floor(Math.sqrt(d.lv) * 2));
  const onDam = Math.abs(u) < damWidth(d.lv) / 2 + 26 && v > -40 && v < rows * 7 + 34;
  if (have >= cap) spot.why = cap ? `This Lv${d.lv} dam holds ${cap}: grow it for more` : 'Grow this dam to Lv1 first';
  else if (Math.hypot(rx, ry) > d.r - 40) spot.why = 'Move further into the pond';
  else if (onDam) spot.why = 'Move off the dam itself';
  else if (buddyIcons().some(ic => Math.hypot(ic.x - x, ic.y - y) < ICON_R + 30)) spot.why = 'Too close to the dam buttons';
  else if (nurseries.some(n => Math.hypot(n.x - x, n.y - y) < NURSERY_GAP)) spot.why = 'Too close to another nursery';
  else if (state.wood < nurseryCost()) spot.why = `Need ${fmt(nurseryCost())} 🪵 in stash (${have}/${cap} here)`;
  else { spot.ok = true; spot.why = `A kit every 4 days, here (${have}/${cap} at this dam)`; }
  return spot;
}
function placeNursery() {
  const sp = nurserySpot();
  if (!sp.ok) { floatText(player.x, player.y - 44, sp.why, '#ff8a6b', 14); return; }
  state.wood -= nurseryCost();
  nurseries.push({ x: sp.x, y: sp.y, t: 0 }); buildDirty = true;
  for (let i = 0; i < 24; i++) chip(sp.x + (Math.random() - .5) * 50, sp.y - Math.random() * 20, i % 2 ? '#7a4b25' : '#a07850');
  floatText(sp.x, sp.y - 54, '🛖 NURSERY BUILT! A kit every 4 days', '#ffe08a', 20);
  shake = Math.max(shake, 5);
  refreshUI(); save();
}
function updateNurseries(dt) {
  let room = famRoom();
  for (const n of nurseries) {
    n.full = room <= 0;
    if (n.full) { n.t = Math.min(n.t, NURSERY_T); continue; }
    n.t += dt;
    if (n.t < NURSERY_T) continue;
    n.t = 0; room--;
    newKit('idle', n.x, n.y + 24); state.fam.idle++;
    floatText(n.x, n.y - 56, '🍼 A KIT FROM THE NURSERY!', '#ffe08a', 20);
    for (let i = 0; i < 14; i++) chip(n.x + (Math.random() - .5) * 30, n.y - 14, i % 2 ? '#ff9ecf' : '#ffe08a');
    refreshUI(); save();
  }
}
const fmtT = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function drawNursery(n, ghost) {
  const { x, y } = n;
  ctx.save();
  if (ghost) ctx.globalAlpha = 0.5;
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.ellipse(x, y + 6, 34, 11, 0, 0, 7); ctx.fill();
  // a mound of sticks and mud
  ctx.fillStyle = '#6b4423'; ctx.beginPath(); ctx.ellipse(x, y, 31, 24, 0, Math.PI, 0); ctx.lineTo(x + 31, y + 4); ctx.lineTo(x - 31, y + 4); ctx.fill();
  ctx.fillStyle = '#8b5a2b'; ctx.beginPath(); ctx.ellipse(x, y - 2, 25, 19, 0, Math.PI, 0); ctx.fill();
  ctx.strokeStyle = '#4a2c14'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const a = Math.PI + (i + 0.5) / 9 * Math.PI, a2 = a + (i % 2 ? 0.5 : -0.5);
    ctx.beginPath(); ctx.moveTo(x + Math.cos(a) * 12, y + Math.sin(a) * 9); ctx.lineTo(x + Math.cos(a2) * 30, y - 2 + Math.sin(a2) * 23); ctx.stroke();
  }
  ctx.fillStyle = '#2a180b'; ctx.beginPath(); ctx.ellipse(x, y + 2, 8, 7, 0, Math.PI, 0); ctx.fill();
  ctx.restore();
  if (ghost) return;
  if (Math.hypot(player.x - x, player.y - y) > 520) return;
  // progress ring and time to the next kit
  const f = Math.min(1, n.t / NURSERY_T);
  ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.beginPath(); ctx.arc(x, y - 44, 11, 0, 7); ctx.stroke();
  ctx.strokeStyle = n.full ? '#7fd3ff' : '#ffd23f'; ctx.beginPath(); ctx.arc(x, y - 44, 11, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); ctx.stroke();
  ctx.font = '12px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('🍼', x, y - 43); ctx.textBaseline = 'alphabetic';
  const lbl = n.full ? '🐟 no fish: grow a dam' : fmtT(NURSERY_T - n.t);
  ctx.font = '900 11px Trebuchet MS, sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = '#3b2412';
  ctx.strokeText(lbl, x, y - 62); ctx.fillStyle = n.full ? '#7fd3ff' : '#fff3dc'; ctx.fillText(lbl, x, y - 62);
}
const BLAST_R = 100; // default explosion flash radius
const booms = []; // explosion flashes
const $digTag = document.getElementById('digTag'), $bCanal = document.getElementById('bCanal'), $bDam = document.getElementById('bDam'), $bNursery = document.getElementById('bNursery');
function setBuild(open) {
  buildEl.classList.toggle('open', open);
  // digging keeps running with the menu collapsed so you can see where you walk; the Build button shows it's on
  setCookie('db_build_open', open ? '1' : '0');
  // small screens: the build menu and the upgrades panel share the bottom, so only one is open at a time
  if (open && !document.getElementById('panel').classList.contains('hidden')) setPanel(true);
  refreshBuild();
}
function toggleBuild() { setBuild(!buildEl.classList.contains('open')); }
document.getElementById('buildBtn').onclick = toggleBuild;
$bCanal.onclick = () => setDigging(!digging);
$bDam.onclick = placeOutpost;
$bNursery.onclick = placeNursery;
setBuild(getCookie('db_build_open') === '1');
function refreshBuild() {
  buildEl.classList.toggle('digging', digging);
  $digTag.textContent = digging ? '🌊 Digging' : '';
  if (!buildEl.classList.contains('open')) return;
  const c = canalSpot(), d = outpostSpot();
  $bCanal.classList.toggle('on', digging);
  $bCanal.classList.toggle('no', !digging && state.wood < CANAL_COST);
  $bCanal.querySelector('.nm').textContent = digging ? 'Dig canal: ON' : 'Dig canal: OFF';
  $bCanal.querySelector('.ds').textContent = digging ? (c.ok ? 'Digging…' : c.why) : state.wood < CANAL_COST ? `Need ${CANAL_COST} 🪵 in stash` : 'Tap, then walk from the water';
  $bDam.classList.toggle('no', !d.ok); $bDam.querySelector('.ds').textContent = d.why;
  $bDam.querySelector('.cost').textContent = '🪵' + fmt(outpostCost());
  const n = nurserySpot();
  $bNursery.classList.toggle('no', !n.ok); $bNursery.querySelector('.ds').textContent = n.why;
  $bNursery.querySelector('.cost').textContent = '🪵' + fmt(nurseryCost());
}
// placement preview while the build menu is open
function drawBuildGhost() {
  const open = buildEl.classList.contains('open');
  if (!open && !digging) return;
  const c = canalSpot();
  if (digging && (c.ok || c.why.startsWith('Need'))) {
    ctx.strokeStyle = c.ok ? 'rgba(127,211,255,0.9)' : 'rgba(255,138,107,0.9)'; ctx.fillStyle = c.ok ? 'rgba(127,211,255,0.22)' : 'rgba(255,138,107,0.15)';
    ctx.lineWidth = 3; ctx.setLineDash([6, 6]);
    ctx.beginPath(); ctx.roundRect(c.cx * CELL + 3, c.cy * CELL + 3, CELL - 6, CELL - 6, 10); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
  }
  if (!open) return; // menu collapsed: only the canal cell you're digging is shown
  const ns = nurserySpot();
  if (ns.d) { // where a lodge would go
    ctx.strokeStyle = ns.ok ? 'rgba(127,255,160,0.8)' : 'rgba(255,138,107,0.7)'; ctx.lineWidth = 2; ctx.setLineDash([4, 6]);
    ctx.beginPath(); ctx.arc(ns.x, ns.y, NURSERY_GAP / 2, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    if (ns.ok) drawNursery(ns, true);
  }
  const d = outpostSpot();
  if (canals.has(d.cx + ',' + d.cy)) {
    ctx.strokeStyle = d.ok ? 'rgba(127,255,160,0.7)' : 'rgba(255,138,107,0.6)'; ctx.lineWidth = 2; ctx.setLineDash([3, 8]);
    ctx.beginPath(); ctx.arc(d.x, d.y, damZone(1), 0, 7); ctx.stroke(); ctx.setLineDash([]);
  }
}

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

function damage(t, amt, fromX, by) {
  const T = TYPES[t.t];
  const cur = hp.has(t.key) ? hp.get(t.key) : T.hp;
  const left = cur - amt;
  hitT.set(t.key, now);
  if (hasNest(t)) popNest(t);
  for (let i = 0; i < 2; i++) chip(t.x + (Math.random() - .5) * 10, t.y - 6, '#d9a066');
  if (left <= 0) fell(t, t.x >= fromX ? 1 : -1, false, by);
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
  if (now < invulnUntil || inSafeZone(player.x, player.y)) return;
  const mv = riding(); if (mv) { hurtTruck(mv, amt); return; } // you're inside: the machine takes it
  player.hp -= amt; hurtT = now;
  floatText(player.x + (Math.random() - .5) * 20, player.y - 34, '-' + amt, '#ff5a4a', 18);
  shake = Math.max(shake, 5);
  if (player.hp <= 0) faint();
}

function faint() {
  floatText(player.x, player.y - 60, 'FAINTED!', '#ff5a4a', 30);
  wasps.length = 0;
  const home = nearestDam(player.x, player.y);
  if (home.main) { player.x = (START_CX + 0.5) * CELL; player.y = 0.5 * CELL; }
  else { player.x = home.x + 40; player.y = home.y + 50; }
  player.hp = MAX_HP;
  invulnUntil = now + 2.5;
  for (const b of buddies) { b.x = player.x + (Math.random() - .5) * 80; b.y = player.y + (Math.random() - .5) * 80; b.target = null; }
  for (const w of wolves) w.target = null;
  floatText(player.x, player.y - 50, home.main ? 'woke up at the dam' : 'woke up at your outpost', '#fff3a0', 16);
}

function updateCycle(dt) {
  const wasNight = isNight();
  state.cycle = (state.cycle + dt) % CYCLE;
  if (!warned && state.cycle >= DAY_LEN - 6 && state.cycle < DAY_LEN) {
    warned = true;
    floatText(player.x, player.y - 80, '🌙 Night is falling... get to the dam!', '#c9d6ff', 18);
    if (!state.storm && (state.day + 1) % STORM_EVERY === 0) floatText(player.x, player.y - 106, '🌩️ A storm rolls in at dawn, in whichever biome you\'re in', '#ffe08a', 17);
  }
  if (isNight() && !nightSpawned) { spawnPack(); spawnHorde(); }
  if (state.cycle >= DAY_LEN + NIGHT_LEN / 2 && !hordeTwo) { hordeTwo = true; spawnHorde(); } // a second horde at midnight
  if (wasNight && !isNight()) {
    nightSpawned = false; warned = false; hordeTwo = false;
    state.day++;
    if (!state.storm && state.day % STORM_EVERY === 0) startStorm();
    if (zombies.some(z => z.night)) floatText(player.x, player.y - 110, '☀️ The zombies crumble in the sun', '#d4f5a8', 18);
    floatText(player.x, player.y - 80, '☀️ Morning! The wolves slink away.', '#fff3a0', 20);
    for (const w of wolves) w.leaving = true;
  }
}

function spawnPack() {
  nightSpawned = true;
  const a = Math.random() * Math.PI * 2, dist = 620;
  const cx = player.x + Math.cos(a) * dist, cy = player.y + Math.sin(a) * dist;
  const n = PACK + Math.floor(famSize() / 6); // bigger families draw bigger packs
  for (let i = 0; i < n; i++) {
    wolves.push({ x: cx + (Math.random() - .5) * 90, y: cy + (Math.random() - .5) * 90, vx: 0, vy: 0, a: 0, walk: 0, hp: WOLF_HP, hurt: 0,
      target: null, biteCd: 0, lungeT: 0, lungeCd: Math.random() * 1.5, orbit: Math.random() * 7, leaving: false, bite: 0 });
  }
  floatText(player.x, player.y - 80, '🐺 AWOOOOO!', '#c9d6ff', 26);
  shake = Math.max(shake, 6);
}

function beaverTargets() {
  const out = [];
  if (now >= invulnUntil && !inSafeZone(player.x, player.y) && !riding()) out.push(player); // in the Earth Mover, foes go for the machine
  for (const b of buddies) if (!isVehJob(b.job) && !inSafeZone(b.x, b.y)) out.push(b); // wounded kits limping home can still be finished off
  for (const t of vehicles) if (!inSafeZone(t.x, t.y)) out.push(t);
  return out;
}

function biteBeaver(w, t) {
  w.biteCd = WOLF_BITE_CD; w.bite = 1; w.lungeT = 0;
  hurtBeaver(t, WOLF_DMG, w);
}
// src: whoever did it, so Thorn Mail can hit back
function hurtBeaver(t, amt, src) {
  if (t === player) { hurtPlayer(amt); return; }
  if (t.truck) { hurtTruck(t, amt); return; }
  if (t.job === 'warrior') {
    amt = Math.max(1, Math.round(amt * (1 - 0.05 * gearLv('armor'))));
    if (src && gearLv('thorns')) hitFoe(src, 3 + 3 * gearLv('thorns'), t);
  }
  t.hp -= amt;
  floatText(t.x, t.y - 26, '-' + amt, '#ff5a4a', 14);
  if (t.hp <= 0) killKit(t);
  else if (!t.down && t.hp <= maxHpOf(t) * WOUNDED) { t.down = true; t.target = null; floatText(t.x, t.y - 44, (t.job === 'warrior' ? 'warrior' : 'worker') + ' wounded! limping home', '#ff8a6b', 13); }
}
function hurtTruck(t, amt) {
  t.hp -= amt;
  floatText(t.x, t.y - 34, '-' + amt, '#ff5a4a', 14);
  const V = VEH[t.kind];
  if (t.hp <= 0) {
    vehicles.splice(vehicles.indexOf(t), 1);
    if (t.kind === 'mover') { player.x = t.x; player.y = t.y; moveCollide(player, player.x, player.y, 16); invulnUntil = now + 2.5; shake = Math.max(shake, 18); booms.push({ x: t.x, y: t.y, t0: now, r: 160 }); } // thrown clear
    if (isSized(t.kind)) { state.vlv[t.kind] = Math.max(0, state.vlv[t.kind] - VEH_PER_SIZE); state.vsize[t.kind] = sizeOfLv(state.vlv[t.kind], t.kind); } // back 10 levels (size 1: gone)
    else state.vsize[t.kind] = Math.max(0, state.vsize[t.kind] - 1);
    floatText(t.x, t.y - 64, `💥 ${V.nm.toUpperCase()} WRECKED! ${t.kits.length} kits lost${state.vsize[t.kind] ? ` · down to size ${state.vsize[t.kind]}` : ''}`, '#ff5a4a', 20);
    for (let i = 0; i < 20; i++) chip(t.x + (Math.random() - .5) * 60, t.y - 8, i % 3 ? '#555' : '#d94c3a');
    for (const b of t.kits) { b.x = t.x + (Math.random() - .5) * 50; b.y = t.y + (Math.random() - .5) * 30; killKit(b, true); }
  } else if (!t.down && t.hp <= vehHp(t.kind) * WOUNDED && t.kind !== 'mover') { // the Earth Mover keeps going: drive it to a dam to patch it up
    t.down = true; t.goal = null;
    floatText(t.x, t.y - 54, `${V.ic} ${V.nm} smoking! driving home for repairs`, '#ff8a6b', 14);
    refreshUI();
  }
}
// Kits die for good: the family shrinks and only a new female can replace them.
const graves = [];
// running tallies in the HUD (saved as kk / kl)
function tally() { state.kills++; refreshTally(); }
function refreshTally() { const el = document.getElementById('tally'); if (el) el.textContent = `☠️ ${state.kills.toLocaleString()} killed · 🪦 ${state.lost.toLocaleString()} lost`; }
function killKit(b, quiet) {
  const i = buddies.indexOf(b); if (i < 0) return;
  buddies.splice(i, 1); state.lost++; refreshTally();
  state.fam[b.job] = Math.max(0, state.fam[b.job] - 1);
  graves.push({ x: b.x, y: b.y, t0: now });
  if (!quiet) floatText(b.x, b.y - 44, '💀 ' + (b.job === 'warrior' ? 'warrior' : b.job === 'worker' ? 'worker' : 'kit') + ' lost!', '#ff5a4a', 18);
  for (let k = 0; k < 10; k++) chip(b.x + (Math.random() - .5) * 24, b.y - 8, k % 2 ? '#7d6a5a' : '#ff5a4a');
  shake = Math.max(shake, 5);
  refreshUI(); save();
}

// ---------- eagles ----------
// Territories sit on a coarse grid (one possible eagle per 20×20 cells), none near the home dam,
// getting more common the farther out you go.
function eagleTerritory(kx, ky) {
  const cx = kx * EAGLE_CHUNK + 3 + Math.floor(hash(kx, ky, 71) * (EAGLE_CHUNK - 6));
  const cy = ky * EAGLE_CHUNK + 3 + Math.floor(hash(kx, ky, 72) * (EAGLE_CHUNK - 6));
  const d = Math.hypot(cx, cy);
  if (d < 22) return null;
  const chance = Math.min(0.6, 0.2 + (d - 22) / 150 * 0.4);
  if (hash(kx, ky, 70) > chance) return null;
  return { key: kx + ',' + ky, x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL };
}
let eagleScanT = 0;
function updateEagles(dt) {
  // keep the eagles of nearby territories alive; forget far ones
  eagleScanT -= dt;
  if (eagleScanT <= 0) {
    eagleScanT = 1;
    const pkx = Math.floor(player.x / CELL / EAGLE_CHUNK), pky = Math.floor(player.y / CELL / EAGLE_CHUNK);
    for (let ky = pky - 1; ky <= pky + 1; ky++) for (let kx = pkx - 1; kx <= pkx + 1; kx++) {
      const t = eagleTerritory(kx, ky);
      if (!t || eagles.some(e => e.key === t.key)) continue;
      if (deadEagles.has(t.key) && now - deadEagles.get(t.key) < EAGLE_RESPAWN) continue;
      if (allDams().some(d => Math.hypot(d.x - t.x, d.y - t.y) < d.r + 260)) continue; // dams scare them off
      const a = Math.random() * 7;
      eagles.push({ key: t.key, hx: t.x, hy: t.y, x: t.x + Math.cos(a) * 150, y: t.y + Math.sin(a) * 150, ang: a, a: 0, alt: 1,
        st: 'circle', target: null, cd: 0, hp: EAGLE_HP, hurt: 0, t: 0, vx: 0, vy: 0, flap: Math.random() * 7 });
    }
    for (let i = eagles.length - 1; i >= 0; i--) if (Math.hypot(eagles[i].hx - player.x, eagles[i].hy - player.y) > 2600) eagles.splice(i, 1);
  }
  const targets = beaverTargets();
  for (const e of eagles) {
    e.hurt = Math.max(0, e.hurt - dt); e.flap += dt; e.t += dt;
    let gx, gy, sp = 170;
    if (e.target && (!targets.includes(e.target) || Math.hypot(e.target.x - e.hx, e.target.y - e.hy) > EAGLE_LEASH)) { e.target = null; e.st = 'circle'; }
    if (e.st === 'circle') {
      e.ang += dt * 0.55;
      gx = e.hx + Math.cos(e.ang) * 150; gy = e.hy + Math.sin(e.ang) * 150;
      e.alt = Math.min(1, e.alt + dt);
      let best = EAGLE_AGGRO;
      for (const t of targets) { const d = Math.hypot(t.x - e.x, t.y - e.y); if (d < best) { best = d; e.target = t; } }
      if (e.target) { e.st = 'hunt'; e.cd = 0.7; floatText(e.x, e.y - 90, 'SKREEE!', '#ffe08a', 18); }
    } else if (e.st === 'hunt') {
      // hover around the prey, then dive
      const T = e.target, ha = Math.atan2(e.y - T.y, e.x - T.x) + dt * 1.2;
      gx = T.x + Math.cos(ha) * 130; gy = T.y + Math.sin(ha) * 130; sp = 230;
      e.alt = Math.min(1, e.alt + dt * 1.5);
      e.cd -= dt;
      if (e.cd <= 0) { e.st = 'dive'; e.t = 0; }
    } else if (e.st === 'dive') {
      const T = e.target, d = Math.hypot(T.x - e.x, T.y - e.y);
      gx = T.x; gy = T.y; sp = 430;
      e.alt = Math.min(1, d / 140);
      if (d < 24) {
        hurtBeaver(T, EAGLE_DMG);
        shake = Math.max(shake, 6);
        e.st = 'perch'; e.t = 0; e.vx *= 0.1; e.vy *= 0.1; // lands on its prey for a moment

      } else if (e.t > 1.4) { e.st = 'climb'; e.t = 0; }
    }
    if (e.st === 'perch') {
      gx = e.x; gy = e.y; sp = 0; e.alt = 0;
      if (e.t > 0.7) { e.st = 'climb'; e.t = 0; }
    }
    if (e.st === 'climb') {
      // swoop on through and back up: low and spearable for a moment
      gx = e.x + Math.cos(e.a) * 200; gy = e.y + Math.sin(e.a) * 200; sp = 260;
      e.alt = Math.min(1, e.t / 1.1);
      if (e.t > 1.1) { e.st = e.target ? 'hunt' : 'circle'; e.cd = 2 + Math.random() * 0.8; }
    }
    const dx = gx - e.x, dy = gy - e.y, d = Math.hypot(dx, dy) || 1;
    const turn = e.st === 'dive' ? 9 : 3;
    e.vx += (dx / d * sp - e.vx) * Math.min(1, dt * turn);
    e.vy += (dy / d * sp - e.vy) * Math.min(1, dt * turn);
    e.x += e.vx * dt; e.y += e.vy * dt;
    if (Math.hypot(e.vx, e.vy) > 5) e.a = Math.atan2(e.vy, e.vx);
    pushOutOfZones(e, 20);
  }
}
function hitEagle(e, amt, from) {
  e.hp -= amt; e.hurt = 0.18;
  floatText(e.x, e.y - 30, '-' + fmt(amt), '#ffd0a0', 14);
  for (let i = 0; i < 4; i++) chip(e.x, e.y - 10, i % 2 ? '#5a3b1f' : '#f2eee0');
  if (e.st !== 'climb') { e.st = 'climb'; e.t = 0.4; }
  if (e.hp > 0) return;
  eagles.splice(eagles.indexOf(e), 1); tally();
  deadEagles.set(e.key, now);
  for (let i = 0; i < 18; i++) chip(e.x + (Math.random() - .5) * 40, e.y - Math.random() * 20, i % 3 ? '#5a3b1f' : '#f2eee0');
  floatText(e.x, e.y - 50, '🦅 EAGLE DOWN!', '#ffe08a', 22);
  shake = Math.max(shake, 6);
}

function hitWolf(w, amt, from) {
  w.hp -= amt; w.hurt = 0.18;
  const dx = w.x - from.x, dy = w.y - from.y, d = Math.hypot(dx, dy) || 1;
  w.vx += dx / d * 120; w.vy += dy / d * 120; w.lungeT = 0;
  floatText(w.x, w.y - 30, '-' + fmt(amt), '#ffd0a0', 14);
  for (let i = 0; i < 3; i++) chip(w.x, w.y - 8, '#7a7e88');
  if (w.hp > 0) return;
  wolves.splice(wolves.indexOf(w), 1); tally();
  for (let i = 0; i < 14; i++) chip(w.x + (Math.random() - .5) * 30, w.y - Math.random() * 14, i % 2 ? '#7a7e88' : '#d8dae0');
  floatText(w.x, w.y - 44, '🐺 WOLF DOWN!', '#ffe08a', 20);
  shake = Math.max(shake, 5);
  if (!wolves.some(o => !o.leaving) && isNight()) floatText(player.x, player.y - 90, '🗡️ The pack is beaten!', '#fff3a0', 22);
}

// Warriors: hunt wolves near the family, swat wasps, otherwise escort the player.
// first follower slot of fan row r (rows hold 5, 7, 9, ...)
const rowStart = r => r * 5 + r * (r - 1);
// ---------- hunters ----------
// The hardest foes: humans with muskets, 2 per camp, far from home. They sit around their fire and
// scan with a vision cone (drawn on the ground, so you can sneak around it). Spot a beaver and the
// whole camp aims (a red danger lane narrows onto the target), locks 0.5s before firing (step out of the lane to dodge), fires
// for 40 (a kit dies in 2 shots), reloads, chases a bit, then searches where they last saw you.
// Up close they aim faster and swing the musket butt at anything within reach, even while reloading.
const HUNTER_HP = 420, MUSKET_DMG = 40, CLUB_DMG = 18, CLUB_CD = 1.1, HUNTER_SIGHT = 340, HUNTER_FOV = 0.55, RELOAD_T = 2.6;
// Aiming: AIM_T to fire (AIM_CLOSE within 120px). The last LOCK_T of it the aim is frozen, so that's your window to dodge.
const AIM_T = 1.3, AIM_CLOSE = 0.8, LOCK_T = 0.5;
const MUSKET_W = 16, LANE_W = 22; // hit half-width around the shot line; the drawn danger lane is a bit wider, to be fair
const HUNTER_CHUNK = 24, CAMP_RESPAWN = 300, HUNTER_LEASH = 800, HUNTER_MIN_D = 38;
const camps = [];   // { key, x, y, hunters: [], dead }
const hunters = [];
const shots = [];   // musket tracers
// Camps are procedural (one possible camp per chunk), but the player changes them: a cleared camp is
// razed for good (campOver: chunk key -> null), and some time later hunters found a new camp in an
// empty chunk elsewhere (campOver: chunk key -> camp). Saved in localStorage `db_camps`.
const campMemo = new Map();
function huntCamp(kx, ky) {
  const ok = kx + ',' + ky;
  if (campOver.has(ok)) return campOver.get(ok);
  return rawCamp(kx, ky);
}
function rawCamp(kx, ky) {
  const mk = kx * 100003 + ky;
  if (campMemo.has(mk)) return campMemo.get(mk);
  let c = null;
  const cx = kx * HUNTER_CHUNK + 4 + Math.floor(hash(kx, ky, 81) * (HUNTER_CHUNK - 8));
  const cy = ky * HUNTER_CHUNK + 4 + Math.floor(hash(kx, ky, 82) * (HUNTER_CHUNK - 8));
  const d = Math.hypot(cx, cy);
  if (d >= HUNTER_MIN_D && hash(kx, ky, 80) < Math.min(0.55, 0.18 + (d - HUNTER_MIN_D) / 200 * 0.37) && Math.abs(cx - riverXf(cy)) >= 5) {
    let ok = true;
    for (let oy = -2; oy <= 2 && ok; oy++) for (let ox = -2; ox <= 2; ox++) if (rawTerrain(cx + ox, cy + oy) === T_CLIFF) { ok = false; break; }
    if (ok) c = { key: kx + ',' + ky, cx, cy, x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL };
  }
  if (campMemo.size > 4000) campMemo.clear();
  campMemo.set(mk, c);
  return c;
}
// no trees on a camp's 5×5 clearing (a razed camp's clearing stays open ground)
function campClearing(cx, cy) {
  const kx = Math.floor(cx / HUNTER_CHUNK), ky = Math.floor(cy / HUNTER_CHUNK);
  const near = c => !!c && Math.abs(cx - c.cx) <= 2 && Math.abs(cy - c.cy) <= 2;
  return near(rawCamp(kx, ky)) || (campOver.size > 0 && near(campOver.get(kx + ',' + ky)));
}
// the last hunter is down: the camp burns and is gone for good; a new one will turn up elsewhere
function razeCamp(c) {
  camps.splice(camps.indexOf(c), 1);
  campOver.set(c.key, null); campsDirty = true;
  campDebt.push(CAMP_RESPAWN);
  for (let i = 0; i < 40; i++) { const a = Math.random() * 7, v = 40 + Math.random() * 160; parts.push({ x: c.x + (Math.random() - .5) * 40, y: c.y - 20, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 100, life: 0.8 + Math.random() * 0.8, t: 0, c: i % 3 === 0 ? '#ff8a3d' : i % 3 === 1 ? '#6b4a2a' : '#555', s: 3 + Math.random() * 5 }); }
  floatText(c.x, c.y - 80, '🔥 CAMP DESTROYED!', '#ffb347', 24);
  floatText(c.x, c.y - 56, 'hunters will set up somewhere new', '#fff3dc', 14);
  shake = Math.max(shake, 8);
  save();
}
// pick an empty chunk a little way off (never on screen, never near a dam) for a new camp
function foundCamp() {
  const pkx = Math.floor(player.x / CELL / HUNTER_CHUNK), pky = Math.floor(player.y / CELL / HUNTER_CHUNK);
  for (let tries = 0; tries < 40; tries++) {
    const ring = 2 + Math.floor(Math.random() * 2), a = Math.random() * Math.PI * 2;
    const kx = pkx + Math.round(Math.cos(a) * ring), ky = pky + Math.round(Math.sin(a) * ring), key = kx + ',' + ky;
    if (campOver.has(key) || rawCamp(kx, ky)) continue;
    const cx = kx * HUNTER_CHUNK + 4 + Math.floor(Math.random() * (HUNTER_CHUNK - 8)), cy = ky * HUNTER_CHUNK + 4 + Math.floor(Math.random() * (HUNTER_CHUNK - 8));
    const x = (cx + 0.5) * CELL, y = (cy + 0.5) * CELL;
    if (Math.hypot(cx, cy) < HUNTER_MIN_D || Math.abs(cx - riverXf(cy)) < 5 || Math.hypot(x - player.x, y - player.y) < 1100) continue;
    if (allDams().some(d => Math.hypot(d.x - x, d.y - y) < d.r + 350)) continue;
    let ok = true;
    for (let oy = -2; oy <= 2 && ok; oy++) for (let ox = -2; ox <= 2; ox++) if (rawTerrain(cx + ox, cy + oy) === T_CLIFF || isWater(cx + ox, cy + oy)) { ok = false; break; }
    if (!ok) continue;
    campOver.set(key, { key, cx, cy, x, y }); campsDirty = true;
    return true;
  }
  return false;
}
const angDiff = (a, b) => { let d = (a - b) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
const sightOf = () => HUNTER_SIGHT * (isNight() ? 0.7 : 1);
function newHunter(c, i) {
  const ang = i * Math.PI + hash(c.cx, c.cy, 83) * 3, seat = [c.x + Math.cos(ang) * 46, c.y + Math.sin(ang) * 30];
  return { camp: c, x: seat[0], y: seat[1], a: ang, base: ang, ph: Math.random() * 7, st: 'watch', t: 0, target: null,
    hp: HUNTER_HP, hurt: 0, post: seat, postT: 4 + Math.random() * 8, walk: 0, moving: false, lx: 0, ly: 0, locked: false, aimX: 0, aimY: 0 };
}
// can hunter h see t? (inside the cone, in range, no cliff in between; anything right next to them is heard)
function hunterSees(h, t, wide) {
  const d = Math.hypot(t.x - h.x, t.y - h.y), range = sightOf() * (wide ? 1.3 : 1);
  if (d > range) return false;
  if (d > 55 && !wide && Math.abs(angDiff(Math.atan2(t.y - h.y, t.x - h.x), h.a)) > HUNTER_FOV) return false;
  return clearLine(h.x, h.y, t.x, t.y, 2);
}
function alertCamp(h, t) {
  for (const m of h.camp.hunters) {
    if (m.st === 'aim' || m.st === 'reload') continue;
    m.st = 'aim'; m.t = m === h ? 0 : -0.5; m.target = t; m.locked = false; m.lx = t.x; m.ly = t.y;
    floatText(m.x, m.y - 50, '❗', '#ff5a4a', 22);
  }
  if (t === player) floatText(player.x, player.y - 70, '🎯 A HUNTER SPOTTED YOU!', '#ff5a4a', 18);
}
function fireMusket(h) {
  const ang = Math.atan2(h.aimY - h.y, h.aimX - h.x) + (Math.random() - .5) * 0.04;
  h.a = ang;
  const mx = h.x + Math.cos(ang) * 50, my = h.y - 8 + Math.sin(ang) * 50, range = sightOf() * 1.4;
  let hit = null, along = range;
  for (const t of beaverTargets()) {
    const dx = t.x - mx, dy = t.y - my, al = dx * Math.cos(ang) + dy * Math.sin(ang);
    if (al < 0 || al > along) continue;
    const perp = Math.abs(-dx * Math.sin(ang) + dy * Math.cos(ang));
    if (perp < (t.truck ? MUSKET_W + 14 : MUSKET_W) && clearLine(mx, my, t.x, t.y, 1)) { hit = t; along = al; }
  }
  shots.push({ x1: mx, y1: my, x2: mx + Math.cos(ang) * along, y2: my + Math.sin(ang) * along, t0: now });
  for (let i = 0; i < 8; i++) parts.push({ x: mx, y: my - 6, vx: Math.cos(ang) * 60 + (Math.random() - .5) * 50, vy: Math.sin(ang) * 60 - 30 - Math.random() * 30, life: 0.8, t: 0, c: i % 2 ? '#ddd' : '#aaa', s: 4 + Math.random() * 4 });
  floatText(mx, my - 30, 'BANG!', '#fff3b0', 15);
  if (Math.hypot(h.x - player.x, h.y - player.y) < 700) shake = Math.max(shake, 4);
  if (hit) hurtBeaver(hit, MUSKET_DMG);
}
function hitHunter(h, amt, from) {
  h.hp -= amt; h.hurt = 0.18;
  floatText(h.x, h.y - 40, '-' + fmt(amt), '#ffd0a0', 14);
  for (let i = 0; i < 3; i++) chip(h.x, h.y - 10, '#c0392b');
  if (h.st !== 'aim' && h.st !== 'reload') alertCamp(h, from);
  else if (h.st === 'reload') h.target = from; // turn on whoever is spearing them
  if (h.hp > 0) return;
  hunters.splice(hunters.indexOf(h), 1); tally();
  h.camp.hunters.splice(h.camp.hunters.indexOf(h), 1);
  if (!h.camp.hunters.length) razeCamp(h.camp);
  for (let i = 0; i < 16; i++) chip(h.x + (Math.random() - .5) * 30, h.y - Math.random() * 20, i % 2 ? '#4b5a32' : '#e07a1f');
  floatText(h.x, h.y - 60, '🎯 HUNTER DOWN!', '#ffe08a', 22);
  shake = Math.max(shake, 6);
}
let campScanT = 0;
function updateHunters(dt) {
  campScanT -= dt;
  if (campScanT <= 0) {
    campScanT = 1;
    const pkx = Math.floor(player.x / CELL / HUNTER_CHUNK), pky = Math.floor(player.y / CELL / HUNTER_CHUNK);
    for (let ky = pky - 1; ky <= pky + 1; ky++) for (let kx = pkx - 1; kx <= pkx + 1; kx++) {
      const t = huntCamp(kx, ky);
      if (!t || camps.some(c => c.key === t.key)) continue;
      if (allDams().some(d => Math.hypot(d.x - t.x, d.y - t.y) < d.r + 350)) continue; // dams keep hunters away
      const c = { ...t, hunters: [] };
      camps.push(c);
      for (let i = 0; i < 2; i++) { const h = newHunter(c, i); c.hunters.push(h); hunters.push(h); }
    }
    for (let i = camps.length - 1; i >= 0; i--) {
      const c = camps[i], far = Math.hypot(c.x - player.x, c.y - player.y);
      if (far > 3200) { for (const h of c.hunters) hunters.splice(hunters.indexOf(h), 1); camps.splice(i, 1); continue; }
    }
    // razed camps are replaced, after a while, by a new camp in an empty chunk elsewhere
    for (let i = campDebt.length - 1; i >= 0; i--) if ((campDebt[i] -= 1) <= 0 && foundCamp()) { campDebt.splice(i, 1); }
  }
  for (let i = shots.length - 1; i >= 0; i--) if (now - shots[i].t0 > 0.25) shots.splice(i, 1);
  const targets = beaverTargets();
  const spot = h => { let best = null, bd = 1e9; for (const t of targets) { const d = Math.hypot(t.x - h.x, t.y - h.y); if (d < bd && hunterSees(h, t)) { bd = d; best = t; } } return best; };
  const turnTo = (h, ang, rate) => { const d = angDiff(ang, h.a); h.a += Math.max(-rate * dt, Math.min(rate * dt, d)); };
  for (const h of hunters) {
    h.hurt = Math.max(0, h.hurt - dt); h.t += dt; h.clubCd = (h.clubCd || 0) - dt; h.club = Math.max(0, (h.club || 0) - dt * 4);
    if (h.clubCd <= 0 && h.st !== 'watch') {
      let near = null, nd = 55;
      for (const t of targets) { const d = Math.hypot(t.x - h.x, t.y - h.y); if (d < nd) { nd = d; near = t; } }
      if (near) { h.clubCd = CLUB_CD; h.club = 1; h.a = Math.atan2(near.y - h.y, near.x - h.x); hurtBeaver(near, CLUB_DMG, h); floatText(h.x, h.y - 40, 'WHACK!', '#ffd0a0', 13); }
    }
    const T = h.target;
    if (T && !targets.includes(T) && (h.st === 'aim' || h.st === 'reload')) { h.target = null; h.st = 'search'; h.t = 0; }
    if (Math.hypot(h.x - h.camp.x, h.y - h.camp.y) > HUNTER_LEASH && h.st !== 'return') { h.st = 'return'; h.target = null; }
    if (h.st === 'watch') {
      if (Math.hypot(h.post[0] - h.x, h.post[1] - h.y) > 8) { kitWalk(h, h.post[0], h.post[1], 70, dt); }
      else { h.moving = false; h.a = h.base + Math.sin(now * 0.7 + h.ph) * 1.1; }
      h.postT -= dt;
      if (h.postT <= 0) { // stroll somewhere near camp, or back to the fire
        h.postT = 8 + Math.random() * 7;
        const ra = Math.random() * 7, rr = Math.random() < 0.5 ? 50 : 90 + Math.random() * 120;
        h.post = [h.camp.x + Math.cos(ra) * rr, h.camp.y + Math.sin(ra) * rr * 0.8];
        h.base = Math.atan2(h.post[1] - h.camp.y, h.post[0] - h.camp.x);
      }
      const t = spot(h); if (t) alertCamp(h, t);
    } else if (h.st === 'aim') {
      h.moving = false;
      if (h.t < 0) { turnTo(h, Math.atan2(T.y - h.y, T.x - h.x), 6); continue; } // a campmate still getting up
      if (!h.locked) turnTo(h, Math.atan2(T.y - h.y, T.x - h.x), 5);
      if (hunterSees(h, T, true)) { h.lx = T.x; h.ly = T.y; }
      else if (!h.locked) { h.st = 'search'; h.t = 0; continue; }
      const aimT = h.aimT = Math.hypot(T.x - h.x, T.y - h.y) < 120 ? AIM_CLOSE : AIM_T;
      if (!h.locked && h.t >= aimT - LOCK_T) { h.locked = true; h.aimX = T.x; h.aimY = T.y; if (T === player) floatText(player.x, player.y - 48, '⚠️ DODGE!', '#ff5a4a', 18); }
      if (h.t >= aimT) { fireMusket(h); h.st = 'reload'; h.t = 0; h.locked = false; }
    } else if (h.st === 'reload') {
      const d = Math.hypot(T.x - h.x, T.y - h.y), sees = hunterSees(h, T, true);
      if (sees) { h.lx = T.x; h.ly = T.y; }
      if (d > sightOf() * 0.75 || !sees) kitWalk(h, h.lx, h.ly, 115, dt, 30);
      else h.moving = false;
      turnTo(h, Math.atan2(T.y - h.y, T.x - h.x), 5);
      if (h.t >= RELOAD_T) { if (sees) { h.st = 'aim'; h.t = 0; } else { h.st = 'search'; h.t = 0; h.target = null; } }
    } else if (h.st === 'search') {
      const d = Math.hypot(h.lx - h.x, h.ly - h.y);
      if (d > 20) { kitWalk(h, h.lx, h.ly, 110, dt, 18); h.t = 0; }
      else { h.moving = false; h.a += Math.sin(now * 2 + h.ph) * dt * 2.2; if (h.t > 5) { h.st = 'return'; } }
      const t = spot(h); if (t) alertCamp(h, t);
    } else if (h.st === 'return') {
      kitWalk(h, h.post[0], h.post[1], 90, dt, 8);
      if (!h.moving) { h.st = 'watch'; h.t = 0; }
      const t = Math.hypot(h.x - h.camp.x, h.y - h.camp.y) < HUNTER_LEASH * 0.8 ? spot(h) : null; if (t) alertCamp(h, t);
    }
    pushOutOfZones(h, 10);
  }
}

function warriorAI(b, dt) {
  const spd = 175 * Math.pow(1.05, state.lv.speed) * (1 + 0.06 * gearLv('boots'));
  let foe = null, kind = 'wolf', best = 520;
  for (const w of wolves) {
    if (w.leaving) continue;
    const d = Math.hypot(w.x - b.x, w.y - b.y);
    if (d < best && (d < 300 || Math.hypot(w.x - player.x, w.y - player.y) < 600)) { best = d; foe = w; }
  }
  for (const z of zombies) {
    if (z.rise < 1) continue;
    const d = Math.hypot(z.x - b.x, z.y - b.y);
    if (d < best && (d < 300 || Math.hypot(z.x - player.x, z.y - player.y) < 600)) { best = d; foe = z; kind = 'zombie'; }
  }
  for (const e of beasts) { // storm foes (a gator only once it surfaces)
    if (e.leaving || (e.kind === 'gator' && e.st === 'lurk')) continue;
    const d = Math.hypot(e.x - b.x, e.y - b.y);
    if (d < best && (d < 300 || Math.hypot(e.x - player.x, e.y - player.y) < 600)) { best = d; foe = e; kind = 'beast'; }
  }
  if (!foe) { // hunters: once they're after someone, or when they're close
    best = 460;
    for (const h of hunters) {
      const d = Math.hypot(h.x - b.x, h.y - b.y);
      if (d < best && (h.st === 'aim' || h.st === 'reload' || d < 260)) { best = d; foe = h; kind = 'hunter'; }
    }
  }
  if (!foe) {
    best = 380;
    for (const e of eagles) {
      if (e.st === 'circle') continue;
      const d = Math.hypot(e.x - b.x, e.y - b.y);
      if (d < best) { best = d; foe = e; kind = 'eagle'; }
    }
  }
  if (!foe) { best = 240; for (const w of wasps) { const d = Math.hypot(w.x - b.x, w.y - b.y); if (d < best) { best = d; foe = w; kind = 'wasp'; } } }
  b.following = !foe;
  b.foe = kind === 'wasp' ? null : foe;
  let tx, ty, reach;
  if (foe && kind === 'wasp') { tx = foe.x; ty = foe.y; reach = 30; }
  else if (foe) { // close in on its own slot in a ring around the foe
    if (Math.hypot(foe.x - b.x, foe.y - b.y) > 160) { tx = foe.x; ty = foe.y; reach = 40; }
    else { [tx, ty] = ringSlot(b, foe); reach = 6; }
  }
  // an eagle up high can't be reached: guard whoever it's hunting, so we're there when it swoops
  if (kind === 'eagle' && foe.alt >= 0.5 && foe.target) {
    const ga = buddies.indexOf(b) * 2.1;
    tx = foe.target.x + Math.cos(ga) * 22; ty = foe.target.y + Math.sin(ga) * 22; reach = 8;
  }
  else if (!foe) {
    // escort: fan out in arcs behind the player, each row wider than the last, ~34px apart
    const fol = buddies.filter(o => o.job === 'warrior' && !o.down && o.following);
    let k = Math.max(0, fol.indexOf(b)), row = 0, cap = 5;
    while (k >= cap) { k -= cap; row++; cap = 5 + row * 2; }
    const inRow = Math.max(1, Math.min(cap, fol.length - rowStart(row)));
    const rad = 64 + row * 36, step = 34 / rad;
    const ang = player.a + Math.PI + (k - (inRow - 1) / 2) * step;
    tx = player.x + Math.cos(ang) * rad; ty = player.y + Math.sin(ang) * rad; reach = 10;
  }
  const fromP = Math.hypot(b.x - player.x, b.y - player.y);
  kitWalk(b, tx, ty, spd * (fromP > 350 ? 1.6 : 1), dt, reach);
  if (foe && (!b.moving || Math.hypot(foe.x - b.x, foe.y - b.y) < 60)) b.a = Math.atan2(foe.y - b.y, foe.x - b.x);
  const fd = foe ? Math.hypot(foe.x - b.x, foe.y - b.y) : Infinity;
  if (foe && b.jabCd <= 0 && fd < (kind === 'wasp' ? 32 : 46) && (kind !== 'eagle' || foe.alt < 0.5) // eagles: only when they swoop low
      && (kind === 'wasp' || !(foe.guardT > now))) { // no gang-jabbing: one jab per FOE_GUARD per foe
    b.jabCd = JAB_CD * (1 - 0.04 * gearLv('boots')); b.jab = 1;
    if (kind !== 'wasp') foe.guardT = now + FOE_GUARD;
    if (kind === 'wasp') { wasps.splice(wasps.indexOf(foe), 1); tally(); floatText(foe.x, foe.y - 10, 'splat!', '#ffe14d', 13); }
    else {
      const dmgNow = jabDmg(), torch = gearLv('torch');
      const struck = [foe];
      // Glow Saber: the swing slices every other foe within reach too
      if (gearLv('saber')) struck.push(...foesNear(b.x, b.y, 58).filter(o => o !== foe).slice(0, 2));
      for (const o of struck) {
        if (torch) { o.burnT = 3; o.burnDps = 2 * torch; o.burnBy = b; }
        hitFoe(o, o === foe ? dmgNow : Math.round(dmgNow * 0.5), b);
      }
    }
  }
  if (foe && kind !== 'wasp') gearShots(b, foe);
  if (Math.hypot(b.x - player.x, b.y - player.y) > 800) { b.x = player.x + (Math.random() - .5) * 160; b.y = player.y + (Math.random() - .5) * 160; }
}
// ranged gear: the musket fires at the foe (eagles up high too); the satchel lobs a bomb into the crowd
function gearShots(b, foe) {
  const fd = Math.hypot(foe.x - b.x, foe.y - b.y), gun = gearLv('musket'), bomb = gearLv('bombs');
  b.gunCd = (b.gunCd || 0); b.bombCd = (b.bombCd || 0);
  if (gun && b.gunCd <= 0 && fd < 260) {
    b.gunCd = 2.5;
    const fy = foe.y - 10 - (foe.alt || 0) * 70;
    bolts.push({ x1: b.x, y1: b.y - 12, x2: foe.x, y2: fy, t0: now });
    for (let i = 0; i < 4; i++) parts.push({ x: b.x, y: b.y - 12, vx: (Math.random() - .5) * 60, vy: -30 - Math.random() * 40, life: 0.4, t: 0, c: '#d8d8d8', s: 3 });
    hitFoe(foe, 6 + 4 * gun, b, true);
  }
  if (bomb && b.bombCd <= 0 && fd < 240 && (!foe.alt || foe.alt < 0.5)) {
    b.bombCd = 8;
    bombs.push({ x0: b.x, y0: b.y - 10, x1: foe.x, y1: foe.y, t: 0, dmg: 10 + 5 * bomb, by: b });
  }
}

// ---------- foes (shared by gear) ----------
// every foe a warrior's gear can hit: risen zombies, wolves still fighting, hunters, eagles low enough
function foesNear(x, y, r) {
  const out = [];
  for (const z of zombies) if (z.rise >= 1 && Math.hypot(z.x - x, z.y - y) < r) out.push(z);
  for (const w of wolves) if (!w.leaving && Math.hypot(w.x - x, w.y - y) < r) out.push(w);
  for (const h of hunters) if (Math.hypot(h.x - x, h.y - y) < r) out.push(h);
  for (const e of eagles) if (e.alt < 0.5 && Math.hypot(e.x - x, e.y - y) < r) out.push(e);
  for (const e of beasts) if (!e.leaving && !(e.kind === 'gator' && e.st === 'lurk') && Math.hypot(e.x - x, e.y - y) < r) out.push(e);
  return out;
}
// air: the musket can hit an eagle at any height
function hitFoe(f, amt, from, air) {
  amt = Math.max(1, Math.round(amt));
  if (zombies.includes(f)) hitZombie(f, amt, from);
  else if (wolves.includes(f)) hitWolf(f, amt, from);
  else if (hunters.includes(f)) hitHunter(f, amt, from && from !== f ? from : player);
  else if (eagles.includes(f) && (air || f.alt < 0.5)) hitEagle(f, amt, from);
  else if (beasts.includes(f)) hitBeast(f, amt, from);
}
const bolts = [];  // musket tracers
const bombs = [];  // { x0, y0, x1, y1, t, dmg, by } in flight
function updateGearFx(dt) {
  for (const b of buddies) { if (b.gunCd > 0) b.gunCd -= dt; if (b.bombCd > 0) b.bombCd -= dt; }
  for (let i = bombs.length - 1; i >= 0; i--) {
    const m = bombs[i]; m.t += dt;
    if (m.t < 0.6) continue;
    bombs.splice(i, 1);
    for (const f of foesNear(m.x1, m.y1, 60)) hitFoe(f, m.dmg, m.by);
    booms.push({ x: m.x1, y: m.y1, t0: now, r: 45 });
    for (let k = 0; k < 18; k++) { const a = Math.random() * 7, v = 80 + Math.random() * 160; parts.push({ x: m.x1, y: m.y1 - 6, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: 0.5 + Math.random() * 0.4, t: 0, c: k % 3 ? '#ffb347' : '#555', s: 3 + Math.random() * 3 }); }
    shake = Math.max(shake, 3);
  }
  // burning foes (Torch)
  for (const arr of [zombies, wolves, hunters, eagles, beasts]) for (const f of arr.slice()) {
    if (!(f.burnT > 0)) continue;
    f.burnT -= dt;
    f.burnAcc = (f.burnAcc || 0) + f.burnDps * dt * (arr === zombies ? 1.5 : 1);
    if (Math.random() < 0.3) parts.push({ x: f.x + (Math.random() - .5) * 16, y: f.y - 14, vx: (Math.random() - .5) * 20, vy: -50, life: 0.4, t: 0, c: Math.random() < 0.5 ? '#ff8a3d' : '#ffe14d', s: 3 });
    if (f.burnAcc >= 6) { const n = Math.floor(f.burnAcc); f.burnAcc -= n; hitFoe(f, n, f.burnBy || player, true); }
  }
}
// Healing Moss: warriors heal a little everywhere, not just at a dam
function mossHeal(b, dt) { const l = gearLv('moss'); if (l && b.job === 'warrior') b.hp = Math.min(maxHpOf(b), b.hp + (0.5 + 0.5 * l) * dt); }

// ---------- zombies ----------
function spawnZombie(x, y, extra) {
  if (zombies.length >= ZOMBIE_MAX) return null;
  const z = Object.assign({ x, y, vx: 0, vy: 0, a: Math.random() * 7, walk: 0, hp: ZOMBIE_HP, hurt: 0, biteCd: 1, bite: 0, rise: 0, moving: false, chomp: 0, lurch: Math.random() * 7, target: null }, extra);
  zombies.push(z);
  return z;
}
// a horde rises out of the ground off-screen, in one clump, and shambles toward you
function spawnHorde() {
  // bigger families and better-armed warriors draw bigger hordes (Lv10 armor + Lv10 weapon adds 25)
  const n = Math.min(45, 6 + Math.floor(famSize() / 3) + Math.floor(equippedSum() * 1.25));
  for (let tries = 0; tries < 20; tries++) {
    const a = Math.random() * Math.PI * 2, dist = 760 + Math.random() * 200;
    const cx = player.x + Math.cos(a) * dist, cy = player.y + Math.sin(a) * dist;
    if (inSafeZone(cx, cy) || damAt(cx, cy) || allDams().some(d => Math.hypot(d.x - cx, d.y - cy) < d.r + 150)) continue;
    let made = 0;
    for (let i = 0; i < n * 3 && made < n; i++) {
      const x = cx + (Math.random() - .5) * 200, y = cy + (Math.random() - .5) * 200, gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
      if (isCliff(gx, gy) || isWater(gx, gy)) continue;
      if (spawnZombie(x, y, { night: true })) made++;
    }
    if (made) {
      floatText(player.x, player.y - 100, `🧟 A horde of ${made} zombies is rising!`, '#b6e388', 22);
      shake = Math.max(shake, 5);
    }
    return;
  }
}
function hitZombie(z, amt, from) {
  z.hp -= amt; z.hurt = 0.18;
  if (from && from !== z) { const dx = z.x - from.x, dy = z.y - from.y, d = Math.hypot(dx, dy) || 1; z.vx += dx / d * 40; z.vy += dy / d * 40; }
  floatText(z.x, z.y - 32, '-' + fmt(amt), '#d4f5a8', 13);
  for (let i = 0; i < 2; i++) chip(z.x, z.y - 8, '#6f8a5a');
  if (z.hp > 0) return;
  zombies.splice(zombies.indexOf(z), 1); tally();
  for (let i = 0; i < 12; i++) chip(z.x + (Math.random() - .5) * 26, z.y - Math.random() * 14, i % 2 ? '#6f8a5a' : '#4a5a3a');
  if (Math.random() < 0.4) floatText(z.x, z.y - 44, '🧟 down!', '#d4f5a8', 15);
  if (z.night && !zombies.some(o => o.night) && isNight()) floatText(player.x, player.y - 90, '🗡️ The horde is beaten!', '#fff3a0', 22);
}
function updateZombies(dt) {
  if (!zombies.length) return;
  const targets = beaverTargets();
  const day = !isNight();
  for (let i = zombies.length - 1; i >= 0; i--) {
    const z = zombies[i];
    z.biteCd -= dt; z.bite = Math.max(0, z.bite - dt * 4); z.hurt = Math.max(0, z.hurt - dt);
    const pd = Math.hypot(z.x - player.x, z.y - player.y);
    // night hordes crumble in the morning sun; guards sink back once you've left their chest
    if ((z.night && day) || (z.guard !== undefined && pd > 1700)) {
      z.dust = (z.dust || 0) + dt;
      if (Math.random() < 0.4) parts.push({ x: z.x + (Math.random() - .5) * 16, y: z.y - 10, vx: (Math.random() - .5) * 30, vy: -30, life: 0.6, t: 0, c: '#8a8a7a', s: 4 });
      if (z.dust > 1.6 || pd > 1700) { zombies.splice(i, 1); continue; }
      continue;
    }
    if (z.rise < 1) { // clawing out of the ground
      z.rise = Math.min(1, z.rise + dt / 1.2);
      if (Math.random() < 0.3) chip(z.x + (Math.random() - .5) * 20, z.y + 4, '#6b4a2a');
      continue;
    }
    if (!z.target || !targets.includes(z.target) || Math.random() < dt * 0.5) {
      z.target = null; let best = ZOMBIE_AGGRO;
      for (const t of targets) { const d = Math.hypot(t.x - z.x, t.y - z.y); if (d < best) { best = d; z.target = t; } }
    }
    let tx, ty, sp = ZOMBIE_SPEED;
    if (z.guard !== undefined) {
      const c = chests[z.guard], cd = Math.hypot(z.x - c.x, z.y - c.y);
      if (cd > 480) z.target = null; // guards don't stray far from their chest
      if (!z.target) { z.lurch += dt * 0.3; tx = c.x + Math.cos(z.lurch + i) * 110; ty = c.y + Math.sin(z.lurch + i) * 110; sp *= 0.5; }
    }
    if (z.target) {
      tx = z.target.x; ty = z.target.y;
      if (Math.hypot(tx - z.x, ty - z.y) < 26 && z.biteCd <= 0) { z.biteCd = ZOMBIE_BITE_CD; z.bite = 1; hurtBeaver(z.target, ZOMBIE_DMG, z); }
    } else if (tx === undefined) { tx = player.x; ty = player.y; sp *= 0.7; } // shamble toward you
    // shuffle apart a little so a horde reads as a crowd, not a blob
    for (let j = Math.max(0, i - 12); j < Math.min(zombies.length, i + 12); j++) {
      const o = zombies[j]; if (o === z) continue;
      const dx = z.x - o.x, dy = z.y - o.y, d = Math.hypot(dx, dy);
      if (d > 0 && d < 26) { tx += dx / d * 30; ty += dy / d * 30; }
    }
    const dx = tx - z.x, dy = ty - z.y, d = Math.hypot(dx, dy) || 1;
    const wob = Math.sin(now * 3 + z.lurch) * 0.5; // a drunken lurch
    const ux = dx / d * Math.cos(wob) - dy / d * Math.sin(wob), uy = dx / d * Math.sin(wob) + dy / d * Math.cos(wob);
    const go = d > 8 ? sp : 0;
    z.vx += (ux * go - z.vx) * Math.min(1, dt * 4); z.vy += (uy * go - z.vy) * Math.min(1, dt * 4);
    const wade = inWaterAt(z.x, z.y) ? 0.5 : 1; // zombies can't swim
    moveCollide(z, z.x + z.vx * wade * dt, z.y + z.vy * wade * dt, 12);
    pushOutOfZones(z, 14);
    z.moving = Math.hypot(z.vx, z.vy) > 8;
    if (z.moving) { z.a = Math.atan2(z.vy, z.vx); z.walk += dt * Math.hypot(z.vx, z.vy) * 0.09; }
    // night hordes that fall far behind lurch back in from off-screen
    if (z.night && pd > 1500) { const a = Math.random() * 7; z.x = player.x + Math.cos(a) * 850; z.y = player.y + Math.sin(a) * 850; if (inSafeZone(z.x, z.y)) zombies.splice(i, 1); }
  }
}

// ---------- weather ----------
// Every STORM_EVERY-th day a storm rolls in at dawn and lasts one full day and night. It's regional:
// it hits the biome (direction from home) you're standing in at dawn, and only that biome. Home's
// core and the other three biomes stay calm, so you can walk out of it.
//   N ❄️ Blizzard:     -25% speed on land, water freezes (no swim boost), white-out haze. Wolverines.
//   E ⛈️ Thunderstorm: telegraphed lightning (40) that sets trees ablaze, mud slows vehicles 40%. Bears.
//   S 🌫️ Flood & fog:  the river swells 2 cells each side, thick fog, dam healing halved. Gators.
//   W 🌬️ Windstorm:    wind shoves you around, your pouch leaks 1%/s, trees blow over (30). Raccoons.
const STORM_EVERY = 7;
const STORMS = {
  N: { ic: '❄️', nm: 'Blizzard', where: 'the snowy north', foe: 'wolverine' },
  E: { ic: '⛈️', nm: 'Thunderstorm', where: 'the eastern pines', foe: 'bear' },
  S: { ic: '🌫️', nm: 'Flood & Fog', where: 'the southern marsh', foe: 'gator' },
  W: { ic: '🌬️', nm: 'Windstorm', where: 'the autumn west', foe: 'raccoon' },
};
// storm foes, next to the regulars (wolf 120 HP / 15 bite, zombie 220 / 6, eagle 260 / 25, hunter 420 / 40):
const BEAST = {
  wolverine: { ic: '🦡', hp: 180, dmg: 8,  cd: 0.5, sp: 205, aggro: 600, r: 12, every: 35 }, // fast, relentless nibbles
  bear:      { ic: '🐻', hp: 600, dmg: 35, cd: 1.6, sp: 115, aggro: 520, r: 22, every: 55 }, // the tankiest foe, knocks you back
  gator:     { ic: '🐊', hp: 300, dmg: 30, cd: 4,   sp: 150, aggro: 420, r: 16, every: 12 }, // lurks underwater, grabs swimmers
  raccoon:   { ic: '🦝', hp: 90,  dmg: 0,  cd: 0,   sp: 235, aggro: 900, r: 11, every: 30 }, // steals wood and runs
};
const beasts = [], strikes = [], fires = new Map(), topples = [];
let stormSpawnCd = 4, stormNext = 3, windA = Math.random() * 7, windTo = windA, windCd = 0, leakAcc = 0, leakNag = -9, flash = 0, stormHud = '';
function stormRamp() { return state.storm ? Math.max(0, Math.min(1, (CYCLE - state.storm.t) / 6, state.storm.t / 6)) : 0; }
// how hard the storm hits a cell: 0 outside its biome or near home, 1 deep inside
function stormCell(cx, cy) {
  if (!state.storm) return 0;
  const b = biome(cx, cy), d = Math.hypot(cx, cy);
  const w = b.dir[state.storm.k] * Math.max(0, Math.min(1, (d - 10) / 20));
  return Math.max(0, Math.min(1, (w - 0.35) / 0.35)) * stormRamp();
}
function stormAt(x, y) { return state.storm ? stormCell(Math.floor(x / CELL), Math.floor(y / CELL)) : 0; }
function stormIs(k) { return !!state.storm && state.storm.k === k; }
function frozenAt(cx, cy) { return stormIs('N') && stormCell(cx, cy) > 0.5; }
function floodAt(cx, cy) { return stormIs('S') && Math.abs(cx - Math.round(riverXf(cy))) <= 3 && stormCell(cx, cy) > 0.4; }
// speed on land: snow drifts slow everyone, mud slows vehicles
function stormSlow(x, y, veh) {
  if (!state.storm) return 1;
  const I = stormAt(x, y);
  if (state.storm.k === 'N') return 1 - 0.25 * I;
  if (state.storm.k === 'E' && veh) return 1 - 0.4 * I;
  return 1;
}
const windV = () => [Math.cos(windA), Math.sin(windA)];
function startStorm(k) {
  if (!k) {
    const b = biome(Math.floor(player.x / CELL), Math.floor(player.y / CELL));
    k = ['N', 'E', 'S', 'W'].sort((p, q) => b.dir[q] - b.dir[p])[0];
  }
  state.storm = { k, t: CYCLE };
  stormSpawnCd = 3; stormNext = 2;
  const S = STORMS[k];
  floatText(player.x, player.y - 110, `${S.ic} ${S.nm.toUpperCase()} hits ${S.where}!`, '#ffe08a', 24);
  floatText(player.x, player.y - 82, `${BEAST[S.foe].ic} ${S.foe}s are out · it lasts a day and a night · leave the region to escape`, '#fff3dc', 14);
  shake = Math.max(shake, 6);
  save();
}
function endStorm() {
  if (!state.storm) return;
  const S = STORMS[state.storm.k];
  state.storm = null;
  for (const e of beasts) e.leaving = true;
  strikes.length = 0; topples.length = 0;
  floatText(player.x, player.y - 100, `☀️ The ${S.nm.toLowerCase()} has passed`, '#fff3a0', 20);
  save();
}
function spawnBeast(kind, x, y) {
  const B = BEAST[kind];
  const e = { kind, x, y, hx: x, hy: y, vx: 0, vy: 0, a: Math.random() * 7, walk: 0, hp: B.hp, hurt: 0, biteCd: 1, bite: 0, target: null, st: kind === 'gator' ? 'lurk' : 'hunt', loot: 0, alpha: 1 };
  beasts.push(e);
  return e;
}
// a pack (or one gator) appears off-screen, deep in the storm
function stormSpawn() {
  const k = state.storm.k, kind = STORMS[k].foe, B = BEAST[kind], fam = famSize();
  const want = kind === 'bear' ? Math.min(3, 1 + Math.floor(fam / 12)) : kind === 'wolverine' ? Math.min(6, 3 + Math.floor(fam / 10))
    : kind === 'raccoon' ? Math.min(6, 3 + Math.floor(fam / 8)) : Math.min(7, 3 + Math.floor(fam / 10));
  const have = beasts.filter(e => e.kind === kind && !e.leaving && Math.hypot(e.x - player.x, e.y - player.y) < 1400).length;
  if (have >= want) return;
  const n = kind === 'gator' ? 1 : kind === 'bear' ? 1 : Math.min(want - have, kind === 'raccoon' ? 3 : 4);
  for (let tries = 0; tries < 40; tries++) {
    const a = Math.random() * 7, dist = kind === 'gator' ? 380 + Math.random() * 400 : 700 + Math.random() * 250;
    const x = player.x + Math.cos(a) * dist, y = player.y + Math.sin(a) * dist, cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    if (stormCell(cx, cy) < 0.5 || isCliff(cx, cy) || inSafeZone(x, y) || allDams().some(d => Math.hypot(d.x - x, d.y - y) < d.r + 120)) continue;
    if (kind === 'gator' ? !isWater(cx, cy) : isWater(cx, cy)) continue;
    for (let i = 0; i < n; i++) spawnBeast(kind, x + (Math.random() - .5) * 70, y + (Math.random() - .5) * 70);
    if (kind !== 'gator') floatText(player.x, player.y - 90, `${B.ic} ${n > 1 ? n + ' ' + kind + 's' : 'A ' + kind} in the storm!`, '#ffd0a0', 18);
    return;
  }
}
function updateStorm(dt) {
  flash = Math.max(0, flash - dt * 3);
  if (state.storm) {
    state.storm.t -= dt;
    if (state.storm.t <= 0) endStorm();
  }
  const I = state.storm ? stormAt(player.x, player.y) : 0, k = state.storm && state.storm.k;
  if (state.storm && I > 0.4 && (stormSpawnCd -= dt) <= 0) { stormSpawnCd = BEAST[STORMS[k].foe].every; stormSpawn(); }
  // ⛈️ lightning: a glowing circle, then the bolt
  if (k === 'E' && I > 0.3 && (stormNext -= dt) <= 0) {
    stormNext = 2.2 + Math.random() * 1.8;
    for (let tries = 0; tries < 8; tries++) {
      const tg = beaverTargets().filter(t => Math.hypot(t.x - player.x, t.y - player.y) < 400);
      const aim = Math.random() < 0.35 && tg.length ? tg[Math.floor(Math.random() * tg.length)] : null;
      const a = Math.random() * 7, r = aim ? Math.random() * 30 : 60 + Math.random() * 340;
      const x = (aim ? aim.x : player.x) + Math.cos(a) * r, y = (aim ? aim.y : player.y) + Math.sin(a) * r;
      if (stormAt(x, y) < 0.3 || inSafeZone(x, y)) continue;
      strikes.push({ x, y, t: 0 }); break;
    }
  }
  for (let i = strikes.length - 1; i >= 0; i--) {
    const s = strikes[i]; s.t += dt;
    if (s.t >= 1 && !s.hit) {
      s.hit = true; flash = 1;
      if (Math.hypot(s.x - player.x, s.y - player.y) < 900) shake = Math.max(shake, 8);
      for (const t of beaverTargets()) if (Math.hypot(t.x - s.x, t.y - s.y) < 50) hurtBeaver(t, 40);
      for (const f of foesNear(s.x, s.y, 50)) hitFoe(f, 60, null);
      const tr = nearbyTrees(s.x, s.y, 60)[0];
      if (tr) igniteTree(tr);
      for (let j = 0; j < 20; j++) { const a = Math.random() * 7, v = 60 + Math.random() * 180; parts.push({ x: s.x, y: s.y - 6, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: 0.4 + Math.random() * 0.3, t: 0, c: j % 2 ? '#fff6b0' : '#9fd8ff', s: 3 }); }
    }
    if (s.t > 1.3) strikes.splice(i, 1);
  }
  // 🔥 burning trees: they burn down (no wood) and can catch the trees next to them
  for (const [key, f] of fires) {
    f.t += dt;
    if (Math.random() < 0.5) parts.push({ x: f.x + (Math.random() - .5) * 26, y: f.y - 20 - Math.random() * 30, vx: (Math.random() - .5) * 20, vy: -60, life: 0.5, t: 0, c: Math.random() < 0.3 ? '#555' : Math.random() < 0.5 ? '#ff8a3d' : '#ffe14d', s: 3 + Math.random() * 3 });
    if (f.t > 2.5 && !f.spread) {
      f.spread = true;
      if (fires.size < 24) for (const n of nearbyTrees(f.x, f.y, CELL * 1.5)) if (!fires.has(n.key) && Math.random() < 0.3) igniteTree(n);
    }
    if ((f.hurtCd = (f.hurtCd || 0) - dt) <= 0) { f.hurtCd = 0.5; for (const t of beaverTargets()) if (Math.hypot(t.x - f.x, t.y - f.y) < 34) hurtBeaver(t, 5); }
    if (f.t >= 5) {
      fires.delete(key);
      if (!state.felled.has(key)) { state.felled.add(key); hp.delete(key); }
      for (let j = 0; j < 14; j++) chip(f.x + (Math.random() - .5) * 30, f.y - Math.random() * 20, j % 2 ? '#333' : '#6b4423');
    }
  }
  // 🌬️ wind: shoves you, empties your pouch, blows trees over
  if (k === 'W') {
    if ((windCd -= dt) <= 0) { windCd = 14 + Math.random() * 8; windTo = windA + (Math.random() - .5) * 2.6; }
    windA += (windTo - windA) * Math.min(1, dt * 0.6);
    const [wx, wy] = windV();
    if (I > 0 && !inSafeZone(player.x, player.y)) {
      moveCollide(player, player.x + wx * 80 * I * dt, player.y + wy * 80 * I * dt, 16);
      if (state.carry > 0) {
        const lose = state.carry * 0.01 * I * dt; state.carry -= lose; leakAcc += lose;
        if (Math.random() < dt * 10) parts.push({ x: player.x, y: player.y - 16, vx: wx * 160 + (Math.random() - .5) * 40, vy: wy * 160 - 40, life: 0.6, t: 0, c: '#b07a3a', s: 3 });
        if (leakAcc >= 1 && now - leakNag > 2) { leakNag = now; floatText(player.x, player.y - 46, `🍂 -${fmt(leakAcc)} blown away`, '#ffb38a', 13); leakAcc = 0; }
      }
    }
    for (const b of buddies) if (b.carry > 0 && !inSafeZone(b.x, b.y)) b.carry -= b.carry * 0.01 * stormAt(b.x, b.y) * dt;
    if (I > 0.3 && (stormNext -= dt) <= 0) {
      stormNext = 2.5 + Math.random() * 2.5;
      const cand = nearbyTrees(player.x, player.y, 340).filter(t => t.t >= 1 && !fires.has(t.key) && !topples.some(o => o.tr.key === t.key) && stormAt(t.x, t.y) > 0.3);
      if (cand.length) { const tr = cand[Math.floor(Math.random() * cand.length)]; topples.push({ tr, t: 0, dir: wx >= 0 ? 1 : -1 }); }
    }
  }
  for (let i = topples.length - 1; i >= 0; i--) {
    const o = topples[i]; o.t += dt;
    if (o.t < 1.2) continue;
    topples.splice(i, 1);
    const tr = o.tr;
    if (state.felled.has(tr.key)) continue;
    state.felled.add(tr.key); hp.delete(tr.key);
    falling.push({ ...tr, dir: o.dir, t0: now, storm: true });
    const L = TYPES[tr.t].r * 2.2;
    for (const t of beaverTargets()) {
      const dx = (t.x - tr.x) * o.dir, dy = t.y - tr.y;
      if (dx > -10 && dx < L && Math.abs(dy) < 30) hurtBeaver(t, 30);
    }
    if (Math.hypot(tr.x - player.x, tr.y - player.y) < 600) shake = Math.max(shake, 5);
  }
  updateBeasts(dt);
  // HUD badge
  let txt = '';
  if (state.storm) {
    const S = STORMS[state.storm.k];
    txt = `${S.ic} ${S.nm} in ${S.where} · ${fmtT(state.storm.t)}${I > 0.05 ? ' · YOU\'RE IN IT' : ''}`;
  } else {
    const left = STORM_EVERY - (state.day % STORM_EVERY);
    if (left <= 2) txt = `🌩️ Storm ${left === 1 ? 'tomorrow' : 'in 2 days'} (hits whichever biome you're in)`;
  }
  if (txt !== stormHud) {
    stormHud = txt;
    const el = document.getElementById('storm');
    el.textContent = txt; el.classList.toggle('hidden', !txt); el.classList.toggle('in', I > 0.05);
  }
}
function igniteTree(t) {
  if (fires.has(t.key) || state.felled.has(t.key)) return;
  fires.set(t.key, { x: t.x, y: t.y, t: 0 });
}
// ---------- storm foes ----------
function hitBeast(e, amt, from) {
  if (e.kind === 'gator' && e.st === 'lurk') return; // underwater: can't be reached
  e.hp -= amt; e.hurt = 0.18; e.taken = (e.taken || 0) + amt;
  if (from && from !== e && e.kind !== 'bear') { const dx = e.x - from.x, dy = e.y - from.y, d = Math.hypot(dx, dy) || 1; e.vx += dx / d * 60; e.vy += dy / d * 60; }
  floatText(e.x, e.y - 34, '-' + fmt(amt), '#ffd0a0', 13);
  for (let i = 0; i < 2; i++) chip(e.x, e.y - 8, e.kind === 'gator' ? '#4f6b3a' : '#6b4a2a');
  if (e.hp > 0) return;
  beasts.splice(beasts.indexOf(e), 1); tally();
  if (e.hold) release(e);
  for (let i = 0; i < 14; i++) chip(e.x + (Math.random() - .5) * 30, e.y - Math.random() * 14, i % 2 ? '#8b5a2b' : '#4a2c14');
  if (e.loot > 0) {
    const back = Math.round(e.loot * 1.5);
    state.wood += back;
    floatText(e.x, e.y - 50, `🦝 caught! +${fmt(back)} 🪵 back to the stash (+50%)`, '#7fffa0', 17);
  } else floatText(e.x, e.y - 46, `${BEAST[e.kind].ic} ${e.kind} down!`, '#fff3a0', 16);
  refreshUI();
}
function release(e) {
  e.hold = null; e.st = 'rest'; e.restT = 3; e.biteCd = BEAST.gator.cd;
}
function updateBeasts(dt) {
  if (!beasts.length) return;
  const targets = beaverTargets();
  for (let i = beasts.length - 1; i >= 0; i--) {
    const e = beasts[i], B = BEAST[e.kind];
    e.biteCd -= dt; e.bite = Math.max(0, e.bite - dt * 4); e.hurt = Math.max(0, e.hurt - dt);
    const pd = Math.hypot(e.x - player.x, e.y - player.y);
    if (pd > 1900) { beasts.splice(i, 1); continue; }
    let tx = e.hx, ty = e.hy, sp = B.sp * 0.5;
    if (e.leaving) { // storm's over: off they go
      if (e.hold) release(e);
      e.alpha -= dt * 0.4;
      if (e.alpha <= 0) { beasts.splice(i, 1); continue; }
      tx = e.x + (e.x - player.x); ty = e.y + (e.y - player.y); sp = B.sp;
    } else if (e.kind === 'gator') {
      // lurks underwater; surfaces only to grab a swimmer, holds on, then rests on the surface (vulnerable)
      if (e.st === 'rest') { e.restT -= dt; sp = 0; if (e.restT <= 0) { e.st = 'lurk'; e.taken = 0; } }
      else if (e.st === 'grab') {
        const t = e.hold, alive = t && (t === player || buddies.includes(t) || vehicles.includes(t));
        e.holdT += dt; sp = 0;
        if (!alive || e.taken >= 60 || e.holdT > (t === player ? 2 : 8) || inSafeZone(e.x, e.y)) { if (alive && e.taken >= 60) floatText(e.x, e.y - 40, '🐊 lets go!', '#fff3a0', 15); release(e); }
        else {
          t.x = e.x + Math.cos(e.a) * 18; t.y = e.y + Math.sin(e.a) * 18;
          if (t !== player && !t.truck) { e.dps = (e.dps || 0) + 6 * dt; if (e.dps >= 3) { hurtBeaver(t, Math.floor(e.dps), e); e.dps -= Math.floor(e.dps); } }
        }
      } else {
        if (!e.target || !targets.includes(e.target) || Math.random() < dt) {
          e.target = null; let best = B.aggro;
          for (const t of targets) { if (t.truck || !isWater(Math.floor(t.x / CELL), Math.floor(t.y / CELL))) continue; /* swimmers only, not vehicles */ const d = Math.hypot(t.x - e.x, t.y - e.y); if (d < best) { best = d; e.target = t; } }
        }
        if (e.target) {
          tx = e.target.x; ty = e.target.y; sp = B.sp;
          if (Math.hypot(tx - e.x, ty - e.y) < 30 && e.biteCd <= 0 && !inSafeZone(tx, ty)) {
            e.st = 'grab'; e.hold = e.target; e.holdT = 0; e.taken = 0; e.bite = 1;
            hurtBeaver(e.target, e.target === player ? B.dmg : 10, e); // you take the full bite; a kit gets ~6s to be rescued
            floatText(e.x, e.y - 44, e.target === player ? '🐊 CHOMP! Got you!' : '🐊 A gator grabbed a kit! Help!', '#ff8a6b', 17);
            shake = Math.max(shake, 5);
          }
        } else { e.walk += dt; tx = e.hx + Math.cos(e.walk * 0.3) * 120; ty = e.hy + Math.sin(e.walk * 0.4) * 120; }
      }
    } else if (e.kind === 'raccoon') {
      // sneak up on the fullest pouch (yours, a worker's) or a dam's stash, grab some wood, run for the trees
      if (e.st === 'flee') {
        tx = e.x + (e.x - player.x); ty = e.y + (e.y - player.y); sp = B.sp;
        if (pd > 1150) { beasts.splice(i, 1); floatText(player.x, player.y - 70, `🦝 A raccoon got away with ${fmt(e.loot)} 🪵`, '#ff8a6b', 15); continue; }
      } else {
        let goal = null, best = B.aggro;
        if (state.carry > 15 && !inSafeZone(player.x, player.y) && pd < best) { best = pd; goal = player; }
        for (const b of buddies) { if (b.carry > 5 && !inSafeZone(b.x, b.y)) { const d = Math.hypot(b.x - e.x, b.y - e.y); if (d < best) { best = d; goal = b; } } }
        const dm = nearestDam(e.x, e.y);
        if (!goal && state.wood > 50 && Math.hypot(dm.x - e.x, dm.y - e.y) < 1500) goal = dm;
        if (goal) {
          sp = B.sp * 0.85;
          if (goal === dm) {
            const a = Math.atan2(e.y - dm.y, e.x - dm.x); tx = dm.x + Math.cos(a) * (dm.r + 10); ty = dm.y + Math.sin(a) * (dm.r + 10);
            if (Math.hypot(tx - e.x, ty - e.y) < 26) { const take = Math.min(600, Math.round(state.wood * 0.03)); state.wood -= take; e.loot = take; e.st = 'flee'; floatText(e.x, e.y - 40, `🦝 Stole ${fmt(take)} 🪵 from the stash!`, '#ff8a6b', 16); refreshUI(); }
          } else {
            tx = goal.x; ty = goal.y;
            if (Math.hypot(tx - e.x, ty - e.y) < 26) {
              if (goal === player) { const take = Math.min(state.carry, Math.max(10, state.carry * 0.3)); state.carry -= take; e.loot = take; }
              else { const take = Math.min(goal.carry, Math.max(5, goal.carry * 0.5)); goal.carry -= take; e.loot = take; }
              e.st = 'flee'; floatText(e.x, e.y - 40, `🦝 Snatched ${fmt(e.loot)} 🪵!`, '#ff8a6b', 16);
            }
          }
        }
      }
    } else { // wolverines and bears hunt beavers, but won't follow them out of the storm
      if (!e.target || !targets.includes(e.target) || Math.random() < dt * 0.5) {
        e.target = null; let best = B.aggro;
        for (const t of targets) { const d = Math.hypot(t.x - e.x, t.y - e.y); if (d < best && stormAt(t.x, t.y) > 0.05) { best = d; e.target = t; } }
      }
      if (e.target) {
        tx = e.target.x; ty = e.target.y; sp = B.sp;
        if (Math.hypot(tx - e.x, ty - e.y) < B.r + 16 && e.biteCd <= 0) {
          e.biteCd = B.cd; e.bite = 1; hurtBeaver(e.target, B.dmg, e);
          if (e.kind === 'bear' && !e.target.truck) { // a swipe that sends you flying
            const t = e.target, dx = t.x - e.x, dy = t.y - e.y, d = Math.hypot(dx, dy) || 1;
            moveCollide(t, t.x + dx / d * 60, t.y + dy / d * 60, 12);
          }
        }
      } else { e.walk += dt * 0.2; tx = e.hx + Math.cos(e.walk + i) * 150; ty = e.hy + Math.sin(e.walk + i) * 150; }
    }
    // move
    const dx = tx - e.x, dy = ty - e.y, d = Math.hypot(dx, dy) || 1, go = d > 6 ? sp : 0;
    e.vx += (dx / d * go - e.vx) * Math.min(1, dt * 5); e.vy += (dy / d * go - e.vy) * Math.min(1, dt * 5);
    const wade = e.kind === 'gator' ? 1 : inWaterAt(e.x, e.y) ? 0.6 : 1;
    const nx = e.x + e.vx * wade * dt, ny = e.y + e.vy * wade * dt;
    if (e.kind === 'gator') { if (isWater(Math.floor(nx / CELL), Math.floor(ny / CELL))) { e.x = nx; e.y = ny; } else { e.vx *= -0.3; e.vy *= -0.3; } }
    else moveCollide(e, nx, ny, B.r);
    if (!e.leaving && e.st !== 'grab') pushOutOfZones(e, B.r + 4);
    e.moving = Math.hypot(e.vx, e.vy) > 8;
    if (e.moving && e.st !== 'grab') { e.a = Math.atan2(e.vy, e.vx); e.walk += dt * Math.hypot(e.vx, e.vy) * 0.08; }
  }
}
function drawBeast(e) {
  ctx.save(); ctx.globalAlpha = Math.max(0, e.alpha);
  ctx.translate(e.x, e.y);
  const B = BEAST[e.kind], st = Math.sin(e.walk) * (e.moving ? 4 : 0);
  if (e.kind === 'gator' && e.st === 'lurk') { // just eyes and a wake
    ctx.rotate(e.a);
    ctx.strokeStyle = 'rgba(220,240,255,0.5)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-34, -12); ctx.lineTo(6, 0); ctx.lineTo(-34, 12); ctx.stroke();
    ctx.fillStyle = '#4f6b3a'; ctx.beginPath(); ctx.ellipse(6, -5, 4, 3, 0, 0, 7); ctx.ellipse(6, 5, 4, 3, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffe14d'; ctx.beginPath(); ctx.arc(7, -5, 1.6, 0, 7); ctx.arc(7, 5, 1.6, 0, 7); ctx.fill();
    ctx.restore(); return;
  }
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.ellipse(0, 6, B.r * 1.9, B.r * 0.7, 0, 0, 7); ctx.fill();
  ctx.translate(0, -5); ctx.rotate(e.a);
  if (e.hurt > 0) ctx.filter = 'brightness(1.8)';
  if (e.kind === 'gator') {
    const jaw = e.st === 'grab' ? 0.35 : e.bite * 0.4;
    ctx.fillStyle = '#3f5a2e';
    ctx.fillRect(-14 + st, -14, 7, 6); ctx.fillRect(-14 - st, 8, 7, 6); ctx.fillRect(8 - st, -14, 7, 6); ctx.fillRect(8 + st, 8, 7, 6);
    ctx.beginPath(); ctx.moveTo(-20, -6); ctx.quadraticCurveTo(-44, Math.sin(e.walk) * 6, -58, 0); ctx.quadraticCurveTo(-44, Math.sin(e.walk) * 6 + 4, -20, 6); ctx.fill();
    ctx.fillStyle = '#4f6b3a'; ctx.beginPath(); ctx.ellipse(-2, 0, 24, 11, 0, 0, 7); ctx.fill();
    ctx.save(); ctx.translate(20, 0);
    ctx.rotate(-jaw); ctx.fillStyle = '#4f6b3a'; ctx.beginPath(); ctx.roundRect(0, -6, 24, 6, 3); ctx.fill(); ctx.restore();
    ctx.save(); ctx.translate(20, 0); ctx.rotate(jaw); ctx.fillStyle = '#5d7a45'; ctx.beginPath(); ctx.roundRect(0, 0, 24, 6, 3); ctx.fill(); ctx.restore();
    ctx.fillStyle = '#2f4422'; for (let k = -3; k <= 2; k++) { ctx.beginPath(); ctx.arc(k * 6, 0, 2, 0, 7); ctx.fill(); }
    ctx.fillStyle = '#ffe14d'; ctx.beginPath(); ctx.arc(20, -6, 2.2, 0, 7); ctx.arc(20, 6, 2.2, 0, 7); ctx.fill();
  } else {
    const look = { wolverine: ['#3a2a1e', '#2a1d14', '#c89a5a', 1], bear: ['#6b4423', '#4a2c14', '#8b5a2b', 1.75], raccoon: ['#8d8d92', '#5d5d62', '#d8d8d8', 0.9] }[e.kind];
    const [body, dark, accent, s] = look;
    ctx.scale(s, s);
    ctx.fillStyle = dark;
    ctx.fillRect(-12 + st, -10, 6, 4); ctx.fillRect(-12 - st, 6, 6, 4); ctx.fillRect(6 - st, -10, 6, 4); ctx.fillRect(6 + st, 6, 6, 4);
    if (e.kind === 'raccoon') { // ringed tail
      for (let k = 0; k < 4; k++) { ctx.fillStyle = k % 2 ? '#3b3b3e' : '#a8a8ad'; ctx.beginPath(); ctx.ellipse(-16 - k * 5, Math.sin(e.walk * 0.5) * 2, 3.5, 4.5, 0, 0, 7); ctx.fill(); }
    } else { ctx.fillStyle = body; ctx.beginPath(); ctx.ellipse(-16, 0, e.kind === 'bear' ? 4 : 8, e.kind === 'bear' ? 3 : 4, 0, 0, 7); ctx.fill(); }
    ctx.fillStyle = body; ctx.beginPath(); ctx.ellipse(0, 0, 15, 10, 0, 0, 7); ctx.fill();
    if (e.kind === 'wolverine') { ctx.fillStyle = accent; ctx.beginPath(); ctx.ellipse(-2, -7, 11, 2, 0, 0, 7); ctx.ellipse(-2, 7, 11, 2, 0, 0, 7); ctx.fill(); }
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(15 + e.bite * 4, 0, 8, 0, 7); ctx.fill();
    ctx.fillStyle = dark; ctx.beginPath(); ctx.arc(12, -7, 3, 0, 7); ctx.arc(12, 7, 3, 0, 7); ctx.fill();
    if (e.kind === 'raccoon') { ctx.fillStyle = '#222'; ctx.fillRect(15, -6, 5, 12); ctx.fillStyle = '#eee'; ctx.beginPath(); ctx.arc(22, 0, 3, 0, 7); ctx.fill(); }
    else { ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(22 + e.bite * 4, 0, 3.5, 0, 7); ctx.fill(); }
    ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(24 + e.bite * 4, 0, 1.6, 0, 7); ctx.fill();
    if (e.kind === 'raccoon' && e.loot > 0) { ctx.fillStyle = '#c2a06a'; ctx.beginPath(); ctx.arc(-4, 0, 7, 0, 7); ctx.fill(); ctx.fillStyle = '#8b5a2b'; ctx.fillRect(-8, -2, 8, 3); }
  }
  ctx.filter = 'none';
  ctx.restore();
  if (e.hp < B.hp) {
    const w = Math.max(30, B.r * 2.4), y = e.y - B.r * 1.4 - 22;
    ctx.fillStyle = '#0008'; ctx.fillRect(e.x - w / 2, y, w, 4);
    ctx.fillStyle = '#ffb347'; ctx.fillRect(e.x - w / 2, y, w * Math.max(0, e.hp) / B.hp, 4);
  }
  if (e.kind === 'raccoon' && e.loot > 0) {
    ctx.font = '900 11px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3; ctx.strokeStyle = '#3b2412';
    const l = `🪵${fmt(e.loot)}`; ctx.strokeText(l, e.x, e.y - 30); ctx.fillStyle = '#ffd98a'; ctx.fillText(l, e.x, e.y - 30);
  }
}
// world-space storm marks: ice and floods on the ground, lightning circles, fires, toppling-tree warnings
function drawStormGround(c0x, c1x, c0y, c1y) {
  if (!state.storm) return;
  const k = state.storm.k;
  if (k === 'N' || k === 'S') for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    if (k === 'N') {
      if (!isWater(cx, cy) || !frozenAt(cx, cy)) continue;
      ctx.fillStyle = `rgba(226,240,250,${0.85 * Math.min(1, stormCell(cx, cy) * 1.5)})`;
      ctx.fillRect(cx * CELL - 0.5, cy * CELL - 0.5, CELL + 1, CELL + 1);
      if (hash(cx, cy, 71) < 0.3) { ctx.strokeStyle = 'rgba(150,180,200,0.6)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(cx * CELL + 10, cy * CELL + 14); ctx.lineTo(cx * CELL + 30, cy * CELL + 30); ctx.lineTo(cx * CELL + 44, cy * CELL + 26); ctx.stroke(); }
    } else if (floodAt(cx, cy) && Math.abs(cx - Math.round(riverXf(cy))) > 1) {
      ctx.fillStyle = 'rgba(80,130,150,0.85)';
      ctx.beginPath(); ctx.roundRect(cx * CELL - 4, cy * CELL - 4, CELL + 8, CELL + 8, 16); ctx.fill();
    }
  }
}
function drawStormFx() {
  for (const s of strikes) {
    if (s.t < 1) {
      const k = s.t;
      ctx.fillStyle = `rgba(255,240,140,${0.12 + k * 0.25})`; ctx.strokeStyle = `rgba(255,250,200,${0.5 + k * 0.5})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(s.x, s.y, 50, 0, 7); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(s.x, s.y, 50 * (1 - k), 0, 7); ctx.stroke();
    } else { // the bolt
      const a = 1 - (s.t - 1) / 0.3;
      ctx.strokeStyle = `rgba(255,255,230,${a})`; ctx.lineWidth = 5; ctx.beginPath();
      let x = s.x + (hash(s.x | 0, s.y | 0, 1) - 0.5) * 80, y = s.y - 700; ctx.moveTo(x, y);
      for (let j = 1; j <= 10; j++) { x = s.x + (j < 10 ? (hash(j, s.x | 0, 2) - 0.5) * 60 : 0); y = s.y - 700 + j * 70; ctx.lineTo(x, y); }
      ctx.stroke(); ctx.lineWidth = 2; ctx.strokeStyle = `rgba(160,210,255,${a})`; ctx.stroke();
    }
  }
  for (const [, f] of fires) {
    const fl = 0.8 + Math.sin(now * 20 + f.x) * 0.2;
    ctx.fillStyle = 'rgba(255,120,30,0.35)'; ctx.beginPath(); ctx.arc(f.x, f.y - 30, 34 * fl, 0, 7); ctx.fill();
    ctx.fillStyle = '#ff8a3d'; ctx.beginPath(); ctx.ellipse(f.x, f.y - 34, 14 * fl, 26 * fl, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffe14d'; ctx.beginPath(); ctx.ellipse(f.x, f.y - 26, 7 * fl, 14 * fl, 0, 0, 7); ctx.fill();
  }
  for (const o of topples) { // the shadow of where it'll land
    const L = TYPES[o.tr.t].r * 2.2, p = Math.min(1, o.t / 1.2);
    ctx.fillStyle = `rgba(120,20,10,${0.15 + p * 0.3})`; ctx.strokeStyle = `rgba(255,120,90,${0.5 + p * 0.5})`; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(o.dir > 0 ? o.tr.x - 10 : o.tr.x - L, o.tr.y - 30, L + 10, 60, 14); ctx.fill(); ctx.stroke();
    // the tree sways
    const sw = Math.sin(now * 18) * 3 * p;
    ctx.fillStyle = '#fff3dc'; ctx.font = '900 12px Trebuchet MS, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('⚠️', o.tr.x + sw, o.tr.y - TYPES[o.tr.t].r * 2 - 6);
  }
}
// screen-space weather: snow, rain, fog and leaves, thickest where the storm is
let stormFade = 0;
function drawStormSky() {
  const I = state.storm ? stormAt(player.x, player.y) : 0;
  stormFade += (I - stormFade) * 0.05;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (flash > 0 && stormIs('E')) { ctx.fillStyle = `rgba(255,255,240,${flash * 0.35 * Math.max(0.3, stormFade)})`; ctx.fillRect(0, 0, W, H); }
  const f = stormFade;
  if (f < 0.02 || !state.storm) return;
  const k = state.storm.k, R = Math.min(W, H);
  if (k === 'N' || k === 'S') { // white-out / fog: you only see what's close
    const col = k === 'N' ? '235,242,250' : '150,165,150';
    const g = ctx.createRadialGradient(W / 2, H / 2, R * (k === 'N' ? 0.28 : 0.2), W / 2, H / 2, R * 0.75);
    g.addColorStop(0, `rgba(${col},0)`); g.addColorStop(1, `rgba(${col},${(k === 'N' ? 0.85 : 0.93) * f})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  if (k === 'E') { ctx.fillStyle = `rgba(20,24,45,${0.3 * f})`; ctx.fillRect(0, 0, W, H); }
  const n = Math.round((k === 'S' ? 0 : 140) * f);
  const [wx, wy] = windV();
  for (let i = 0; i < n; i++) {
    const h1 = hash(i, 1, 301), h2 = hash(i, 2, 302), h3 = hash(i, 3, 303);
    if (k === 'N') { // snowflakes drifting down
      const x = ((h1 * W + now * (30 + h3 * 40) + Math.sin(now + i) * 20) % W + W) % W, y = ((h2 * H + now * (60 + h3 * 80)) % H + H) % H;
      ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.beginPath(); ctx.arc(x, y, 1.5 + h3 * 2.5, 0, 7); ctx.fill();
    } else if (k === 'E') { // rain streaks
      const x = ((h1 * W - now * 120) % W + W) % W, y = ((h2 * H + now * (700 + h3 * 300)) % H + H) % H;
      ctx.strokeStyle = 'rgba(170,200,255,0.45)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 5, y + 16); ctx.stroke();
    } else if (k === 'W') { // leaves flying with the wind
      const sp = 260 + h3 * 200, x = ((h1 * W + now * sp * wx) % W + W) % W, y = ((h2 * H + now * sp * wy + Math.sin(now * 3 + i) * 10) % H + H) % H;
      ctx.save(); ctx.translate(x, y); ctx.rotate(now * 6 + i);
      ctx.fillStyle = AUTUMN[i % AUTUMN.length][0]; ctx.beginPath(); ctx.ellipse(0, 0, 5, 2.5, 0, 0, 7); ctx.fill(); ctx.restore();
    }
  }
  if (k === 'W') { // a wind arrow so you know which way it's pushing
    ctx.save(); ctx.translate(W / 2, 196); ctx.rotate(windA); ctx.globalAlpha = 0.5 * f;
    ctx.fillStyle = '#fff3dc'; ctx.beginPath(); ctx.moveTo(26, 0); ctx.lineTo(4, -12); ctx.lineTo(4, -5); ctx.lineTo(-24, -5); ctx.lineTo(-24, 5); ctx.lineTo(4, 5); ctx.lineTo(4, 12); ctx.fill();
    ctx.restore();
  }
}

// ---------- treasure chests (warrior gear) ----------
// One chest per gear item, at a fixed spot GEAR[i].d cells from home, spread around the compass.
const chests = [];
function placeChests() {
  GEAR.forEach((g, i) => {
    const ang = i * 2.39996 + hash(i, 3, 977) * 0.6; // golden-angle spread so they're all over the map
    let best = null;
    for (let k = 0; k < 400 && !best; k++) {
      const rr = g.d + (k % 20) * 0.6 - 6, a = ang + Math.floor(k / 20) * 0.05 * (k % 2 ? 1 : -1);
      const cx = Math.round(Math.cos(a) * rr), cy = Math.round(Math.sin(a) * rr);
      if (Math.abs(cx - riverXf(cy)) < 5) continue;
      let ok = true;
      for (let oy = -1; oy <= 1 && ok; oy++) for (let ox = -1; ox <= 1 && ok; ox++) if (rawTerrain(cx + ox, cy + oy) === T_CLIFF || isWater(cx + ox, cy + oy)) ok = false;
      if (ok) best = { cx, cy };
    }
    best = best || { cx: Math.round(Math.cos(ang) * g.d), cy: Math.round(Math.sin(ang) * g.d) };
    chests.push({ i, cx: best.cx, cy: best.cy, x: (best.cx + 0.5) * CELL, y: (best.cy + 0.5) * CELL, guarded: false });
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) chestClear.add((best.cx + ox) + ',' + (best.cy + oy));
  });
}
placeChests();
// saves from before slots: wear the best-levelled armor and weapon you've found; drop anything invalid
for (const slot of ['armor', 'weapon']) {
  const cur = state.equip[slot];
  if (!(cur >= 0 && GEAR[cur] && GEAR[cur].slot === slot && state.gear[cur] > 0)) {
    let best = -1; GEAR.forEach((g, i) => { if (g.slot === slot && state.gear[i] > 0 && (best < 0 || state.gear[i] > state.gear[best])) best = i; });
    state.equip[slot] = best;
  }
}
const chestOpen = c => state.gear[c.i] > 0;
function updateChests() {
  for (const c of chests) {
    if (chestOpen(c)) continue;
    const pd = Math.hypot(c.x - player.x, c.y - player.y);
    // guards rise when you come near (again, if you left and came back)
    const alive = zombies.some(z => z.guard === c.i);
    if (pd < 750 && !alive && !c.guarded) {
      c.guarded = true;
      const n = 4 + c.i * 2; // 4 at the nearest chest, 22 at the farthest
      for (let k = 0; k < n; k++) {
        const a = k / n * Math.PI * 2, rr = 70 + Math.random() * 90;
        spawnZombie(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr, { guard: c.i });
      }
      floatText(player.x, player.y - 100, `🧟 Treasure guards are rising! (${n})`, '#b6e388', 20);
    }
    if (pd > 1700) c.guarded = false;
    if (pd < 44) openChest(c);
  }
}
function openChest(c) {
  const g = GEAR[c.i];
  state.gear[c.i] = 1;
  const slotFree = state.equip[g.slot] < 0;
  if (slotFree) state.equip[g.slot] = c.i;
  for (let k = 0; k < 40; k++) { const a = Math.random() * 7, v = 60 + Math.random() * 200; parts.push({ x: c.x, y: c.y - 14, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120, life: 0.9 + Math.random() * 0.6, t: 0, c: k % 3 ? '#ffd23f' : '#fff3a0', s: 3 + Math.random() * 3 }); }
  floatText(c.x, c.y - 70, `${g.ic} FOUND: ${g.nm.toUpperCase()}!`, '#ffd23f', 26);
  floatText(c.x, c.y - 44, slotFree ? `Equipped! ${g.ds(1)}` : `New ${g.slot}: equip it in the ⚔️ Gear menu`, '#fff3dc', 15);
  shake = Math.max(shake, 8);
  refreshUI(); save();
}

// ---------- wild females ----------
// WILD_N females wait out in the woods at a time, around a random dam: some close, some far (the far
// limit grows slowly with every litter). Touch one and she follows you; lead up to FOLLOW_MAX at
// once. Inside any dam ring each takes her own nest spot and they're pregnant at the same time
// (as long as there's fish for all their kits). After GESTATION each has 2 kits and wanders off.
const WILD_N = 5, FOLLOW_MAX = 3;
const leavers = [];
const byState = st => state.females.filter(f => f.st === st);
function spawnMate() {
  const dams = allDams(), home = dams[Math.floor(Math.random() * dams.length)];
  const far = Math.min(60, 22 + state.mates * 2);
  for (let i = 0; i < 60; i++) {
    const a = Math.random() * Math.PI * 2, r = (14 + Math.random() * (far - 14)) * CELL;
    const x = home.x + Math.cos(a) * r, y = home.y + Math.sin(a) * r, cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    if (isCliff(cx, cy) || isWater(cx, cy) || treeAt(cx, cy) || inSafeZone(x, y)) continue;
    if (state.females.some(f => Math.hypot(f.x - x, f.y - y) < CELL * 8)) continue; // spread out
    state.females.push({ st: 'wild', x, y, t: 0 });
    return;
  }
}
const famRoom = () => popCap() - famSize();
// nests are served in order: each one needs fish for her own 2 kits on top of the ones ahead of her
function nestHasRoom(m) {
  const ahead = byState('nest').indexOf(m);
  return famRoom() - 2 * Math.max(0, ahead) >= 2;
}
function updateMate(dt) {
  let wild = byState('wild').length;
  while (wild++ < WILD_N) spawnMate();
  let lead = player, k = 0;
  for (const m of state.females.slice()) {
    m.a = m.a || 0; m.walk = m.walk || 0; m.chomp = 0; m.moving = false; m.bow = true;
    m.heart = Math.max(0, (m.heart || 0) - dt);
    const pd = Math.hypot(player.x - m.x, player.y - m.y);
    if (m.st === 'wild') {
      m.a += Math.sin(now * 0.7 + m.x) * dt * 0.6;
      if (pd < 70) {
        if (byState('follow').length >= FOLLOW_MAX) {
          if (now - (m.nag || -9) > 3) { m.nag = now; floatText(m.x, m.y - 40, `💕 You can lead ${FOLLOW_MAX} at once`, '#ff9ecf', 14); }
        } else {
          m.st = 'follow'; m.heart = 2;
          const n = byState('follow').length;
          floatText(m.x, m.y - 44, n > 1 ? `💕 She likes you too! (${n}/${FOLLOW_MAX})` : '💕 She likes you! Lead her home', '#ff9ecf', 17);
          refreshUI(); save();
        }
      }
    } else if (m.st === 'follow') {
      // a little line behind you, each following the one ahead
      if (pd > 700) { m.x = player.x - Math.cos(player.a) * (50 + k * 36); m.y = player.y - Math.sin(player.a) * (50 + k * 36); }
      const la = lead === player ? player.a : Math.atan2(lead.y - m.y, lead.x - m.x);
      const gap = lead === player ? 42 : 34;
      const tx = lead.x - Math.cos(la) * gap, ty = lead.y - Math.sin(la) * gap;
      const dx = tx - m.x, dy = ty - m.y, d = Math.hypot(dx, dy);
      if (d > 10) {
        const sp = Math.min(d / dt, 160 * Math.pow(1.08, state.lv.speed) * (d > 120 ? 1.3 : 1) * swim(m.x, m.y));
        m.a = Math.atan2(dy, dx); moveCollide(m, m.x + dx / d * sp * dt, m.y + dy / d * sp * dt, 12);
        m.moving = true; m.walk += dt * sp * 0.08;
      }
      lead = m; k++;
      const home = damAt(m.x, m.y);
      if (home && Math.hypot(m.x - home.x, m.y - home.y) < home.r - 10) {
        // her own nest spot: fan the nests out in an arc beside the dam
        const taken = byState('nest').filter(o => Math.hypot(o.nx - home.x, o.ny - home.y) < home.r + 60).length;
        const ang = -0.5 + taken * 0.55;
        m.st = 'nest'; m.t = 0; m.nx = home.x + Math.cos(ang) * 92; m.ny = home.y + 30 + Math.sin(ang) * 40;
        floatText(home.x, home.y - 60 - taken * 22, taken ? `🪺 Nest #${taken + 1}! More kits on the way` : '🪺 She\'s nesting! Kits in a day', '#ff9ecf', 20);
        refreshUI(); save();
      }
    } else if (m.st === 'nest') {
      if (m.nx === undefined) { const nd = nearestDam(m.x, m.y); const ang = -0.5 + byState('nest').indexOf(m) * 0.55; m.nx = nd.x + Math.cos(ang) * 92; m.ny = nd.y + 30 + Math.sin(ang) * 40; }
      const hx = m.nx, hy = m.ny, dx = hx - m.x, dy = hy - m.y, d = Math.hypot(dx, dy);
      if (d > 4) { const sp = Math.min(d / dt, 120); m.a = Math.atan2(dy, dx); m.x += dx / d * sp * dt; m.y += dy / d * sp * dt; m.moving = true; m.walk += dt * 10; }
      if (nestHasRoom(m)) m.t += dt;
      else if (now - (m.nag || -9) > 8 && pd < 400) { m.nag = now; floatText(m.x, m.y - 40, '🐟 Not enough fish! Grow the dam', '#7fd3ff', 15); }
      if (m.t >= GESTATION) birth(m);
    }
  }
}
function birth(m) {
  for (let i = 0; i < 2; i++) { newKit('idle', m.x + (i ? 16 : -16), m.y + 10); state.fam.idle++; }
  state.mates++;
  floatText(m.x, m.y - 50, '🍼 2 KITS BORN!', '#ffe08a', 24);
  floatText(m.x, m.y - 26, 'give them jobs in the Family panel', '#fff3dc', 14);
  for (let i = 0; i < 16; i++) chip(m.x + (Math.random() - .5) * 30, m.y - 10, i % 2 ? '#ff9ecf' : '#ffe08a');
  shake = Math.max(shake, 4);
  leavers.push({ x: m.x, y: m.y, a: Math.random() * 7, walk: 0, moving: true, chomp: 0, bow: true, t: 0 });
  state.females.splice(state.females.indexOf(m), 1);
  refreshUI(); save();
}
function updateLeavers(dt) {
  for (let i = leavers.length - 1; i >= 0; i--) {
    const l = leavers[i]; l.t += dt;
    const nd = nearestDam(l.x, l.y), ang = Math.atan2(l.y - nd.y, l.x - nd.x); l.a = ang;
    l.x += Math.cos(ang) * 130 * dt; l.y += Math.sin(ang) * 130 * dt; l.walk += dt * 10;
    if (l.t > 4) leavers.splice(i, 1);
  }
}

function updateWolves(dt) {
  const targets = beaverTargets();
  const zone = damZone();
  for (let i = wolves.length - 1; i >= 0; i--) {
    const w = wolves[i];
    w.biteCd -= dt; w.lungeCd -= dt; w.lungeT -= dt; w.bite = Math.max(0, w.bite - dt * 4); w.hurt = Math.max(0, (w.hurt || 0) - dt);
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
        const pd = nearestDam(player.x, player.y);
        const ox = pd.x + Math.cos(w.orbit) * (pd.r + 90), oy = pd.y + Math.sin(w.orbit) * (pd.r + 90);
        const nearDam = Math.hypot(player.x - pd.x, player.y - pd.y) < pd.r + 600;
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
    const wade = inWaterAt(w.x, w.y) ? WOLF_WADE : 1;
    moveCollide(w, w.x + w.vx * wade * dt, w.y + w.vy * wade * dt, 12);
    // wolves won't set foot in the dam's safe zone
    if (!w.leaving) pushOutOfZones(w, 14);
    if (Math.hypot(w.vx, w.vy) > 10) { w.a = Math.atan2(w.vy, w.vx); w.walk += dt * Math.hypot(w.vx, w.vy) * 0.07; }
    // wolves that fall far behind catch up from off-screen
    if (!w.leaving && Math.hypot(w.x - player.x, w.y - player.y) > 1400) {
      const a = Math.random() * 7; w.x = player.x + Math.cos(a) * 700; w.y = player.y + Math.sin(a) * 700;
    }
  }
}

// `by` is the worker kit that felled it (its own pouch), or undefined for the player
function fell(t, dir, chained, by, quiet) {
  if (state.felled.has(t.key)) return;
  state.felled.add(t.key);
  if (hasNest(t)) popNest(t);
  hp.delete(t.key);
  const T = TYPES[t.t];
  if (by && !buddies.includes(by)) by = undefined; // died meanwhile: the wood goes to you
  const room = by ? Math.max(0, kitCap(state.lv.kcarry) - by.carry) : Math.max(0, cap() - state.carry);
  const gain = Math.min(room, T.wood), spilled = T.wood - gain;
  if (by) by.carry += gain; else state.carry += gain;
  state.felledCount++;
  woodWindow.push([now, T.wood]);
  falling.push({ ...t, dir, t0: now, chained, by });
  if (quiet) { shake = Math.max(shake, 3); return; } // the Earth Mover sums up its wood itself
  floatText(t.x, t.y - T.r * 2, '+' + fmt(Math.max(1, gain)) + (by ? ' 🧺' : ' 🎒'), chained ? '#ffb347' : by ? '#ffe0b0' : '#fff3a0', (by ? 13 : 16) + t.t * 3);
  if (spilled > 0.5) floatText(t.x, t.y - T.r * 2 + 22, fmt(spilled) + ' dropped', '#ff8a6b', 13);
  shake = Math.max(shake, 2 + t.t * 1.5);
}

function onFallLanded(f) {
  const T = TYPES[f.t];
  for (let i = 0; i < 8 + f.t * 4; i++) chip(f.x + f.dir * T.r * 1.6 * Math.random(), f.y - Math.random() * 10, i % 2 ? '#8b5a2b' : f.t === 2 ? '#e9e4d6' : '#5fa04a');
  if (f.storm) return; // blown over by the wind: no TIMBER chain, no wood
  // TIMBER! domino
  if (Math.random() < state.lv.timber * 0.06) {
    const cand = nearbyTrees(f.x + f.dir * CELL, f.y, CELL * 0.9).filter(t => t.t <= f.t + 1);
    if (cand.length) {
      fell(cand[0], f.dir, true, f.by);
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
  cliffPush(e, rad);
  const near = nearbyTrees(e.x, e.y, rad + 20);
  for (const t of near) {
    const tr = TYPES[t.t].r * 0.4 + rad;
    const dx = e.x - t.x, dy = e.y - t.y, d = Math.hypot(dx, dy);
    if (d < tr && d > 0.001) { e.x = t.x + dx / d * tr; e.y = t.y + dy / d * tr; }
  }
  cliffPush(e, rad);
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
  const ml = Math.hypot(mx, my), mover = riding();
  player.moving = ml > 0;
  if (mover) updateMover(mover, ml ? mx / ml : 0, ml ? my / ml : 0, dt);
  else if (ml > 0) {
    mx /= ml; my /= ml;
    const inWater = inWaterAt(player.x, player.y);
    const sp = 170 * Math.pow(1.08, state.lv.speed) * (inWater ? SWIM : stormSlow(player.x, player.y)) * weightMult();
    if (inWater && Math.random() < dt * 14) parts.push({ x: player.x - mx * 18 + (Math.random() - .5) * 14, y: player.y - my * 18 + 4, vx: -mx * 40 + (Math.random() - .5) * 30, vy: -my * 40 - 30, life: 0.4, t: 0, c: 'rgba(220,240,255,0.8)', s: 3 }); // wake
    moveCollide(player, player.x + mx * sp * dt, player.y + my * sp * dt, 16);
    player.a = Math.atan2(my, mx);
    player.walk += dt * sp * 0.08;
  }
  state.px = player.x; state.py = player.y;

  // drop wood at the dam
  const dropAt = state.carry > 0 && damAt(player.x, player.y);
  if (dropAt) {
    const paid = state.carry * damMult(dropAt.lv);
    state.wood += paid; state.total += paid;
    floatText(dropAt.x, dropAt.y - 40, '+' + fmt(Math.max(1, paid)) + ' 🪵 STASHED', '#7fffa0', 22);
    if (dropAt.lv > 0) floatText(dropAt.x, dropAt.y - 16, `(dam bonus ×${damMult(dropAt.lv).toFixed(2)})`, '#bfefff', 13);
    for (let i = 0; i < Math.min(40, 6 + state.carry / 3); i++) chip(dropAt.x + (Math.random() - .5) * 60, dropAt.y - Math.random() * 20, i % 2 ? '#8b5a2b' : '#e1b77e');
    state.carry = 0; depositT = now; shake = Math.max(shake, 4);
  }

  // healing: fast at the dam, slow trickle elsewhere once you've been left alone a bit
  const atDam = inSafeZone(player.x, player.y);
  if (player.hp < MAX_HP) {
    const rate = atDam ? 40 * (stormIs('S') ? 1 - 0.5 * stormAt(player.x, player.y) : 1) : now - hurtT > 4 ? 2 : 0; // the flood halves dam healing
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
    const sp = w.sp * Math.pow(1.03, state.lv.speed);
    w.vx += (dx / d * sp - w.vx) * Math.min(1, dt * 3);
    w.vy += (dy / d * sp - w.vy) * Math.min(1, dt * 3);
    w.x += w.vx * dt + Math.sin(w.ph * 2.3) * 0.8; w.y += w.vy * dt + Math.cos(w.ph * 1.9) * 0.8;
    // wasps can't get into the dam's safe zone either: they buzz around its edge
    pushOutOfZones(w, 10);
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
  if (mover) player.chompT = 0.3; // in the cab: the machine does the chewing
  if (player.chompT <= 0 && isFull()) {
    player.chompT = 0.3;
    if (now - fullNag > 2.5 && nearbyTrees(player.x, player.y, 60).length) {
      fullNag = now; floatText(player.x, player.y - 40, 'ARMS FULL! → DAM', '#ff8a6b', 16);
    }
  }
  if (player.chompT <= 0) {
    const reach = 46 + state.lv.jaw * 5;
    const near = nearbyTrees(player.x, player.y, reach).slice(0, 1 + state.lv.jaw);
    if (near.length) {
      player.chompT = 0.22;
      player.chomp = 1;
      if (!player.moving) player.a = Math.atan2(near[0].y - player.y, near[0].x - player.x);
      for (const t of near) damage(t, dmg(state.lv.teeth), player.x);
    }
  }

  // family: kits rest at home, workers chomp, warriors fight
  for (const b of buddies) {
    if (b.carry > 0) {
      const dd = damAt(b.x, b.y);
      if (dd) {
        const paid = b.carry * damMult(dd.lv);
        state.wood += paid; state.total += paid; b.carry = 0;
        floatText(b.x, b.y - 36, '+' + fmt(Math.max(1, paid)) + ' 🪵', '#7fffa0', 15);
        for (let i = 0; i < 6; i++) chip(b.x + (Math.random() - .5) * 20, b.y - 6, i % 2 ? '#8b5a2b' : '#e1b77e');
      }
    }
    b.logs = !(b.carry > 0) ? 0 : Math.max(1, Math.ceil(Math.min(1, b.carry / kitCap(state.lv.kcarry)) * 4));
    if (isVehJob(b.job)) continue; // they ride in their vehicle (updateTrucks moves them)
    const MX = maxHpOf(b);
    b.chomp = Math.max(0, b.chomp - dt * 5); b.jab = Math.max(0, b.jab - dt * 4); b.jabCd -= dt;
    if (inSafeZone(b.x, b.y)) b.hp = Math.min(MX, b.hp + 25 * (stormIs('S') ? 1 - 0.5 * stormAt(b.x, b.y) : 1) * dt);
    mossHeal(b, dt);
    if (b.down && b.hp >= MX) { b.down = false; b.target = null; }
    if (b.down || state.buddyMode === 'sleep' || b.job === 'idle') {
      // go home to the dam: wounded kits until fully healed, sleeping/unassigned ones until given work
      const idx = buddies.indexOf(b), ang = idx * 2.4 + 0.6, rr = 20 + (idx % 4) * 13;
      const hd = nearestDam(b.x, b.y);
      const hx = hd.x + Math.cos(ang) * rr * 1.4, hy = hd.y + 8 + Math.sin(ang) * rr * 0.6;
      b.target = null;
      kitWalk(b, hx, hy, b.down ? 140 : 190, dt);
      continue;
    }
    if (b.job === 'warrior') { warriorAI(b, dt); continue; }
    const fromP = Math.hypot(b.x - player.x, b.y - player.y);
    const kcap = kitCap(state.lv.kcarry), load = Math.min(1, (b.carry || 0) / kcap);
    const heavy = 1 - 0.3 * Math.pow(load, 1.3); // full pouch: -30% speed
    // full pouch: waddle to the nearest dam on its own and stash it (deposit happens in kitDeposit)
    if (b.carry >= kcap - 0.001 || (b.hauling && b.carry > 0)) {
      if (!b.hauling) { b.hauling = true; b.target = null; floatText(b.x, b.y - 34, '🧺 full! hauling home', '#ffe0b0', 12); }
      const hd = nearestDam(b.x, b.y);
      kitWalk(b, hd.x, hd.y, 150 * Math.pow(1.05, state.lv.speed) * heavy, dt, 0);
      continue;
    }
    b.hauling = false;
    // far behind (you fainted, or ran off): catch up fast instead of teleporting, so hauls take real time
    if (fromP > 2400) { b.x = player.x + (Math.random() - .5) * 200; b.y = player.y + (Math.random() - .5) * 200; b.target = null; }
    if (b.target && state.felled.has(b.target.key)) b.target = null;
    if (!b.target) {
      if (b.skip && b.skip.size > 40) b.skip.clear();
      const opts = nearbyTrees(player.x, player.y, 320).filter(t => !(b.skip && b.skip.has(t.key)) && !buddies.some(o => o !== b && o.job === 'worker' && o.target && o.target.key === t.key));
      if (opts.length) {
        opts.sort((p, q) => Math.hypot(p.x - b.x, p.y - b.y) - Math.hypot(q.x - b.x, q.y - b.y));
        b.target = opts[Math.floor(Math.random() * Math.min(3, opts.length))];
      }
    }
    b.moving = false;
    if (b.target) {
      const d = Math.hypot(b.target.x - b.x, b.target.y - b.y);
      const want = TYPES[b.target.t].r * 0.4 + 18;
      if (d <= want) b.a = Math.atan2(b.target.y - b.y, b.target.x - b.x);
      if (d > want) {
        const sp = 150 * Math.pow(1.05, state.lv.speed) * (fromP > 350 ? 1.8 : 1) * heavy;
        if (!kitWalk(b, b.target.x, b.target.y, sp, dt, want)) { (b.skip || (b.skip = new Set())).add(b.target.key); b.target = null; } // walled in by cliffs
        // still stuck (path too long, squeezed by other kits)? give up on that tree
        b.stuck = (b.stuck || 0) + dt;
        if (b.stuck > 2.5) { if (b.target && Math.hypot(b.x - (b.sx || 0), b.y - (b.sy || 0)) < 25) { (b.skip || (b.skip = new Set())).add(b.target.key); b.target = null; } b.stuck = 0; b.sx = b.x; b.sy = b.y; }
      } else {
        b.chompT -= dt;
        if (b.chompT <= 0) { b.chompT = 0.45; b.chomp = 1; damage(b.target, kitDmg(state.lv.kteeth), b.x, b); }
      }
    } else if (fromP > 90) {
      kitWalk(b, player.x, player.y, 160 * (fromP > 350 ? 1.8 : 1) * heavy, dt, 90);
    }
  }

  updateTrucks(dt);
  updateCycle(dt);
  updateWolves(dt);
  updateZombies(dt);
  updateGearFx(dt);
  updateWarFx(dt);
  updateMoverSmoke(dt);
  updateChests();
  updateEagles(dt);
  updateHunters(dt);
  updateMate(dt);
  updateNurseries(dt);
  updateStorm(dt);
  updateDigging();
  updateLeavers(dt);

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
  const T = t.cx !== undefined ? treeLook(t) : TYPES[t.t], r = T.r;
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
      if (T.snow) { // snow caps on each tier
        const sh = r * 1.1 * 0.42, tipY = yy - r * 0.9, sw = w * 0.42;
        ctx.fillStyle = '#f4f8fb';
        ctx.beginPath(); ctx.moveTo(0, tipY); ctx.lineTo(sw, tipY + sh); ctx.lineTo(sw * 0.3, tipY + sh * 0.8); ctx.lineTo(-sw * 0.2, tipY + sh * 1.05); ctx.lineTo(-sw, tipY + sh); ctx.closePath(); ctx.fill();
      }
    }
  } else if (T.shape === 'willow') {
    const cy0 = -th - r * 0.45;
    ctx.fillStyle = T.dark;
    ctx.beginPath(); ctx.ellipse(0, cy0 + r * 0.1, r * 1.05, r * 0.62, 0, 0, 7); ctx.fill();
    ctx.fillStyle = T.leaf;
    ctx.beginPath(); ctx.ellipse(0, cy0 - r * 0.12, r * 0.8, r * 0.5, 0, 0, 7); ctx.fill();
    // drooping strands
    ctx.strokeStyle = T.leaf; ctx.lineWidth = 2; ctx.lineCap = 'round';
    const sway = Math.sin(now * 1.3 + x * 0.01) * 2;
    ctx.beginPath();
    for (let i = 0; i < 7; i++) {
      const sx = -r * 0.95 + (i / 6) * r * 1.9, sy = cy0 + r * 0.1 + Math.sqrt(Math.max(0, 1 - (sx / (r * 1.05)) ** 2)) * r * 0.55;
      ctx.moveTo(sx, sy - 4); ctx.quadraticCurveTo(sx + sway * 0.5, sy + r * 0.3, sx + sway, sy + r * 0.55);
    }
    ctx.stroke();
  } else {
    const cy0 = -th - r * 0.55;
    ctx.fillStyle = T.dark;
    ctx.beginPath(); ctx.arc(-r * 0.45, cy0 + r * 0.2, r * 0.65, 0, 7); ctx.arc(r * 0.45, cy0 + r * 0.2, r * 0.65, 0, 7); ctx.fill();
    ctx.fillStyle = T.leaf;
    ctx.beginPath(); ctx.arc(0, cy0 - r * 0.1, r * 0.75, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath(); ctx.arc(-r * 0.25, cy0 - r * 0.35, r * 0.3, 0, 7); ctx.fill();
    if (T.snow) { ctx.fillStyle = '#f4f8fb'; ctx.beginPath(); ctx.ellipse(0, cy0 - r * 0.6, r * 0.55, r * 0.22, 0, 0, 7); ctx.fill(); }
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

const ROCK = ['#8d8a83', '#9a968e', '#85827c', '#a09c93'];
function drawCliff(cx, cy) {
  const x = cx * CELL, y = cy * CELL, H = 16; // top face is raised H px; the front face shows below
  const n = isCliff(cx, cy - 1), sB = isCliff(cx, cy + 1), w = isCliff(cx - 1, cy), e = isCliff(cx + 1, cy);
  const inset = 5, l = w ? 0 : inset, r = e ? 0 : inset, t = n ? 0 : inset;
  // front (south) face where the cliff drops off
  if (!sB) {
    ctx.fillStyle = '#5f5b55';
    ctx.fillRect(x + l, y + CELL - H, CELL - l - r, H + 2);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(x + l, y + CELL + 2, CELL - l - r, 6);
    ctx.strokeStyle = '#4c4843'; ctx.lineWidth = 1.5;
    for (let i = 1; i < 4; i++) { const sx = x + l + (CELL - l - r) * (i / 4) + (hash(cx, cy, 50 + i) - 0.5) * 8; ctx.beginPath(); ctx.moveTo(sx, y + CELL - H + 2); ctx.lineTo(sx + 2, y + CELL); ctx.stroke(); }
  }
  // top face
  ctx.fillStyle = ROCK[Math.floor(hash(cx, cy, 51) * ROCK.length)];
  const bot = sB ? CELL + 1 : CELL - H;
  ctx.beginPath();
  ctx.roundRect(x + l - (w ? 1 : 0), y + t - (n ? 1 : 0) - (n ? 0 : 0), CELL - l - r + (w ? 1 : 0) + (e ? 1 : 0), bot - t + (n ? 1 : 0), [n || w ? 0 : 8, n || e ? 0 : 8, 0, 0]);
  ctx.fill();
  const snowA = Math.min(1, biome(cx, cy).N * 1.6);
  if (snowA > 0.05) {
    ctx.fillStyle = `rgba(245,248,252,${snowA})`;
    ctx.beginPath(); ctx.roundRect(x + l, y + t, CELL - l - r, (bot - t) * 0.65, [n || w ? 0 : 8, n || e ? 0 : 8, 6, 6]); ctx.fill();
  }
  // highlights / cracks for texture
  ctx.fillStyle = 'rgba(255,255,255,0.13)';
  ctx.beginPath(); ctx.ellipse(x + CELL * (0.25 + hash(cx, cy, 52) * 0.5), y + t + 8 + hash(cx, cy, 53) * 10, 9, 4, 0, 0, 7); ctx.fill();
  if (hash(cx, cy, 54) < 0.5) {
    ctx.strokeStyle = 'rgba(0,0,0,0.18)'; ctx.lineWidth = 1.5;
    const sx = x + CELL * (0.2 + hash(cx, cy, 55) * 0.6), sy = y + t + 6;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + 6, sy + 9); ctx.lineTo(sx + 2, sy + 17); ctx.stroke();
  }
  if (hash(cx, cy, 56) < 0.3) { // a bit of moss
    ctx.fillStyle = 'rgba(90,140,60,0.55)';
    ctx.beginPath(); ctx.ellipse(x + CELL * (0.3 + hash(cx, cy, 57) * 0.4), y + t + 4, 7, 3, 0, 0, 7); ctx.fill();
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
  ctx.fillStyle = w.hurt > 0 ? '#e8e0d0' : '#7a7e88';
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

function drawEagle(e) {
  const lift = e.alt * 70, sc = 0.9 + e.alt * 0.3;
  ctx.save();
  ctx.translate(e.x, e.y - lift);
  ctx.rotate(e.a); ctx.scale(sc, sc);
  // wings: wide and slow when soaring, flapping when hunting, tucked in a dive
  const tuck = e.st === 'dive' ? 0.45 : 1;
  const flap = e.st === 'circle' ? Math.sin(e.flap * 1.5) * 0.12 : Math.sin(e.flap * 11) * 0.35;
  const body = e.hurt > 0 ? '#e8e0d0' : '#5a3b1f';
  for (const side of [-1, 1]) {
    const span = 34 * tuck * (1 + flap * side * 0);
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(6, 0); ctx.lineTo(-2, side * span * (1 - flap)); ctx.lineTo(-12, side * span * 0.95 * (1 - flap));
    ctx.lineTo(-10, side * 6); ctx.closePath(); ctx.fill();
    // dark flight feathers
    ctx.fillStyle = '#3a2410';
    ctx.beginPath(); ctx.moveTo(-2, side * span * (1 - flap)); ctx.lineTo(-12, side * span * 0.95 * (1 - flap)); ctx.lineTo(-8, side * span * 0.6 * (1 - flap)); ctx.closePath(); ctx.fill();
  }
  // tail
  ctx.fillStyle = '#f2eee0';
  ctx.beginPath(); ctx.moveTo(-10, 0); ctx.lineTo(-24, -7); ctx.lineTo(-24, 7); ctx.closePath(); ctx.fill();
  // body
  ctx.fillStyle = body; ctx.beginPath(); ctx.ellipse(-2, 0, 13, 6.5, 0, 0, 7); ctx.fill();
  // white head + hooked yellow beak
  ctx.fillStyle = '#f7f4ea'; ctx.beginPath(); ctx.arc(11, 0, 5.5, 0, 7); ctx.fill();
  ctx.fillStyle = '#f2c230'; ctx.beginPath(); ctx.moveTo(15, -2.5); ctx.lineTo(22, 0.5); ctx.lineTo(15, 2.5); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(13, -2.2, 1.1, 0, 7); ctx.arc(13, 2.2, 1.1, 0, 7); ctx.fill();
  ctx.restore();
  if (e.hp < EAGLE_HP) {
    ctx.fillStyle = '#0008'; ctx.fillRect(e.x - 18, e.y - lift - 38, 36, 4);
    ctx.fillStyle = '#ffb347'; ctx.fillRect(e.x - 18, e.y - lift - 38, 36 * Math.max(0, e.hp) / EAGLE_HP, 4);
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

// ---------- hunter drawing ----------
function drawCampGround(c) {
  ctx.fillStyle = 'rgba(120,90,55,0.45)';
  ctx.beginPath(); ctx.ellipse(c.x, c.y, 120, 90, 0, 0, 7); ctx.fill();
  // log seats
  ctx.fillStyle = '#6b4423';
  ctx.save(); ctx.translate(c.x, c.y + 44); ctx.beginPath(); ctx.roundRect(-26, -5, 52, 10, 5); ctx.fill(); ctx.restore();
  ctx.save(); ctx.translate(c.x - 52, c.y + 4); ctx.rotate(1.3); ctx.beginPath(); ctx.roundRect(-22, -5, 44, 10, 5); ctx.fill(); ctx.restore();
  // fire pit
  ctx.fillStyle = '#888';
  for (let i = 0; i < 9; i++) { const a = i / 9 * 7; ctx.beginPath(); ctx.arc(c.x + Math.cos(a) * 17, c.y + Math.sin(a) * 12, 4.5, 0, 7); ctx.fill(); }
  ctx.strokeStyle = '#4a2c14'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(c.x - 11, c.y - 6); ctx.lineTo(c.x + 11, c.y + 6); ctx.moveTo(c.x - 11, c.y + 6); ctx.lineTo(c.x + 11, c.y - 6); ctx.stroke();
  ctx.lineCap = 'butt';
  if (c.hunters.length) { // burning
    const f = 1 + Math.sin(now * 13) * 0.12 + Math.sin(now * 7.3) * 0.08;
    ctx.fillStyle = '#ff7a1f'; ctx.beginPath(); ctx.ellipse(c.x, c.y - 6 * f, 10 * f, 13 * f, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.ellipse(c.x, c.y - 4 * f, 5.5 * f, 8 * f, 0, 0, 7); ctx.fill();
    if (Math.random() < 0.15) parts.push({ x: c.x + (Math.random() - .5) * 8, y: c.y - 14, vx: (Math.random() - .5) * 20, vy: -50, life: 0.7, t: 0, c: '#ffb347', s: 2 });
  } else { ctx.fillStyle = '#555'; ctx.beginPath(); ctx.ellipse(c.x, c.y, 9, 6, 0, 0, 7); ctx.fill(); }
}
function drawTent(c) {
  const x = c.x - 6, y = c.y - 58;
  ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.beginPath(); ctx.ellipse(x + 6, y + 26, 44, 12, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#c9b183'; ctx.beginPath(); ctx.moveTo(x - 40, y + 24); ctx.lineTo(x, y - 22); ctx.lineTo(x + 2, y + 24); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#e2cfa3'; ctx.beginPath(); ctx.moveTo(x + 2, y + 24); ctx.lineTo(x, y - 22); ctx.lineTo(x + 42, y + 24); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#3b2a1a'; ctx.beginPath(); ctx.moveTo(x - 9, y + 24); ctx.lineTo(x + 1, y); ctx.lineTo(x + 11, y + 24); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#6b4423'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x, y - 22); ctx.lineTo(x, y - 30); ctx.stroke();
}
function drawHunter(h) {
  ctx.save();
  ctx.translate(h.x, h.y);
  ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.beginPath(); ctx.ellipse(0, 8, 22, 10, 0, 0, 7); ctx.fill();
  ctx.translate(0, -6);
  ctx.rotate(h.a);
  ctx.scale(1.35, 1.35); // people are bigger than beavers
  const st = h.moving ? Math.sin(h.walk * 1.2) * 5 : 0;
  ctx.fillStyle = '#2e2418'; // boots
  ctx.beginPath(); ctx.ellipse(st, -8, 6, 4, 0, 0, 7); ctx.ellipse(-st, 8, 6, 4, 0, 0, 7); ctx.fill();
  const coat = h.hurt > 0 ? '#d0453a' : '#4b5a32';
  ctx.fillStyle = coat; ctx.beginPath(); ctx.ellipse(0, 0, 11, 17, 0, 0, 7); ctx.fill();          // shoulders / coat
  ctx.fillStyle = '#e07a1f'; ctx.beginPath(); ctx.ellipse(-2, 0, 6, 13, 0, 0, 7); ctx.fill();         // blaze-orange vest
  // musket held forward (swung sideways when clubbing)
  ctx.save(); if (h.club > 0) ctx.rotate(-h.club * 0.9);
  ctx.fillStyle = '#5a3a1f'; ctx.fillRect(2, 3, 22, 4);
  ctx.fillStyle = '#2b2b2b'; ctx.fillRect(22, 4, 18, 2.4);
  ctx.fillStyle = '#e0b48a'; ctx.beginPath(); ctx.arc(10, 8, 3.6, 0, 7); ctx.arc(18, 5, 3.6, 0, 7); ctx.fill(); // hands
  ctx.restore();
  ctx.fillStyle = '#e0b48a'; ctx.beginPath(); ctx.arc(2, 0, 7, 0, 7); ctx.fill();                     // head
  ctx.fillStyle = '#3a2a1a'; ctx.beginPath(); ctx.ellipse(1, 0, 10, 11, 0, 0, 7); ctx.fill();         // hat brim
  ctx.fillStyle = '#e07a1f'; ctx.beginPath(); ctx.arc(1, 0, 6.5, 0, 7); ctx.fill();                   // orange crown
  ctx.restore();
  if (h.hp < HUNTER_HP) {
    ctx.fillStyle = '#0008'; ctx.fillRect(h.x - 18, h.y - 52, 36, 5);
    ctx.fillStyle = '#ffb347'; ctx.fillRect(h.x - 18, h.y - 52, 36 * Math.max(0, h.hp) / HUNTER_HP, 5);
  }
  if (h.st === 'search') { ctx.font = '900 18px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#ffd23f'; ctx.fillText('?', h.x, h.y - 50); }
}
// The shot telegraph. While tracking, a red lane narrows from wide onto the target and a reticle
// ring closes in (how full it is = how soon the lock comes). Once locked the lane freezes at the
// real hit width and flashes: anything inside it when the musket fires gets hit, so step out.
function drawAimLane(h, range) {
  const aimT = h.aimT || AIM_T, lockAt = Math.max(0.01, aimT - LOCK_T);
  const p = h.locked ? 1 : Math.min(1, h.t / lockAt);
  const tx = h.locked ? h.aimX : h.target.x, ty = h.locked ? h.aimY : h.target.y;
  const ang = Math.atan2(ty - h.y, tx - h.x), c = Math.cos(ang), sn = Math.sin(ang);
  const mx = h.x + c * 50, my = h.y - 8 + sn * 50, L = range * 1.4;
  const near = h.locked ? LANE_W : LANE_W * 0.5, far = h.locked ? LANE_W : LANE_W + (1 - p) * 90;
  const flash = h.locked ? 0.5 + 0.5 * Math.sin(now * 40) : 0;
  ctx.fillStyle = h.locked ? `rgba(255,40,30,${0.28 + 0.22 * flash})` : `rgba(255,60,40,${0.1 + 0.18 * p})`;
  ctx.beginPath();
  ctx.moveTo(mx - sn * near, my + c * near); ctx.lineTo(mx + c * L - sn * far, my + sn * L + c * far);
  ctx.lineTo(mx + c * L + sn * far, my + sn * L - c * far); ctx.lineTo(mx + sn * near, my - c * near);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = h.locked ? 'rgba(255,30,20,0.95)' : `rgba(255,70,50,${0.4 + 0.4 * p})`;
  ctx.lineWidth = h.locked ? 3 : 2; if (!h.locked) ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(mx - sn * near, my + c * near); ctx.lineTo(mx + c * L - sn * far, my + sn * L + c * far);
  ctx.moveTo(mx + sn * near, my - c * near); ctx.lineTo(mx + c * L + sn * far, my + sn * L - c * far);
  ctx.stroke(); ctx.setLineDash([]);
  // reticle on the target: closes as the lock nears; once locked it marks the frozen aim point
  const rr = h.locked ? LANE_W : LANE_W + (1 - p) * 55;
  ctx.strokeStyle = h.locked ? 'rgba(255,30,20,0.95)' : 'rgba(255,90,60,0.85)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(tx, ty, rr, 0, 7); ctx.stroke();
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + now * (h.locked ? 0 : 3); ctx.beginPath(); ctx.moveTo(tx + Math.cos(a) * (rr - 7), ty + Math.sin(a) * (rr - 7)); ctx.lineTo(tx + Math.cos(a) * (rr + 7), ty + Math.sin(a) * (rr + 7)); ctx.stroke(); }
  ctx.font = '900 22px Trebuchet MS, sans-serif'; ctx.textAlign = 'center';
  ctx.fillStyle = h.locked ? '#ff2a1a' : '#ff5a4a'; ctx.fillText(h.locked ? '‼' : '!', h.x, h.y - 50);
}
// vision cones, aim lines and musket flashes: drawn over the night so you can always see them
function drawHunterSight() {
  const range = sightOf();
  for (const h of hunters) {
    if (Math.hypot(h.x - player.x, h.y - player.y) > range + 1400) continue;
    const hot = h.st === 'aim' || h.st === 'reload', warm = h.st === 'search' || h.st === 'return';
    const col = hot ? '255,70,50' : warm ? '255,170,60' : '255,235,120';
    const g = ctx.createRadialGradient(h.x, h.y, 20, h.x, h.y, range);
    g.addColorStop(0, `rgba(${col},${hot ? 0.34 : 0.26})`); g.addColorStop(1, `rgba(${col},0.06)`);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(h.x, h.y); ctx.arc(h.x, h.y, range, h.a - HUNTER_FOV, h.a + HUNTER_FOV); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = `rgba(${col},0.55)`; ctx.lineWidth = 2; ctx.setLineDash([10, 8]); ctx.stroke(); ctx.setLineDash([]);
    if (h.st === 'aim' && h.t >= 0 && h.target) drawAimLane(h, range);
  }
  for (const sh of shots) {
    const f = 1 - (now - sh.t0) / 0.25;
    ctx.strokeStyle = `rgba(255,243,176,${f})`; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(sh.x1, sh.y1); ctx.lineTo(sh.x2, sh.y2); ctx.stroke();
    ctx.fillStyle = `rgba(255,220,120,${f})`; ctx.beginPath(); ctx.arc(sh.x1, sh.y1, 9 * f + 3, 0, 7); ctx.fill();
  }
}
// Top-down pickup truck: open cab with 2 beaver drivers, bed with 2 more and your wood piled up.
// Grinder: a squat, wide, rust-red rock eater on four stubby tracks, with a hazard-striped push frame and a
// full-width carbide drum up front that grows with its level. Shorter and wider than the harvester.
function drawGrinder(t) {
  const sc = vehScale(t), hw = Math.max(34, grindHalfW(t.step || 1) / sc), bw = Math.max(34, hw - 6); // drum / body half-widths (local)
  ctx.save();
  ctx.translate(t.x, t.y); ctx.scale(sc, sc);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.ellipse(0, 10, 46, bw * 0.55 + 6, 0, 0, 7); ctx.fill();
  const bob = t.grinding ? (Math.random() - .5) * 1.6 : t.moving ? Math.sin((t.walk || 0) * 3) * 0.6 : 0;
  ctx.translate(bob, bob - 4);
  ctx.rotate(t.a);
  // four stubby tracks at the corners
  const off = ((t.walk || 0) * 8) % 6;
  for (const ty of [-bw - 6, bw - 6]) for (const tx of [-30, 4]) {
    ctx.fillStyle = '#232323'; ctx.beginPath(); ctx.roundRect(tx, ty, 24, 12, 4); ctx.fill();
    ctx.strokeStyle = '#4d4d4d'; ctx.lineWidth = 2;
    for (let x = tx + 2 + off; x < tx + 23; x += 6) { ctx.beginPath(); ctx.moveTo(x, ty + 1); ctx.lineTo(x, ty + 11); ctx.stroke(); }
  }
  // low armoured body
  const paint = t.down ? '#7d5a4a' : '#c4472b', trim = '#5e1f12';
  ctx.fillStyle = trim; ctx.beginPath(); ctx.roundRect(-30, -bw, 54, bw * 2, 9); ctx.fill();
  ctx.fillStyle = paint; ctx.beginPath(); ctx.roundRect(-27, -bw + 3, 48, bw * 2 - 6, 7); ctx.fill();
  // rivets down both sides
  ctx.fillStyle = '#ffb08f';
  for (let y = -bw + 8; y <= bw - 8; y += 12) { ctx.beginPath(); ctx.arc(-23, y, 1.4, 0, 7); ctx.arc(17, y, 1.4, 0, 7); ctx.fill(); }
  // twin exhaust stacks at the back
  ctx.fillStyle = '#2e2e2e'; ctx.beginPath(); ctx.arc(-22, -bw * 0.45, 4, 0, 7); ctx.arc(-22, bw * 0.45, 4, 0, 7); ctx.fill();
  ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(-22, -bw * 0.45, 2, 0, 7); ctx.arc(-22, bw * 0.45, 2, 0, 7); ctx.fill();
  // operator cage in the middle with two beavers, two more on the back deck
  ctx.fillStyle = '#3c3c3c'; ctx.beginPath(); ctx.roundRect(-10, -14, 22, 28, 4); ctx.fill();
  ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 2; ctx.strokeRect(-10, -14, 22, 28);
  ctx.beginPath(); ctx.moveTo(-10, 0); ctx.lineTo(12, 0); ctx.stroke();
  const head = (hx, hy, k) => {
    const wob = t.grinding ? (Math.random() - .5) * 1.2 : 0;
    ctx.fillStyle = '#5e3a1a'; ctx.beginPath(); ctx.arc(hx - 3, hy - 5 + wob, 2.4, 0, 7); ctx.arc(hx - 3, hy + 5 + wob, 2.4, 0, 7); ctx.fill();
    ctx.fillStyle = '#9c6a3a'; ctx.beginPath(); ctx.arc(hx, hy + wob, 6, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.arc(hx - 1, hy + wob, 4.6, Math.PI * 0.5, Math.PI * 1.5); ctx.fill(); // hard hat
    ctx.fillStyle = '#c8956a'; ctx.beginPath(); ctx.ellipse(hx + 4, hy + wob, 2.8, 3.2, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#1a0f08'; ctx.fillRect(hx + 1.5, hy - 3 + wob, 1.5, 1.5); ctx.fillRect(hx + 1.5, hy + 1.5 + wob, 1.5, 1.5);
  };
  head(3, -7, 0); head(3, 7, 1); head(-19, -bw * 0.15 - 5, 2); head(-19, bw * 0.15 + 5, 3);
  // hazard-striped push frame
  ctx.save();
  ctx.beginPath(); ctx.rect(21, -bw, 7, bw * 2); ctx.clip();
  ctx.fillStyle = '#ffd23f'; ctx.fillRect(21, -bw, 7, bw * 2);
  ctx.fillStyle = '#1a1a1a';
  for (let y = -bw - 8; y < bw; y += 10) { ctx.beginPath(); ctx.moveTo(21, y); ctx.lineTo(28, y + 7); ctx.lineTo(28, y + 12); ctx.lineTo(21, y + 5); ctx.fill(); }
  ctx.restore();
  // the drum: full width, spinning carbide picks
  ctx.fillStyle = '#5a5a60'; ctx.beginPath(); ctx.roundRect(27, -hw, 15, hw * 2, 6); ctx.fill();
  ctx.fillStyle = '#7a7a82'; ctx.fillRect(29, -hw + 2, 3, hw * 2 - 4);
  const spin = now * (t.grinding ? 34 : t.moving ? 10 : 3), span = hw * 2 - 6;
  for (let i = 0; i < Math.round(span / 7); i++) {
    const y = -hw + 3 + ((i * 7 + spin * 3) % span);
    ctx.fillStyle = i % 2 ? '#e6e6ea' : '#b9b9c0';
    ctx.beginPath(); ctx.moveTo(41, y); ctx.lineTo(47, y + 2); ctx.lineTo(41, y + 4.5); ctx.fill();
  }
  ctx.fillStyle = '#fff6b0'; ctx.fillRect(18, -bw + 3, 3, 5); ctx.fillRect(18, bw - 8, 3, 5); // lamps
  ctx.restore();
  // rock dust and sparks while it bites
  if (t.grinding && Math.random() < 0.7) {
    const c = Math.cos(t.a), s = Math.sin(t.a), f = 46 * sc, lat = (Math.random() - .5) * 2 * grindHalfW(t.step || 1);
    const px = t.x + c * f - s * lat, py = t.y + s * f + c * lat - 6;
    parts.push({ x: px, y: py, vx: (Math.random() - .5) * 160 + c * 60, vy: -70 - Math.random() * 90, life: 0.45, t: 0, c: Math.random() < 0.35 ? '#ffd23f' : Math.random() < 0.5 ? '#9a968e' : '#c9c3b6', s: 2 + Math.random() * 3 });
  }
  if (t.down && Math.random() < 0.35) parts.push({ x: t.x + (Math.random() - .5) * 24, y: t.y - 18, vx: (Math.random() - .5) * 20, vy: -40, life: 1, t: 0, c: '#777', s: 5 + Math.random() * 3 });
  const MX = vehHp('grinder');
  if (t.hp < MX) {
    ctx.fillStyle = '#0008'; ctx.fillRect(t.x - 28, t.y - 46, 56, 5);
    ctx.fillStyle = t.down ? '#ff8a3d' : '#ff6b8a'; ctx.fillRect(t.x - 28, t.y - 46, 56 * t.hp / MX, 5);
  }
  if (state.buddyMode === 'sleep' && !t.moving && !t.down) {
    ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#c9d6ff';
    ctx.fillText('z z z', t.x, t.y - 34 - Math.sin(now * 3) * 3);
  }
}
// Harvester: a big yellow forestry machine on tracks, with a spinning cutter drum up front and 8 beavers aboard.
function drawHarvester(t) {
  ctx.save();
  ctx.translate(t.x, t.y); ctx.scale(vehScale(t), vehScale(t));
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.ellipse(0, 10, 58, 28, 0, 0, 7); ctx.fill();
  const bob = t.moving ? Math.sin(t.walk * 2.3) * 0.7 : 0;
  ctx.translate(0, bob - 5);
  ctx.rotate(t.a);
  // tracks, with treads that roll
  for (const ty of [-30, 18]) {
    ctx.fillStyle = '#2a2a2a'; ctx.beginPath(); ctx.roundRect(-46, ty, 80, 12, 5); ctx.fill();
    ctx.strokeStyle = '#555'; ctx.lineWidth = 2;
    const off = (t.walk * 6) % 8;
    for (let x = -44 + off; x < 32; x += 8) { ctx.beginPath(); ctx.moveTo(x, ty + 1); ctx.lineTo(x, ty + 11); ctx.stroke(); }
  }
  // body
  const paint = t.down ? '#8f7c4a' : '#f2b81f', trim = '#8a6200';
  ctx.fillStyle = trim; ctx.beginPath(); ctx.roundRect(-44, -22, 80, 44, 8); ctx.fill();
  ctx.fillStyle = paint; ctx.beginPath(); ctx.roundRect(-41, -19, 74, 38, 6); ctx.fill();
  ctx.fillStyle = '#3a3a3a'; ctx.fillRect(-40, -3, 10, 6); // engine grille at the back
  // cutter arm and drum
  ctx.fillStyle = '#6d6d6d'; ctx.fillRect(32, -6, 14, 12);
  ctx.fillStyle = '#4a4a4a'; ctx.beginPath(); ctx.roundRect(44, -30, 13, 60, 5); ctx.fill();
  const spin = now * (t.chomp > 0 || (t.moving && !t.full) ? 28 : 4);
  ctx.fillStyle = '#d8d8d8';
  for (let i = 0; i < 9; i++) { const y = -27 + ((i * 6.6 + spin * 2) % 59); ctx.beginPath(); ctx.moveTo(56, y); ctx.lineTo(62, y + 2.5); ctx.lineTo(56, y + 5); ctx.fill(); }
  // eight beavers: two drivers in the cab, six riding on the deck
  const head = (hx, hy, k) => {
    const wob = t.moving ? Math.sin(t.walk * 2 + k) * 0.8 : 0;
    ctx.fillStyle = '#5e3a1a'; ctx.beginPath(); ctx.arc(hx - 3, hy - 5 + wob, 2.5, 0, 7); ctx.arc(hx - 3, hy + 5 + wob, 2.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#9c6a3a'; ctx.beginPath(); ctx.arc(hx, hy + wob, 6.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#c8956a'; ctx.beginPath(); ctx.ellipse(hx + 4.5, hy + wob, 3, 3.5, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#1a0f08'; ctx.fillRect(hx + 1.5, hy - 3.2 + wob, 1.6, 1.6); ctx.fillRect(hx + 1.5, hy + 1.6 + wob, 1.6, 1.6);
  };
  for (let i = 0; i < 6; i++) head(-26 + (i % 3) * 13, i < 3 ? -9 : 9, i);
  ctx.fillStyle = '#5b5b5b'; ctx.beginPath(); ctx.roundRect(14, -17, 20, 34, 5); ctx.fill(); // cab
  ctx.fillStyle = '#b8e4ff'; ctx.beginPath(); ctx.roundRect(28, -14, 5, 28, 2); ctx.fill();
  head(22, -7, 6); head(22, 7, 7);
  ctx.fillStyle = '#fff6b0'; ctx.fillRect(33, -20, 3, 5); ctx.fillRect(33, 15, 3, 5);
  ctx.restore();
  if (t.chomp > 0.6 && Math.random() < 0.5) {
    const fx = t.x + Math.cos(t.a) * 52, fy = t.y - 6 + Math.sin(t.a) * 52;
    parts.push({ x: fx, y: fy, vx: (Math.random() - .5) * 140, vy: -60 - Math.random() * 80, life: 0.5, t: 0, c: Math.random() < 0.5 ? '#d9a066' : '#e1b77e', s: 2 + Math.random() * 2.5 });
  }
  if (t.down && Math.random() < 0.35) parts.push({ x: t.x + (Math.random() - .5) * 24, y: t.y - 18, vx: (Math.random() - .5) * 20, vy: -40, life: 1, t: 0, c: '#777', s: 5 + Math.random() * 3 });
  if (t.full && !t.down) { // pouch full: cutter idle until you stash the wood
    ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3; ctx.strokeStyle = '#3b2412'; ctx.fillStyle = '#ff8a6b';
    ctx.strokeText('FULL → DAM', t.x, t.y - 70); ctx.fillText('FULL → DAM', t.x, t.y - 70);
  }
  if (t.hp < vehHp('harvester')) {
    ctx.fillStyle = '#0008'; ctx.fillRect(t.x - 28, t.y - 50, 56, 5);
    ctx.fillStyle = t.down ? '#ff8a3d' : '#ff6b8a'; ctx.fillRect(t.x - 28, t.y - 50, 56 * t.hp / vehHp('harvester'), 5);
  }
  if (state.buddyMode === 'sleep' && !t.moving && !t.down) {
    ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#c9d6ff';
    ctx.fillText('z z z', t.x, t.y - 36 - Math.sin(now * 3) * 3);
  }
}
// The Earth Mover, seen from above: a brick factory hall with a sawtooth glass roof and three smokestacks,
// a yellow cab up front (you're in it, hard hat on), a conveyor feeding the hall, six giant wheels and
// a full-width grinder drum. Local frame: x points the way it drives.
function drawMover(t) {
  const k = t.walk || 0, hurt = t.hp < vehHp('mover') * WOUNDED, grind = t.chomp > 0 || t.moving;
  ctx.save();
  ctx.translate(t.x, t.y);
  ctx.scale(MOVER_SC, MOVER_SC);
  ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.beginPath(); ctx.ellipse(4, 12, 112, 84, 0, 0, 7); ctx.fill();
  const rumble = grind ? (Math.random() - 0.5) * 1.6 : 0;
  ctx.translate(rumble, rumble - 6);
  ctx.rotate(t.a);
  // six giant wheels with rolling treads
  for (const wy of [-70, 70]) for (const wx of [-62, -2, 58]) {
    ctx.fillStyle = '#1b1b1b'; ctx.beginPath(); ctx.roundRect(wx - 23, wy - 11, 46, 22, 7); ctx.fill();
    ctx.strokeStyle = '#3d3d3d'; ctx.lineWidth = 3;
    for (let x = -21 + ((k * 14) % 7); x < 22; x += 7) { ctx.beginPath(); ctx.moveTo(wx + x, wy - 10); ctx.lineTo(wx + x, wy + 10); ctx.stroke(); }
    ctx.fillStyle = '#8a8f96'; ctx.beginPath(); ctx.roundRect(wx - 8, wy - (wy < 0 ? 4 : 1) - 2, 16, 7, 3); ctx.fill();
  }
  // steel chassis
  ctx.fillStyle = '#2f3237'; ctx.beginPath(); ctx.roundRect(-98, -62, 186, 124, 10); ctx.fill();
  ctx.fillStyle = '#41454c'; ctx.beginPath(); ctx.roundRect(-94, -58, 178, 116, 8); ctx.fill();
  // grinder drum across the whole front, teeth racing round when it works
  ctx.fillStyle = '#555a61'; ctx.fillRect(84, -10, 10, 20);
  ctx.fillStyle = '#3a3a3a'; ctx.beginPath(); ctx.roundRect(90, -82, 22, 164, 8); ctx.fill();
  ctx.fillStyle = '#5b5b5b'; ctx.fillRect(94, -80, 4, 160);
  const spin = now * (grind ? 9 : 1.2);
  ctx.fillStyle = '#dcdcdc';
  for (let i = 0; i < 16; i++) { const y = -80 + ((i * 10 + spin * 40) % 160); ctx.beginPath(); ctx.moveTo(110, y); ctx.lineTo(120, y + 4); ctx.lineTo(110, y + 8); ctx.fill(); }
  ctx.fillStyle = '#ffd23f'; for (const y of [-84, 76]) ctx.fillRect(88, y, 26, 8); // drum end caps
  // hazard-striped bumper
  ctx.save(); ctx.beginPath(); ctx.rect(78, -62, 10, 124); ctx.clip();
  ctx.fillStyle = '#ffd23f'; ctx.fillRect(78, -62, 10, 124); ctx.fillStyle = '#1b1b1b';
  for (let y = -70; y < 70; y += 14) { ctx.beginPath(); ctx.moveTo(78, y); ctx.lineTo(88, y + 7); ctx.lineTo(88, y + 14); ctx.lineTo(78, y + 7); ctx.fill(); }
  ctx.restore();
  // conveyor up the side, carrying chips into the hall
  ctx.fillStyle = '#26282c'; ctx.fillRect(28, 44, 56, 12);
  ctx.fillStyle = '#c49a5e';
  for (let x = 28 + ((now * (grind ? 60 : 8)) % 12); x < 82; x += 12) { ctx.beginPath(); ctx.roundRect(84 - (x - 28) - 8, 46, 7, 8, 2); ctx.fill(); }
  // the factory hall: brick walls, sawtooth roof with glass strips
  const brick = hurt ? '#6d4038' : '#a4483a', mortar = hurt ? '#4f2d28' : '#7a3328';
  ctx.fillStyle = mortar; ctx.beginPath(); ctx.roundRect(-92, -56, 122, 98, 6); ctx.fill();
  ctx.fillStyle = brick; ctx.beginPath(); ctx.roundRect(-89, -53, 116, 92, 5); ctx.fill();
  ctx.strokeStyle = mortar; ctx.lineWidth = 1;
  for (let y = -48; y < 38; y += 7) { ctx.beginPath(); ctx.moveTo(-89, y); ctx.lineTo(27, y); ctx.stroke(); }
  const lit = darkness() > 0.3;
  for (let i = 0; i < 4; i++) { // roof bays: dark slope + glass
    const x0 = -84 + i * 27;
    ctx.fillStyle = hurt ? '#4a2a24' : '#6b2f26'; ctx.fillRect(x0, -48, 16, 82);
    ctx.fillStyle = lit ? '#ffe9a0' : '#9fd0ee'; ctx.fillRect(x0 + 16, -48, 8, 82);
    ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(x0 + 17, -46, 2, 78);
  }
  // kits peering out of windows down both long walls
  const wob = t.moving ? Math.sin(k * 3) * 0.7 : 0;
  for (const wy of [-58, 46]) for (let i = 0; i < 5; i++) {
    const wx = -80 + i * 22;
    ctx.fillStyle = lit ? '#ffe9a0' : '#cfe8f5'; ctx.fillRect(wx, wy, 14, 12);
    ctx.save(); ctx.translate(wx + 7, wy + 6); ctx.rotate(wy < 0 ? -Math.PI / 2 : Math.PI / 2); ctx.scale(0.7, 0.7); wwHead(0, 0, wob * (i % 2 ? 1 : -1), '#ffd23f'); ctx.restore();
  }
  // a big gear turning on the roof
  ctx.save(); ctx.translate(12, -32); ctx.rotate(now * (grind ? 3 : 0.6));
  ctx.fillStyle = '#9aa3ad'; for (let i = 0; i < 8; i++) { ctx.rotate(Math.PI / 4); ctx.fillRect(-3, -14, 6, 6); }
  ctx.beginPath(); ctx.arc(0, 0, 10, 0, 7); ctx.fill(); ctx.fillStyle = '#41454c'; ctx.beginPath(); ctx.arc(0, 0, 4, 0, 7); ctx.fill();
  ctx.restore();
  // three smokestacks at the back
  for (const sy of [-30, 0, 30]) {
    ctx.fillStyle = '#5a2a22'; ctx.beginPath(); ctx.arc(-62, sy, 13, 0, 7); ctx.fill();
    ctx.fillStyle = brick; ctx.beginPath(); ctx.arc(-62, sy, 11, 0, 7); ctx.fill();
    ctx.strokeStyle = '#e8e2d0'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(-62, sy, 8.5, 0, 7); ctx.stroke();
    ctx.fillStyle = '#141414'; ctx.beginPath(); ctx.arc(-62, sy, 6, 0, 7); ctx.fill();
  }
  // the cab, where you sit
  ctx.fillStyle = hurt ? '#8f7c4a' : '#e8a91a'; ctx.beginPath(); ctx.roundRect(34, -40, 42, 80, 7); ctx.fill();
  ctx.fillStyle = hurt ? '#a8905a' : '#f2c040'; ctx.beginPath(); ctx.roundRect(37, -37, 36, 74, 5); ctx.fill();
  ctx.fillStyle = '#b8e4ff'; ctx.beginPath(); ctx.roundRect(66, -32, 6, 64, 2); ctx.fill();
  ctx.save(); ctx.translate(52, 0); ctx.scale(1.6, 1.6); wwHead(0, 0, wob, '#ffd23f'); ctx.restore();
  wwHead(46, -24, -wob, '#ffd23f'); wwHead(46, 24, wob, '#ffd23f');
  ctx.fillStyle = Math.sin(now * 8) > 0 ? '#ff8a1e' : '#8a4a10'; ctx.beginPath(); ctx.arc(40, -34, 4, 0, 7); ctx.arc(40, 34, 4, 0, 7); ctx.fill(); // beacons
  ctx.fillStyle = '#fff6b0'; ctx.fillRect(74, -38, 4, 8); ctx.fillRect(74, 30, 4, 8); // headlights
  ctx.restore();
  // sparks off the drum while it bites rock
  if (t.chomp > 0.6 && Math.random() < 0.6) {
    const fx = t.x + Math.cos(t.a) * 112 * MOVER_SC, fy = t.y - 6 + Math.sin(t.a) * 112 * MOVER_SC, side = (Math.random() - 0.5) * 170;
    parts.push({ x: fx - Math.sin(t.a) * side, y: fy + Math.cos(t.a) * side, vx: (Math.random() - .5) * 200, vy: -80 - Math.random() * 120, life: 0.4, t: 0, c: Math.random() < 0.5 ? '#ffe14d' : '#d9a066', s: 2 + Math.random() * 3 });
  }
  const MX = vehHp('mover');
  if (t.hp < MX) {
    ctx.fillStyle = '#0008'; ctx.fillRect(t.x - 70, t.y - 140, 140, 9);
    ctx.fillStyle = hurt ? '#ff8a3d' : '#9be35a'; ctx.fillRect(t.x - 70, t.y - 140, 140 * Math.max(0, t.hp) / MX, 9);
  }
}
function drawMoverSmoke() {
  for (const p of moverSmoke) {
    const k = p.t / p.life;
    ctx.fillStyle = p.dark ? `rgba(40,40,44,${0.55 * (1 - k)})` : `rgba(200,200,205,${0.45 * (1 - k)})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
}
// cracks and a little HP bar on a cliff block the Earth Mover is grinding
function drawCliffDamage(cx, cy) {
  const d = cliffDmg.get(cx + ',' + cy); if (!d) return;
  const f = Math.min(1, d / CLIFF_HP), x = cx * CELL, y = cy * CELL;
  ctx.fillStyle = `rgba(30,25,20,${0.35 * f})`; ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4);
  ctx.strokeStyle = 'rgba(20,15,10,0.8)'; ctx.lineWidth = 2;
  for (let i = 0; i < Math.ceil(f * 5); i++) {
    const sx = x + CELL * (0.15 + hash(cx, cy, 60 + i) * 0.7), sy = y + CELL * (0.15 + hash(cx, cy, 70 + i) * 0.5);
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + (hash(cx, cy, 80 + i) - 0.5) * 22, sy + 10); ctx.lineTo(sx + (hash(cx, cy, 85 + i) - 0.5) * 18, sy + 22); ctx.stroke();
  }
  ctx.fillStyle = '#0009'; ctx.fillRect(x + 8, y - 8, CELL - 16, 5);
  ctx.fillStyle = '#ffb347'; ctx.fillRect(x + 8, y - 8, (CELL - 16) * (1 - f), 5);
}
// The war wagon: one drawing per level. Hull turns with t.a, the turret with t.ta.
function wwHead(hx, hy, wob, helm) {
  ctx.fillStyle = '#5e3a1a'; ctx.beginPath(); ctx.arc(hx - 3, hy - 5 + wob, 2.5, 0, 7); ctx.arc(hx - 3, hy + 5 + wob, 2.5, 0, 7); ctx.fill();
  ctx.fillStyle = '#9c6a3a'; ctx.beginPath(); ctx.arc(hx, hy + wob, 6, 0, 7); ctx.fill();
  ctx.fillStyle = '#c8956a'; ctx.beginPath(); ctx.ellipse(hx + 4, hy + wob, 2.8, 3.2, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#1a0f08'; ctx.fillRect(hx + 1.3, hy - 3 + wob, 1.5, 1.5); ctx.fillRect(hx + 1.3, hy + 1.5 + wob, 1.5, 1.5);
  if (helm) { ctx.fillStyle = helm; ctx.beginPath(); ctx.arc(hx - 1.5, hy + wob, 5.5, Math.PI * 0.5, Math.PI * 1.5); ctx.fill(); }
}
function wwTracks(L, W, col, k) { // two tracks with road wheels; k scrolls the treads
  for (const sy of [-W / 2 - 6, W / 2 - 5]) {
    ctx.fillStyle = '#1e1e1e'; ctx.beginPath(); ctx.roundRect(-L / 2, sy, L, 11, 5); ctx.fill();
    ctx.strokeStyle = '#444'; ctx.lineWidth = 1.5;
    for (let x = -L / 2 + ((k * 20) % 6); x < L / 2; x += 6) { ctx.beginPath(); ctx.moveTo(x, sy + 1); ctx.lineTo(x, sy + 10); ctx.stroke(); }
    ctx.fillStyle = col; for (let x = -L / 2 + 7; x < L / 2 - 3; x += 11) { ctx.beginPath(); ctx.arc(x, sy + 5.5, 3.2, 0, 7); ctx.fill(); }
  }
}
function drawWarWagon(t) {
  const tier = t.step || wwTier(), sc = vehScale(t), k = t.walk || 0, hover = tier === 6 || tier >= 9, rc = (t.recoil || 0) * 5;
  ctx.save();
  ctx.translate(t.x, t.y); ctx.scale(sc, sc);
  ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.beginPath(); ctx.ellipse(0, 10, 50, 22, 0, 0, 7); ctx.fill();
  const bob = hover ? Math.sin(now * 3) * 3 - 10 : t.moving ? Math.sin(k * 1.7) * 0.8 : 0;
  if (hover) { // glowing lift pads under the hull
    const g = tier === 6 ? '80,255,200' : tier === 9 ? '190,120,255' : '255,210,120';
    ctx.fillStyle = `rgba(${g},${0.25 + Math.sin(now * 8) * 0.1})`; ctx.beginPath(); ctx.ellipse(0, 6, 46, 18, 0, 0, 7); ctx.fill();
  }
  ctx.translate(0, bob - 4);
  ctx.rotate(t.a);
  const dmgd = t.down ? 0.55 : 1, shade = c => t.down ? '#6a5048' : c;
  // ----- hull
  if (tier === 1) { // Humvee: wide sand truck on four fat tyres
    ctx.fillStyle = '#222'; for (const [wx, wy] of [[-22, -22], [-22, 15], [20, -22], [20, 15]]) { ctx.beginPath(); ctx.roundRect(wx - 9, wy, 18, 8, 3); ctx.fill(); }
    ctx.fillStyle = shade('#c2b080'); ctx.beginPath(); ctx.roundRect(-38, -18, 78, 36, 8); ctx.fill();
    ctx.fillStyle = '#a8966a'; ctx.beginPath(); ctx.roundRect(20, -16, 20, 32, 5); ctx.fill(); // bonnet
    ctx.fillStyle = '#9fd0ee'; ctx.fillRect(14, -14, 6, 28);
    ctx.fillStyle = '#2a2a2a'; ctx.fillRect(38, -14, 3, 28); // grille
  } else if (tier === 2) { // Bradley: boxy olive hull on tracks
    wwTracks(84, 36, '#3a3a3a', k);
    ctx.fillStyle = shade('#6b7046'); ctx.beginPath(); ctx.moveTo(-42, -18); ctx.lineTo(34, -18); ctx.lineTo(44, -8); ctx.lineTo(44, 8); ctx.lineTo(34, 18); ctx.lineTo(-42, 18); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#4c5030'; ctx.lineWidth = 2; ctx.strokeRect(-36, -12, 26, 24);
  } else if (tier === 3) { // Sherman: rounded olive hull, white star
    wwTracks(80, 38, '#555', k);
    ctx.fillStyle = shade('#5d6b3a'); ctx.beginPath(); ctx.roundRect(-40, -19, 82, 38, 12); ctx.fill();
    ctx.fillStyle = '#e8e8e8'; star(-28, 0, 6);
  } else if (tier === 4) { // T-34: sloped green hull, red star
    wwTracks(86, 40, '#2e2e2e', k);
    ctx.fillStyle = shade('#4e6a3a'); ctx.beginPath(); ctx.moveTo(-42, -20); ctx.lineTo(30, -20); ctx.lineTo(46, -10); ctx.lineTo(46, 10); ctx.lineTo(30, 20); ctx.lineTo(-42, 20); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#c0392b'; star(-30, 0, 6);
  } else if (tier === 5) { // Tiger: huge boxy hull in dark yellow with green camo
    wwTracks(94, 46, '#4a4a4a', k);
    ctx.fillStyle = shade('#b8a468'); ctx.beginPath(); ctx.roundRect(-48, -23, 96, 46, 4); ctx.fill();
    ctx.fillStyle = '#6b7a3a'; for (const [cx, cy, w, h] of [[-38, -18, 22, 9], [-8, 8, 26, 10], [22, -20, 18, 8], [-30, 10, 14, 9]]) { ctx.beginPath(); ctx.ellipse(cx, cy, w / 2, h / 2, 0.3, 0, 7); ctx.fill(); }
  } else if (tier === 6) { // Specter: sleek violet hover hull with teal light strips
    ctx.fillStyle = shade('#4b3a7a'); ctx.beginPath(); ctx.moveTo(-44, -16); ctx.quadraticCurveTo(10, -30, 50, 0); ctx.quadraticCurveTo(10, 30, -44, 16); ctx.quadraticCurveTo(-52, 0, -44, -16); ctx.fill();
    ctx.strokeStyle = '#5effc8'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(-36, -10); ctx.quadraticCurveTo(10, -20, 40, 0); ctx.quadraticCurveTo(10, 20, -36, 10); ctx.stroke();
  } else if (tier === 7) { // Ion Strider: round pod on four walking legs
    const st = t.moving ? k * 2.2 : 0;
    ctx.strokeStyle = '#3a4250'; ctx.lineWidth = 6; ctx.lineCap = 'round';
    for (const [lx, ly, ph] of [[24, -18, 0], [24, 18, Math.PI], [-24, -18, Math.PI], [-24, 18, 0]]) {
      const sw = Math.sin(st + ph) * 10; ctx.beginPath(); ctx.moveTo(lx * 0.5, ly * 0.5); ctx.lineTo(lx + sw, ly * 1.6); ctx.stroke();
      ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(lx + sw, ly * 1.6, 5, 0, 7); ctx.fill();
    }
    ctx.fillStyle = shade('#6c7a8c'); ctx.beginPath(); ctx.ellipse(0, 0, 38, 28, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#9ad8ff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(0, 0, 30, 21, 0, 0, 7); ctx.stroke();
  } else if (tier === 8) { // Railhammer: long dark wedge with glowing blue seams
    wwTracks(100, 44, '#2a3440', k);
    ctx.fillStyle = shade('#2c333d'); ctx.beginPath(); ctx.moveTo(-50, -22); ctx.lineTo(36, -22); ctx.lineTo(56, 0); ctx.lineTo(36, 22); ctx.lineTo(-50, 22); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = `rgba(110,200,255,${0.6 + Math.sin(now * 6) * 0.3})`; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-44, -14); ctx.lineTo(30, -14); ctx.lineTo(44, 0); ctx.lineTo(30, 14); ctx.lineTo(-44, 14); ctx.stroke();
  } else if (tier === 9) { // Void Lancer: black crystal hull, violet edges
    ctx.fillStyle = shade('#1c1228'); ctx.beginPath(); ctx.moveTo(-46, 0); ctx.lineTo(-20, -26); ctx.lineTo(30, -18); ctx.lineTo(56, 0); ctx.lineTo(30, 18); ctx.lineTo(-20, 26); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#b07cff'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-46, 0); ctx.lineTo(56, 0); ctx.stroke();
  } else { // Starbreaker Dreadnought: white-gold flying fortress with engines
    for (const ey of [-20, 20]) { ctx.fillStyle = `rgba(255,170,80,${0.5 + Math.random() * 0.4})`; ctx.beginPath(); ctx.ellipse(-60, ey, 12 + Math.random() * 6, 6, 0, 0, 7); ctx.fill(); }
    ctx.fillStyle = shade('#e8e2d0'); ctx.beginPath(); ctx.moveTo(-54, -28); ctx.lineTo(30, -28); ctx.lineTo(64, 0); ctx.lineTo(30, 28); ctx.lineTo(-54, 28); ctx.lineTo(-46, 0); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#d4a83a'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = '#d4a83a'; ctx.fillRect(-40, -3, 80, 6);
    ctx.fillStyle = `rgba(120,220,255,${0.7 + Math.sin(now * 5) * 0.3})`; ctx.beginPath(); ctx.arc(-24, 0, 7, 0, 7); ctx.fill();
  }
  // crew peeking out of the back hatches
  const wob = t.moving ? Math.sin(k * 2) * 0.8 : 0, helm = tier <= 5 ? '#55603a' : tier === 10 ? '#d4a83a' : '#7a7aa0';
  wwHead(-24, -9, wob, helm); wwHead(-24, 9, -wob, helm);
  // ----- turret (aims on its own)
  ctx.rotate((t.ta ?? t.a) - t.a);
  const tc = { 1: '#8a7a50', 2: '#5a5e3a', 3: '#4f5c30', 4: '#425a30', 5: '#a8945a', 6: '#3a2c66', 7: '#55606e', 8: '#1f252d', 9: '#120a1c', 10: '#f3efe4' }[tier];
  const blen = [0, 30, 36, 40, 46, 56, 34, 30, 62, 50, 44][tier] - rc, bw = [0, 3, 3.5, 6, 6.5, 7.5, 9, 5, 6, 8, 9][tier];
  if (tier === 1) { // ring-mounted .50 cal with a beaver gunner
    ctx.fillStyle = '#333'; ctx.beginPath(); ctx.arc(0, 0, 11, 0, 7); ctx.fill();
    ctx.fillStyle = '#222'; ctx.fillRect(4, -1.5, blen, 3); ctx.fillRect(4, -5, 10, 10);
    wwHead(-2, 0, 0, '#55603a');
  } else {
    if (tier === 7) { // tesla coil
      ctx.fillStyle = tc; ctx.beginPath(); ctx.arc(0, 0, 15, 0, 7); ctx.fill();
      ctx.fillStyle = '#c8d0dc'; for (let j = 0; j < 3; j++) { ctx.beginPath(); ctx.arc(0, 0, 11 - j * 3, 0, 7); ctx.fill(); ctx.fillStyle = j % 2 ? '#c8d0dc' : '#8a96a6'; }
      ctx.fillStyle = '#9ad8ff'; ctx.beginPath(); ctx.arc(0, 0, 4 + Math.random() * 2, 0, 7); ctx.fill();
      ctx.fillStyle = '#444'; ctx.fillRect(8, -bw / 2, blen - 8, bw);
    } else {
      const tr = [0, 0, 13, 15, 16, 19, 16, 0, 17, 16, 20][tier];
      ctx.fillStyle = tc; ctx.beginPath();
      if (tier === 4 || tier === 5 || tier === 8) ctx.roundRect(-tr, -tr * 0.9, tr * 2, tr * 1.8, tier === 4 ? 8 : 3); else ctx.arc(0, 0, tr, 0, 7);
      ctx.fill();
      // barrel(s)
      const bc = tier >= 6 ? (tier === 6 ? '#2a1f4a' : tier === 8 ? '#3a4656' : tier === 9 ? '#2a1a3a' : '#c9b37a') : '#2e2e2e';
      ctx.fillStyle = bc;
      if (tier === 8) { ctx.fillRect(tr - 4, -6, blen, 3); ctx.fillRect(tr - 4, 3, blen, 3); ctx.fillStyle = `rgba(120,200,255,${0.5 + Math.random() * 0.5})`; ctx.fillRect(tr, -1.5, blen - 6, 3); }
      else if (tier === 6) { ctx.fillRect(tr - 6, -7, blen, 4); ctx.fillRect(tr - 6, 3, blen, 4); ctx.fillStyle = '#7dffb0'; ctx.beginPath(); ctx.arc(tr + blen - 8, 0, 4 + Math.sin(now * 9), 0, 7); ctx.fill(); }
      else ctx.fillRect(tr - 4, -bw / 2, blen, bw);
      if (tier === 5) { ctx.fillStyle = '#2e2e2e'; ctx.fillRect(tr - 4 + blen - 4, -bw / 2 - 2, 7, bw + 4); } // muzzle brake
      if (tier === 9) { ctx.strokeStyle = '#b07cff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(0, 0, tr + 6, tr * 0.5, now * 2, 0, 7); ctx.stroke(); ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(tr + blen - 4, 0, 5, 0, 7); ctx.fill(); }
      if (tier === 10) { ctx.fillStyle = '#ffd98a'; ctx.beginPath(); ctx.arc(tr + blen - 4, 0, 6 + Math.sin(now * 12) * 1.5, 0, 7); ctx.fill(); ctx.strokeStyle = '#d4a83a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 0, tr - 4, 0, 7); ctx.stroke(); }
      if (tier === 2) { ctx.fillStyle = '#3c4028'; ctx.fillRect(-8, -tr - 2, 12, 5); } // TOW launcher
      wwHead(-tr * 0.35, 0, 0, helm); // commander in the hatch
    }
  }
  ctx.restore();
  if (t.down && Math.random() < 0.3) parts.push({ x: t.x + (Math.random() - .5) * 24, y: t.y - 18, vx: (Math.random() - .5) * 20, vy: -40, life: 0.9, t: 0, c: '#777', s: 4 + Math.random() * 3 });
  const MX = vehHp('gunner');
  if (t.hp < MX) {
    ctx.fillStyle = '#0008'; ctx.fillRect(t.x - 30, t.y - 52 * sc, 60, 6);
    ctx.fillStyle = t.down ? '#ff8a3d' : '#b48be8'; ctx.fillRect(t.x - 30, t.y - 52 * sc, 60 * Math.max(0, t.hp) / MX, 6);
  }
  if (state.buddyMode === 'sleep' && !t.moving && !t.down) {
    ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#c9d6ff';
    ctx.fillText('z z z', t.x, t.y - 36 - Math.sin(now * 3) * 3);
  }
}
function star(x, y, R) { ctx.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? R * 0.42 : R; ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); }
function drawTruck(t) {
  ctx.save();
  ctx.translate(t.x, t.y); ctx.scale(vehScale(t), vehScale(t));
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath(); ctx.ellipse(0, 8, 44, 20, 0, 0, 7); ctx.fill();
  const bob = t.moving ? Math.sin(t.walk * 1.7) * 0.8 : 0;
  ctx.translate(0, bob - 4);
  ctx.rotate(t.a);
  // wheels
  ctx.fillStyle = '#222';
  for (const [wx, wy] of [[-24, -19], [-24, 13], [20, -19], [20, 13]]) { ctx.beginPath(); ctx.roundRect(wx - 7, wy, 14, 6, 2); ctx.fill(); }
  // bed (back) and cab (front)
  const paint = t.down ? '#8a5048' : '#d94c3a', trim = '#7a2418';
  ctx.fillStyle = trim; ctx.beginPath(); ctx.roundRect(-40, -17, 82, 34, 7); ctx.fill();
  ctx.fillStyle = '#8b5a2b'; ctx.beginPath(); ctx.roundRect(-37, -14, 40, 28, 3); ctx.fill(); // wooden bed floor
  ctx.strokeStyle = '#6b4220'; ctx.lineWidth = 1;
  for (let y = -8; y <= 8; y += 8) { ctx.beginPath(); ctx.moveTo(-37, y); ctx.lineTo(3, y); ctx.stroke(); }
  ctx.fillStyle = paint; ctx.beginPath(); ctx.roundRect(5, -15, 35, 30, 6); ctx.fill();            // cab
  ctx.fillStyle = '#b8e4ff'; ctx.beginPath(); ctx.roundRect(28, -12, 7, 24, 3); ctx.fill();         // windshield
  ctx.fillStyle = '#fff6b0'; ctx.fillRect(39, -13, 3, 6); ctx.fillRect(39, 7, 3, 6);                // headlights
  // your wood in the bed
  const logs = Math.min(1, state.carry / Math.max(1, cap())), n = Math.ceil(logs * 6);
  for (let i = 0; i < n; i++) {
    const lx = -33 + (i % 3) * 7, ly = -10 + Math.floor(i / 3) * 6;
    ctx.fillStyle = '#9c6a3a'; ctx.beginPath(); ctx.roundRect(lx - 2, ly - 2.5 - Math.floor(i / 3) * 2, 20, 5, 2.5); ctx.fill();
    ctx.fillStyle = '#e1b77e'; ctx.beginPath(); ctx.arc(lx + 18, ly - Math.floor(i / 3) * 2, 2.3, 0, 7); ctx.fill();
  }
  // four beaver heads: two in the bed, two driving
  const head = (hx, hy, k) => {
    const wob = t.moving ? Math.sin(t.walk * 2 + k) * 0.8 : 0;
    ctx.fillStyle = '#5e3a1a'; ctx.beginPath(); ctx.arc(hx - 3, hy - 5 + wob, 2.5, 0, 7); ctx.arc(hx - 3, hy + 5 + wob, 2.5, 0, 7); ctx.fill(); // ears
    ctx.fillStyle = '#9c6a3a'; ctx.beginPath(); ctx.arc(hx, hy + wob, 6.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#c8956a'; ctx.beginPath(); ctx.ellipse(hx + 4.5, hy + wob, 3, 3.5, 0, 0, 7); ctx.fill();          // muzzle
    ctx.fillStyle = '#1a0f08'; ctx.fillRect(hx + 1.5, hy - 3.2 + wob, 1.6, 1.6); ctx.fillRect(hx + 1.5, hy + 1.6 + wob, 1.6, 1.6); // eyes
  };
  head(-14, -7, 0); head(-14, 7, 1); head(18, -7, 2); head(18, 7, 3);
  ctx.restore();
  // smoking when wounded, HP bar when hurt
  if (t.down && Math.random() < 0.3) parts.push({ x: t.x + (Math.random() - .5) * 20, y: t.y - 16, vx: (Math.random() - .5) * 20, vy: -40, life: 0.9, t: 0, c: '#777', s: 4 + Math.random() * 3 });
  if (t.hp < vehHp('trucker')) {
    ctx.fillStyle = '#0008'; ctx.fillRect(t.x - 22, t.y - 40, 44, 5);
    ctx.fillStyle = t.down ? '#ff8a3d' : '#ff6b8a'; ctx.fillRect(t.x - 22, t.y - 40, 44 * t.hp / vehHp('trucker'), 5);
  }
  if (state.buddyMode === 'sleep' && !t.moving && !t.down) {
    ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#c9d6ff';
    ctx.fillText('z z z', t.x, t.y - 30 - Math.sin(now * 3) * 3);
  }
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
  if (b.job === 'warrior') {
    // gear shows on every warrior: armour plates, helmet (else the red headband), musket on the back,
    // and the best blade they have (glow saber > iron sword > wooden spear), thrust forward on a jab
    if (gearLv('armor')) { ctx.fillStyle = '#6b4a2a'; ctx.strokeStyle = '#3b2412'; ctx.lineWidth = 1; for (const py of [-7, 0, 7]) { ctx.beginPath(); ctx.roundRect(-12, py - 3, 16, 6, 2); ctx.fill(); ctx.stroke(); } }
    if (gearLv('musket')) { ctx.strokeStyle = '#3a2a1a'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(-16, -12); ctx.lineTo(10, 8); ctx.stroke(); ctx.strokeStyle = '#888'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(4, 3); ctx.lineTo(14, 11); ctx.stroke(); }
    if (gearLv('helm')) { ctx.fillStyle = '#9aa0a8'; ctx.beginPath(); ctx.arc(hx - 2, 0, 9, Math.PI / 2, Math.PI * 1.5); ctx.fill(); ctx.fillStyle = '#6d7279'; ctx.fillRect(hx - 3, -9, 3, 18); }
    else { ctx.fillStyle = '#d0453a'; ctx.fillRect(hx - 4, -10, 3.5, 20); }
    const ex = (b.jab || 0) * 14;
    ctx.lineCap = 'round';
    if (gearLv('saber')) {
      ctx.strokeStyle = 'rgba(120,220,255,0.35)'; ctx.lineWidth = 9; ctx.beginPath(); ctx.moveTo(6 + ex, 15); ctx.lineTo(44 + ex, 15); ctx.stroke();
      ctx.strokeStyle = '#e8fbff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(6 + ex, 15); ctx.lineTo(44 + ex, 15); ctx.stroke();
      ctx.strokeStyle = '#555'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(-4 + ex, 15); ctx.lineTo(6 + ex, 15); ctx.stroke();
    } else if (gearLv('sword')) {
      ctx.strokeStyle = '#d6dbe0'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(4 + ex, 15); ctx.lineTo(34 + ex, 15); ctx.stroke();
      ctx.strokeStyle = '#7a4b25'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(-6 + ex, 15); ctx.lineTo(3 + ex, 15); ctx.moveTo(3 + ex, 10); ctx.lineTo(3 + ex, 20); ctx.stroke();
    } else {
      ctx.strokeStyle = '#7a4b25'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-18 + ex, 15); ctx.lineTo(30 + ex, 15); ctx.stroke();
      ctx.fillStyle = '#9aa0a8';
      ctx.beginPath(); ctx.moveTo(29 + ex, 11); ctx.lineTo(41 + ex, 15); ctx.lineTo(29 + ex, 19); ctx.closePath(); ctx.fill();
    }
    if (gearLv('torch') && b.jab > 0.3) { ctx.fillStyle = Math.random() < 0.5 ? '#ffb347' : '#ffe14d'; ctx.beginPath(); ctx.arc(42 + ex, 15, 4 + Math.random() * 2, 0, 7); ctx.fill(); }
  }
  if (b.bow) {
    ctx.fillStyle = '#ff6fb0';
    ctx.beginPath(); ctx.moveTo(hx - 5, 0); ctx.lineTo(hx - 11, -7); ctx.lineTo(hx - 1, -6); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(hx - 5, 0); ctx.lineTo(hx - 11, 7); ctx.lineTo(hx - 1, 6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#d94f93'; ctx.beginPath(); ctx.arc(hx - 5, 0, 2.2, 0, 7); ctx.fill();
  }
  ctx.restore();
}

// zombie beaver: grey-green, arms out, red eyes, a ragged lurch; claws up out of the ground when it rises
function drawZombie(z) {
  ctx.save();
  if (z.rise < 1) { ctx.globalAlpha = z.rise; ctx.translate(0, (1 - z.rise) * 10); }
  if (z.dust) ctx.globalAlpha = Math.max(0, 1 - z.dust / 1.6);
  const fake = { x: z.x, y: z.y, a: z.a + Math.sin(now * 4 + z.lurch) * 0.12, walk: z.walk, moving: z.moving, chomp: z.bite };
  // arms reaching forward
  ctx.save(); ctx.translate(z.x, z.y - 4); ctx.rotate(fake.a);
  ctx.strokeStyle = '#4f6440'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  const reach = 26 + z.bite * 6 + Math.sin(now * 5 + z.lurch) * 2;
  ctx.beginPath(); ctx.moveTo(4, -10); ctx.lineTo(reach, -8); ctx.moveTo(4, 10); ctx.lineTo(reach - 2, 9); ctx.stroke();
  ctx.restore();
  drawBeaver(fake, 0.95, z.hurt > 0 ? '#c86a5a' : z.burnT > 0 ? '#8a6a3a' : '#6f8a5a');
  // red eyes and a stitch over the beaver's own face
  ctx.save(); ctx.translate(z.x, z.y - 4); ctx.rotate(fake.a); ctx.scale(0.95, 0.95);
  const hx = 15 + z.bite * 3;
  ctx.fillStyle = '#ff3b2a'; ctx.beginPath(); ctx.arc(hx + 3, -5, 2.2, 0, 7); ctx.arc(hx + 3, 5, 2.2, 0, 7); ctx.fill();
  ctx.strokeStyle = '#2b2b22'; ctx.lineWidth = 1.2; ctx.beginPath();
  for (let k = -8; k <= 0; k += 4) { ctx.moveTo(k - 2, -6); ctx.lineTo(k + 2, -2); }
  ctx.moveTo(-10, -4); ctx.lineTo(2, -4); ctx.stroke();
  ctx.restore();
  ctx.restore();
  if (z.hp < ZOMBIE_HP && !z.dust) {
    ctx.fillStyle = '#0008'; ctx.fillRect(z.x - 16, z.y - 34, 32, 4);
    ctx.fillStyle = '#9be36a'; ctx.fillRect(z.x - 16, z.y - 34, 32 * Math.max(0, z.hp) / ZOMBIE_HP, 4);
  }
}
// treasure chest: wood and gold, glowing and sparkling until opened
function drawChest(c) {
  const open = chestOpen(c), g = GEAR[c.i];
  ctx.save(); ctx.translate(c.x, c.y);
  if (!open) {
    const glow = 0.25 + Math.sin(now * 3) * 0.1;
    ctx.fillStyle = `rgba(255,215,80,${glow})`; ctx.beginPath(); ctx.arc(0, -8, 36, 0, 7); ctx.fill();
    if (Math.random() < 0.2) parts.push({ x: c.x + (Math.random() - .5) * 40, y: c.y - 10 - Math.random() * 20, vx: 0, vy: -20, life: 0.6, t: 0, c: '#fff3a0', s: 2.5 });
  }
  ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.beginPath(); ctx.ellipse(0, 6, 22, 7, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#7a4b25'; ctx.beginPath(); ctx.roundRect(-18, -14, 36, 20, 3); ctx.fill();          // box
  ctx.fillStyle = '#d9a52b'; ctx.fillRect(-18, -6, 36, 3); ctx.fillRect(-3, -14, 6, 20);              // gold bands
  if (open) { ctx.fillStyle = '#5e3a1a'; ctx.beginPath(); ctx.roundRect(-18, -30, 36, 10, 3); ctx.fill(); } // lid flipped back
  else { ctx.fillStyle = '#8b5a2b'; ctx.beginPath(); ctx.roundRect(-19, -22, 38, 10, [6, 6, 2, 2]); ctx.fill(); ctx.fillStyle = '#ffd23f'; ctx.fillRect(-3, -16, 6, 6); }
  ctx.restore();
  ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3; ctx.strokeStyle = '#3b2412';
  const lbl = open ? `${g.ic} found` : '❓ treasure';
  ctx.fillStyle = open ? '#e8d4b0' : '#ffd23f'; ctx.strokeText(lbl, c.x, c.y - 38); ctx.fillText(lbl, c.x, c.y - 38);
}
function drawMate(m) {
  drawBeaver(m, 0.85, '#a4683c');
  ctx.textAlign = 'center';
  if (m.st === 'wild') { // a small, quiet ♀ so several of them don't clutter the screen
    const bob = Math.sin(now * 3 + m.x) * 2;
    ctx.globalAlpha = 0.75; ctx.font = '900 15px Trebuchet MS, sans-serif'; ctx.fillStyle = '#ff7fbf';
    ctx.lineWidth = 3; ctx.strokeStyle = '#3b2412aa'; ctx.strokeText('♀', m.x, m.y - 26 + bob); ctx.fillText('♀', m.x, m.y - 26 + bob);
    ctx.globalAlpha = 1;
  } else if (m.heart > 0 || m.st === 'follow') {
    ctx.globalAlpha = m.st === 'follow' ? 0.8 : m.heart / 2;
    ctx.font = '13px sans-serif'; ctx.fillText('❤️', m.x + Math.sin(now * 3) * 6, m.y - 28 - (now * 20 % 10));
    ctx.globalAlpha = 1;
  }
  if (m.st === 'nest') {
    const room = nestHasRoom(m), f = Math.min(1, m.t / GESTATION);
    ctx.fillStyle = '#0008'; ctx.beginPath(); ctx.arc(m.x, m.y - 40, 13, 0, 7); ctx.fill();
    ctx.strokeStyle = room ? '#ff9ecf' : '#7fd3ff'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(m.x, m.y - 40, 13, -Math.PI / 2, -Math.PI / 2 + f * Math.PI * 2); ctx.stroke();
    ctx.font = '13px sans-serif'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff';
    ctx.fillText(room ? '🍼' : '🐟', m.x, m.y - 39); ctx.textBaseline = 'alphabetic';
  }
}

// Camera zoom (< 1 = zoomed out). The world viewport is the screen size divided by ZOOM.
let ZOOM = 0.82;
const zoomGoal = () => riding() ? 0.62 : 0.82; // pull back while you drive the Earth Mover, so you can see around it
const VW = () => W / ZOOM, VH = () => H / ZOOM;

function draw() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const sx = (Math.random() - .5) * shake, sy = (Math.random() - .5) * shake;
  const camX = player.x - VW() / 2 + sx, camY = player.y - VH() / 2 + sy;
  ctx.fillStyle = groundCol(Math.floor(player.x / CELL), Math.floor(player.y / CELL));
  ctx.fillRect(0, 0, W, H);
  ctx.scale(ZOOM, ZOOM);
  ctx.translate(-camX, -camY);

  const c0x = Math.floor(camX / CELL) - 2, c1x = Math.floor((camX + VW()) / CELL) + 2;
  const c0y = Math.floor(camY / CELL) - 2, c1y = Math.floor((camY + VH()) / CELL) + 3;

  // ground tiles, tinted by biome
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    ctx.fillStyle = groundCol(cx, cy);
    ctx.fillRect(cx * CELL - 0.5, cy * CELL - 0.5, CELL + 1, CELL + 1);
  }
  // ground decorations, per biome
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    const h = hash(cx, cy, 9), bi = pickBiome(cx, cy, 96);
    const px = (cx + hash(cx, cy, 10)) * CELL, py = (cy + hash(cx, cy, 11)) * CELL;
    if (bi === 'base') {
      if (h < 0.35) { ctx.fillStyle = 'rgba(30,70,20,0.13)'; ctx.beginPath(); ctx.ellipse(px, py, 20 + h * 40, 12 + h * 20, 0, 0, 7); ctx.fill(); }
      else if (h > 0.93) { ctx.fillStyle = h > 0.97 ? '#ffe36e' : '#f5f0ff'; ctx.beginPath(); ctx.arc(px, py, 2.5, 0, 7); ctx.fill(); }
    } else if (bi === 'N') {
      if (h < 0.3) { // snow drift
        ctx.fillStyle = 'rgba(150,175,200,0.35)'; ctx.beginPath(); ctx.ellipse(px + 3, py + 4, 22 + h * 30, 8 + h * 10, 0, 0, 7); ctx.fill();
        ctx.fillStyle = '#f7fafc'; ctx.beginPath(); ctx.ellipse(px, py, 22 + h * 30, 8 + h * 10, 0, 0, 7); ctx.fill();
      } else if (h > 0.88) { ctx.fillStyle = '#ffffff'; ctx.fillRect(px - 1, py - 4, 2, 8); ctx.fillRect(px - 4, py - 1, 8, 2); }
    } else if (bi === 'E') {
      if (h < 0.35) { ctx.fillStyle = 'rgba(110,75,35,0.25)'; ctx.beginPath(); ctx.ellipse(px, py, 18 + h * 30, 10 + h * 14, h * 3, 0, 7); ctx.fill(); }
      else if (h > 0.9) { ctx.fillStyle = '#6b4423'; ctx.beginPath(); ctx.ellipse(px, py, 3, 4.5, 0.4, 0, 7); ctx.fill(); ctx.fillStyle = '#8a5a2e'; ctx.beginPath(); ctx.ellipse(px + 7, py + 3, 2.5, 4, -0.3, 0, 7); ctx.fill(); }
    } else if (bi === 'W') {
      if (h < 0.4) { // fallen leaves
        for (let k = 0; k < 4; k++) {
          const p = AUTUMN[Math.floor(hash(cx, cy, 100 + k) * AUTUMN.length)];
          ctx.fillStyle = p[0]; ctx.beginPath();
          ctx.ellipse(px + (hash(cx, cy, 110 + k) - 0.5) * 34, py + (hash(cx, cy, 120 + k) - 0.5) * 24, 4, 2.2, hash(cx, cy, 130 + k) * 6, 0, 7); ctx.fill();
        }
      } else if (h > 0.93) { ctx.fillStyle = h > 0.965 ? '#e86aa8' : '#b58ce0'; ctx.beginPath(); ctx.arc(px, py, 3, 0, 7); ctx.fill(); }
    } else if (bi === 'S') {
      if (h < 0.22) { // murky puddle
        ctx.fillStyle = 'rgba(55,95,105,0.6)'; ctx.beginPath(); ctx.ellipse(px, py, 18 + h * 50, 9 + h * 22, 0, 0, 7); ctx.fill();
        ctx.fillStyle = 'rgba(200,230,235,0.25)'; ctx.beginPath(); ctx.ellipse(px - 6, py - 3, 7, 2, 0, 0, 7); ctx.fill();
      } else if (h < 0.4) { // reeds and cattails
        ctx.strokeStyle = '#6f8a3c'; ctx.lineWidth = 1.6;
        for (let k = 0; k < 5; k++) {
          const rx = px + (k - 2) * 4, rh = 14 + hash(cx, cy, 140 + k) * 10;
          ctx.beginPath(); ctx.moveTo(rx, py); ctx.lineTo(rx + (k - 2), py - rh); ctx.stroke();
          if (k % 2 === 0) { ctx.fillStyle = '#6b4423'; ctx.beginPath(); ctx.ellipse(rx + (k - 2), py - rh + 3, 1.8, 4, 0, 0, 7); ctx.fill(); }
        }
      }
    }
  }

  // river (smooth band), icy up north and murky down south
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const mix = (a, b2, t) => a.map((v, i) => Math.round(v + (b2[i] - v) * t));
  for (const pass of [0, 1]) {
    for (let cy = c0y - 1; cy <= c1y + 1; cy += 1) {
      const bi = biome(Math.round(riverXf(cy)), cy);
      let col = pass ? [61, 143, 196] : [201, 178, 122];
      col = mix(col, pass ? [150, 200, 228] : [232, 238, 244], bi.N);
      col = mix(col, pass ? [70, 112, 104] : [112, 104, 72], bi.S);
      ctx.strokeStyle = `rgb(${col.join(',')})`; ctx.lineWidth = pass ? CELL * 3 : CELL * 3 + 14;
      ctx.beginPath();
      ctx.moveTo((riverXf(cy) + 0.5) * CELL, (cy + 0.5) * CELL);
      ctx.lineTo((riverXf(cy + 0.5) + 0.5) * CELL, (cy + 1) * CELL);
      ctx.lineTo((riverXf(cy + 1) + 0.5) * CELL, (cy + 1.5) * CELL);
      ctx.stroke();
    }
    // dug canals: a round blob per cell, joined to every neighbouring water cell
    if (canals.size) for (let cy = c0y - 1; cy <= c1y + 1; cy++) for (let cx = c0x - 1; cx <= c1x + 1; cx++) {
      if (!canals.has(cx + ',' + cy)) continue;
      const bi = biome(cx, cy);
      let col = pass ? [61, 143, 196] : [201, 178, 122];
      col = mix(col, pass ? [150, 200, 228] : [232, 238, 244], bi.N);
      col = mix(col, pass ? [70, 112, 104] : [112, 104, 72], bi.S);
      ctx.strokeStyle = ctx.fillStyle = `rgb(${col.join(',')})`;
      const w = pass ? CELL * 0.95 : CELL * 0.95 + 14, x0 = (cx + 0.5) * CELL, y0 = (cy + 0.5) * CELL;
      ctx.lineWidth = w;
      ctx.beginPath(); ctx.arc(x0, y0, w / 2, 0, 7); ctx.fill();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (!isWater(cx + dx, cy + dy)) continue;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + dx * CELL, y0 + dy * CELL); ctx.stroke();
      }
    }
  }
  // every dam sits in its round pond, which is also its safe zone
  const nearDams = allDams().filter(d => Math.abs(d.x - player.x) < VW() + 900 && Math.abs(d.y - player.y) < VH() + 900);
  for (const d of nearDams) {
    ctx.fillStyle = '#c9b27a'; ctx.beginPath(); ctx.arc(d.x, d.y, d.r + 7, 0, 7); ctx.fill();
  }
  for (const d of nearDams) {
    ctx.fillStyle = '#3683b8'; ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 7); ctx.fill();
  }
  // shimmer
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 2;
  for (let cy = c0y; cy <= c1y; cy++) {
    const ph = (now * 0.8 + hash(0, cy, 5) * 6) % 3;
    const x = (riverXf(cy) + 0.5 + (hash(1, cy, 6) - 0.5) * 2) * CELL, y = (cy + ph / 3) * CELL;
    ctx.beginPath(); ctx.moveTo(x - 8, y); ctx.lineTo(x + 8, y); ctx.stroke();
  }
  for (const d of nearDams) drawDam(d);
  drawStormGround(c0x, c1x, c0y, c1y);
  for (const n of nurseries) if (Math.abs(n.x - player.x) < VW() && Math.abs(n.y - player.y) < VH()) drawNursery(n);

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

  for (const c of camps) drawCampGround(c);
  // rubble where the demolition crew blew up a cliff
  if (blasted.size) for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    if (!blasted.has(cx + ',' + cy) || isWater(cx, cy)) continue;
    for (let i = 0; i < 7; i++) {
      const px = (cx + 0.15 + hash(cx, cy, 90 + i) * 0.7) * CELL, py = (cy + 0.15 + hash(cx, cy, 100 + i) * 0.7) * CELL, rr = 3 + hash(cx, cy, 110 + i) * 5;
      ctx.fillStyle = i % 2 ? '#8d8d92' : '#76767c'; ctx.beginPath(); ctx.ellipse(px, py, rr, rr * 0.7, 0, 0, 7); ctx.fill();
    }
  }

  // y-sorted sprites
  const sprites = [];
  for (const c of camps) sprites.push({ y: c.y - 34, f: () => drawTent(c) });
  for (const h of hunters) sprites.push({ y: h.y, f: () => drawHunter(h) });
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
  for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
    const tr = terrain(cx, cy);
    if (tr === T_CLIFF) sprites.push({ y: (cy + 1) * CELL - 1, f: () => { drawCliff(cx, cy); drawCliffDamage(cx, cy); } });
  }
  for (const f of falling) sprites.push({ y: f.y, f: () => {
    const p = Math.min(1, (now - f.t0) / 0.7), e = p * p;
    const fade = Math.max(0, 1 - Math.max(0, (now - f.t0) / 0.7 - 1) / 0.6);
    ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.dir * e * Math.PI / 2 * 0.95); ctx.translate(-f.x, -f.y);
    drawTree(f, f.x, f.y, fade, 9);
    ctx.restore();
  } });
  for (let i = graves.length - 1; i >= 0; i--) if (now - graves[i].t0 > 60) graves.splice(i, 1);
  for (const g of graves) sprites.push({ y: g.y, f: () => {
    ctx.globalAlpha = Math.min(1, (60 - (now - g.t0)) / 5);
    ctx.font = '22px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('🪦', g.x, g.y);
    ctx.globalAlpha = 1;
  } });
  for (const t of vehicles) sprites.push({ y: t.kind === 'mover' ? t.y + MOVER_R : t.y, f: () => t.kind === 'mover' ? drawMover(t) : t.kind === 'harvester' ? drawHarvester(t) : t.kind === 'grinder' ? drawGrinder(t) : t.kind === 'gunner' ? drawWarWagon(t) : drawTruck(t) });
  for (const b of buddies) if (!isVehJob(b.job)) sprites.push({ y: b.y, f: () => {
    const sc = b.job === 'idle' ? 0.62 : b.job === 'warrior' ? 0.86 : 0.8;
    drawBeaver(b, sc, b.down ? '#7d6a5a' : b.job === 'warrior' ? '#8f5f33' : '#9c6a3a');
    if (b.down || (b.job !== 'idle' && state.buddyMode === 'sleep' && !b.moving)) {
      ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#c9d6ff';
      ctx.fillText(b.down && !inSafeZone(b.x, b.y) ? '🩹' : 'z z z', b.x, b.y - 24 - Math.sin(now * 3 + buddies.indexOf(b)) * 3);
    } else if (b.hp < maxHpOf(b)) {
      ctx.fillStyle = '#0008'; ctx.fillRect(b.x - 12, b.y - 30, 24, 4);
      ctx.fillStyle = '#ff6b8a'; ctx.fillRect(b.x - 12, b.y - 30, 24 * b.hp / maxHpOf(b), 4);
    }
  } });
  for (const m of state.females) sprites.push({ y: m.y, f: () => drawMate(m) });
  for (const l of leavers) sprites.push({ y: l.y, f: () => { ctx.save(); ctx.globalAlpha = Math.max(0, 1 - l.t / 4); drawBeaver(l, 0.85, '#a4683c'); ctx.restore(); } });
  for (const w of wolves) sprites.push({ y: w.y, f: () => {
    drawWolf(w);
    if (w.hp < WOLF_HP) {
      ctx.fillStyle = '#0008'; ctx.fillRect(w.x - 16, w.y - 34, 32, 4);
      ctx.fillStyle = '#ffb347'; ctx.fillRect(w.x - 16, w.y - 34, 32 * Math.max(0, w.hp) / WOLF_HP, 4);
    }
  } });
  for (const z of zombies) if (Math.abs(z.x - player.x) < VW() / 2 + 60 && Math.abs(z.y - player.y) < VH() / 2 + 60) sprites.push({ y: z.y, f: () => drawZombie(z) });
  for (const c of chests) if (Math.abs(c.x - player.x) < VW() / 2 + 80 && Math.abs(c.y - player.y) < VH() / 2 + 80) sprites.push({ y: c.y, f: () => drawChest(c) });
  for (const w of wasps) sprites.push({ y: w.y + 30, f: () => drawWasp(w) });
  for (const e of beasts) if (Math.abs(e.x - player.x) < VW() / 2 + 80 && Math.abs(e.y - player.y) < VH() / 2 + 80) sprites.push({ y: e.kind === 'gator' && e.st === 'lurk' ? e.y - 40 : e.y, f: () => drawBeast(e) });
  for (const e of eagles) {
    const sh = 0.35 - e.alt * 0.2, sw = 22 + e.alt * 10;
    ctx.fillStyle = `rgba(0,0,0,${sh})`; ctx.beginPath(); ctx.ellipse(e.x, e.y, sw, sw * 0.35, 0, 0, 7); ctx.fill();
  }
  player.logs = state.carry <= 0 ? 0 : Math.max(1, Math.ceil(Math.min(1, state.carry / cap()) * 6));
  const hurtFlash = now - hurtT < 0.15 ? '#d0453a' : null;
  const blink = now < invulnUntil && Math.floor(now * 12) % 2 === 0;
  if (!blink && !riding()) sprites.push({ y: player.y, f: () => drawBeaver(player, 1, hurtFlash) }); // in the Earth Mover you're drawn in its cab
  sprites.sort((a, b) => a.y - b.y);
  for (const s of sprites) s.f();

  drawMoverSmoke();
  for (const e of eagles) drawEagle(e);
  drawStormFx();
  drawWarFx();
  for (let i = booms.length - 1; i >= 0; i--) {
    const k = (now - booms[i].t0) / 0.5;
    if (k >= 1) { booms.splice(i, 1); continue; }
    const B = booms[i];
    const BR = B.r || BLAST_R;
    ctx.fillStyle = `rgba(255,220,120,${0.85 * (1 - k)})`; ctx.beginPath(); ctx.arc(B.x, B.y, BR * 0.3 + k * BR * 1.3, 0, 7); ctx.fill();
    ctx.strokeStyle = `rgba(255,140,40,${1 - k})`; ctx.lineWidth = 6 * (1 - k) + 1; ctx.beginPath(); ctx.arc(B.x, B.y, BR * 0.4 + k * BR * 1.6, 0, 7); ctx.stroke();
  }
  for (let i = bolts.length - 1; i >= 0; i--) { // musket tracers
    const B = bolts[i], k = (now - B.t0) / 0.18;
    if (k >= 1) { bolts.splice(i, 1); continue; }
    ctx.strokeStyle = `rgba(255,240,180,${1 - k})`; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(B.x1, B.y1); ctx.lineTo(B.x2, B.y2); ctx.stroke();
  }
  for (const m of bombs) { // a lobbed bomb on its arc, fuse sparking
    const k = m.t / 0.6, x = m.x0 + (m.x1 - m.x0) * k, y = m.y0 + (m.y1 - m.y0) * k - Math.sin(k * Math.PI) * 70;
    ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill();
    ctx.fillStyle = Math.random() < 0.5 ? '#ffe14d' : '#ff8a3d'; ctx.beginPath(); ctx.arc(x + 4, y - 6, 2.5, 0, 7); ctx.fill();
  }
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
  drawBuildGhost();
  drawNight(camX, camY);
  drawHunterSight();
  drawStormSky();

  // hurt vignette
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const hurtA = Math.max(0, 0.45 - (now - hurtT) * 1.2) + (player.hp < 30 ? 0.12 + Math.sin(now * 6) * 0.06 : 0);
  if (hurtA > 0) {
    const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(200,30,20,0)'); vg.addColorStop(1, `rgba(200,30,20,${hurtA})`);
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
  }

  // edge arrows: to the dam, and to the wild female
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const leadingHer = byState('follow').length > 0;
  // leading her home points at the main dam (that's where she nests); otherwise the nearest drop-off
  const tgt = nearestDam(player.x, player.y);
  edgeArrow(tgt.x, tgt.y, isFull() || leadingHer ? '#ff8a6b' : '#7fd3ff', 'DAM', isFull() || leadingHer, 1);
  // wild females: small faint arrows; only the nearest gets a distance label
  const wildF = byState('wild').filter(m => Math.abs(m.x - player.x) >= VW() / 2 || Math.abs(m.y - player.y) >= VH() / 2)
    .sort((p, q) => Math.hypot(p.x - player.x, p.y - player.y) - Math.hypot(q.x - player.x, q.y - player.y));
  chestArrow();
  if (byState('follow').length < FOLLOW_MAX) wildF.forEach((m, i) => edgeArrow(m.x, m.y, '#ff6fb0', i ? null : '♀', false, 0.5, 0.55));
}
function chestArrow() {
  let best = null, bd = 35 * CELL;
  for (const c of chests) { if (chestOpen(c)) continue; const d = Math.hypot(c.x - player.x, c.y - player.y); if (d < bd) { bd = d; best = c; } }
  if (best) edgeArrow(best.x, best.y, '#ffd23f', '❓', false, 0.6, 0.7);
}
function edgeArrow(wx, wy, col, name, urgent, size, alpha = 1) {
  const dx = wx - player.x, dy = wy - player.y, dd = Math.hypot(dx, dy);
  if (Math.abs(dx) < VW() / 2 && Math.abs(dy) < VH() / 2) return;
  ctx.save(); ctx.globalAlpha = alpha;
  const a = Math.atan2(dy, dx);
  const pulse = (urgent ? 1.4 * (1 + Math.sin(now * 8) * 0.25) : 1) * size;
  const R = Math.min(W / 2 - 40, H / 2 - 40);
  const ax = W / 2 + Math.cos(a) * R, ay = H / 2 + Math.sin(a) * R;
  ctx.save(); ctx.translate(ax, ay); ctx.rotate(a); ctx.scale(pulse, pulse);
  ctx.fillStyle = col; ctx.strokeStyle = '#1b2b3b'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-10, -11); ctx.lineTo(-5, 0); ctx.lineTo(-10, 11); ctx.closePath(); ctx.stroke(); ctx.fill();
  ctx.restore();
  if (name) {
    const fs = size < 0.7 ? 10 : 12, off = size < 0.7 ? 20 : 30;
    ctx.font = `900 ${fs}px Trebuchet MS, sans-serif`; ctx.textAlign = 'center';
    ctx.lineWidth = 3; ctx.strokeStyle = '#1b2b3b'; const lbl = `${name} ${fmt(dd / CELL * 3)}m`;
    ctx.strokeText(lbl, ax, ay + off); ctx.fillStyle = col; ctx.fillText(lbl, ax, ay + off);
  }
  ctx.restore();
}

// ---------- buddy command buttons at the dam ----------
// buttons under every dam: SLEEP / WORK for the family (whenever workers, warriors or vehicles are out),
// and UPGRADES below them, which opens the Family & Upgrades panel
function buddyIcons() {
  const out = [], fam = hasActiveFam();
  for (const d of allDams()) {
    if (fam) out.push(
      { mode: 'sleep', x: d.x - 30, y: d.y + 66, ic: '💤', lbl: 'SLEEP' },
      { mode: 'work',  x: d.x + 30, y: d.y + 66, ic: '🪓', lbl: 'WORK' });
    out.push({ mode: 'ups', x: d.x, y: d.y + (fam ? 122 : 66), ic: '🛠️', lbl: 'UPGRADES', d });
  }
  return out;
}
function setBuddyMode(mode) {
  if (state.buddyMode === mode) return;
  state.buddyMode = mode;
  for (const b of buddies) b.target = null;
  floatText(player.x, player.y - 40, mode === 'sleep' ? 'Family: nap time 💤' : 'Family: back to work! 🪓', mode === 'sleep' ? '#c9d6ff' : '#fff3a0', 16);
  save();
}
function iconAt(sx, sy) {
  const wx = sx / ZOOM + player.x - VW() / 2, wy = sy / ZOOM + player.y - VH() / 2;
  return buddyIcons().find(ic => Math.hypot(wx - ic.x, wy - ic.y) < ICON_R + 6) || null;
}
function drawBuddyIcons() {
  const hover = pointer ? null : mouseAt && iconAt(mouseAt.x, mouseAt.y);
  const open = !document.getElementById('panel').classList.contains('hidden');
  for (const ic of buddyIcons()) {
    if (Math.abs(ic.x - player.x) > VW() || Math.abs(ic.y - player.y) > VH()) continue;
    const here = ic.mode === 'ups' && Math.hypot(player.x - ic.d.x, player.y - ic.d.y) < ic.d.r;
    const on = ic.mode === 'ups' ? open && here : state.buddyMode === ic.mode;
    if (ic.mode === 'ups' && here && !open) { // gentle pulse so you notice it when you arrive
      ctx.strokeStyle = `rgba(255,217,138,${0.4 + Math.sin(now * 5) * 0.3})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(ic.x, ic.y, ICON_R + 6 + Math.sin(now * 5) * 2, 0, 7); ctx.stroke();
    }
    const r = ICON_R * (hover === ic ? 1.1 : 1);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.arc(ic.x, ic.y + 3, r, 0, 7); ctx.fill();
    ctx.fillStyle = on ? (ic.mode === 'sleep' ? '#4a5bb0' : ic.mode === 'ups' ? '#3f8f35' : '#d98a2b') : '#8a5a2e';
    ctx.strokeStyle = on ? '#fff3dc' : '#3b2412'; ctx.lineWidth = on ? 3 : 2;
    ctx.beginPath(); ctx.arc(ic.x, ic.y, r, 0, 7); ctx.fill(); ctx.stroke();
    ctx.font = `${Math.round(r * 0.95)}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.globalAlpha = on || (ic.mode === 'ups' && here) ? 1 : 0.7;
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
    const x = (wx - camX) * ZOOM, y = (wy - camY) * ZOOM;
    r *= ZOOM;
    if (x < -r || y < -r || x > W + r || y > H + r) return;
    const g = dctx.createRadialGradient(x, y, r * 0.25, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,0.95)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    dctx.fillStyle = g; dctx.beginPath(); dctx.arc(x, y, r, 0, 7); dctx.fill();
  };
  light(player.x, player.y, 210);
  for (const e of eagles) if (e.st !== 'circle') light(e.x, e.y - e.alt * 70, 60);
  for (const b of buddies) if (!isVehJob(b.job)) light(b.x, b.y, b.job === 'warrior' ? 110 : 80);
  for (const t of vehicles) { const mv = t.kind === 'mover'; light(t.x, t.y, mv ? 280 : t.kind === 'harvester' || t.kind === 'grinder' ? 130 : 100); light(t.x + Math.cos(t.a) * (mv ? 220 : 90), t.y + Math.sin(t.a) * (mv ? 220 : 90), mv ? 140 : 70); } // headlights
  for (const m of state.females) if (m.st !== 'wild') light(m.x, m.y, 80);
  for (const d of allDams()) light(d.x, d.y, d.r + 60);
  for (const c of camps) if (c.hunters.length) light(c.x, c.y, 170 + Math.sin(now * 9) * 6); // campfire
  for (const h of hunters) light(h.x, h.y, 70); // lantern
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(darkCv, 0, 0);
  ctx.restore();
  for (const w of wolves) drawWolfEyes(w, dk);
  for (const z of zombies) if (z.rise >= 1 && !z.dust) { // red eyes glow in the dark
    const c = Math.cos(z.a), sn = Math.sin(z.a), hx = 15 * 0.95;
    for (const side of [-4.5, 4.5]) { const ex = z.x + c * (hx + 3) - sn * side, ey = z.y - 5 + sn * (hx + 3) + c * side; ctx.fillStyle = `rgba(255,60,40,${dk * 0.3})`; ctx.beginPath(); ctx.arc(ex, ey, 5, 0, 7); ctx.fill(); }
  }
}

function drawDam(d) {
  const L = d.lv;
  const rows = Math.min(14, 1 + Math.floor(Math.sqrt(L) * 2));
  const width = damWidth(L);
  // logs lie across the water: drawn in the dam's own frame, rotated so the pond is "up"
  ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(Math.atan2(d.pd[1], d.pd[0]) + Math.PI / 2);
  const cx = 0, baseY = 14;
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
  ctx.restore();
  drawZoneRing(d.x, d.y, d.r);
  if (L > 0) {
    ctx.font = '900 14px Trebuchet MS, sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 4; ctx.strokeStyle = '#3b2412';
    const s = `${d.main ? 'THE DAM' : 'DAM ' + d.n} · LV ${L}`;
    ctx.strokeText(s, d.x, d.y + 40); ctx.fillStyle = '#ffd98a'; ctx.fillText(s, d.x, d.y + 40);
  }
}

function drawZoneRing(x, y, r) {
  ctx.font = '900 13px Trebuchet MS, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3;
  if (state.carry <= 0) {
    ctx.strokeStyle = `rgba(255,214,120,${0.35 + 0.3 * darkness()})`; ctx.setLineDash([4, 10]);
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    ctx.lineWidth = 4; ctx.strokeStyle = '#1b1b3b';
    ctx.strokeText('SAFE ZONE', x, y - r - 8); ctx.fillStyle = '#ffd678'; ctx.fillText('SAFE ZONE', x, y - r - 8);
  } else {
    const pz = 1 + Math.sin(now * 4) * 0.04;
    ctx.strokeStyle = 'rgba(127,255,160,0.7)'; ctx.setLineDash([10, 8]);
    ctx.beginPath(); ctx.arc(x, y, r * pz, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    ctx.lineWidth = 4; ctx.strokeStyle = '#1b3b20';
    const lbl = 'DROP WOOD · SAFE ZONE';
    ctx.strokeText(lbl, x, y - r - 8); ctx.fillStyle = '#7fffa0'; ctx.fillText(lbl, x, y - r - 8);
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

// ---------- map ----------
// A big overhead map. The world is a pure function of cell coords, so it's drawn straight from the
// same functions as the game: one buffer pixel per cell (or per few cells when zoomed far out),
// filled in a few rows per frame, then scaled up pixelated. The game pauses while it's open.
const mapEl = document.getElementById('map'), mapCv = document.getElementById('mapCv'), mctx = mapCv.getContext('2d');
const MAP_MIN = 0.8, MAP_MAX = 12;
let mapOpen = false, mapScale = 2, mapCx = 0, mapCy = 0; // CSS px per cell, view centre in cells
let mapBufs = [];   // [{ cv, img, x0, y0, step, w, h, row }] newest last; older ones show under it while it fills
const M_COL = {
  water: [74, 159, 216], cliff: [141, 141, 146], open: [126, 178, 90], cleared: [220, 194, 140],
  tree: TYPES.map(T => { const h = T.leaf.slice(1); return [0, 2, 4].map(i => Math.round(parseInt(h.substr(i, 2), 16) * 0.85)); }),
};
function mapCell(cx, cy) {
  if (isWater(cx, cy)) return M_COL.water;
  const k = cx + ',' + cy, bl = blasted.size && blasted.has(k);
  if (!bl && rawTerrain(cx, cy) === T_CLIFF) return M_COL.cliff; // rawTerrain: skip the memo so a big map doesn't flush it
  if ((Math.abs(cx - START_CX) <= 1 && Math.abs(cy) <= 1) || hash(cx, cy, 1) > 0.62 || campClearing(cx, cy)) return bl ? M_COL.cleared : M_COL.open;
  if (bl || state.felled.has(k)) return M_COL.cleared;
  const maxT = Math.min(5, 1 + Math.floor(Math.hypot(cx, cy) / 20));
  return M_COL.tree[Math.min(maxT, Math.floor(Math.pow(hash(cx, cy, 4), 1.4) * (maxT + 1)))];
}
function mapSize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1), w = mapCv.clientWidth, h = mapCv.clientHeight;
  if (mapCv.width !== Math.round(w * dpr) || mapCv.height !== Math.round(h * dpr)) { mapCv.width = Math.round(w * dpr); mapCv.height = Math.round(h * dpr); }
  return { w, h, dpr };
}
// start filling a fresh buffer for the current view
function mapRender() {
  const { w, h } = mapSize();
  const step = Math.max(1, Math.ceil(1 / mapScale)), pad = 1.15;
  const wc = Math.ceil(w / mapScale * pad / step), hc = Math.ceil(h / mapScale * pad / step);
  const x0 = Math.floor(mapCx - wc * step / 2), y0 = Math.floor(mapCy - hc * step / 2);
  const cv = document.createElement('canvas'); cv.width = wc; cv.height = hc;
  mapBufs.push({ cv, c: cv.getContext('2d'), img: new ImageData(wc, hc), x0, y0, step, w: wc, h: hc, row: 0 });
  if (mapBufs.length > 2) mapBufs.shift();
}
function mapFill() {
  const b = mapBufs[mapBufs.length - 1];
  if (!b || b.row >= b.h) return;
  const t0 = performance.now(), d = b.img.data, r0 = b.row;
  while (b.row < b.h && performance.now() - t0 < 14) {
    const cy = b.y0 + b.row * b.step + (b.step >> 1);
    for (let i = 0; i < b.w; i++) {
      const c = mapCell(b.x0 + i * b.step + (b.step >> 1), cy), o = (b.row * b.w + i) * 4;
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
    }
    b.row++;
  }
  b.c.putImageData(b.img, 0, 0, 0, r0, b.w, b.row - r0);
  if (b.row >= b.h && mapBufs.length > 1) mapBufs = [b]; // finished: drop the old one
}
const mapToScreen = (wx, wy, w, h) => [(wx / CELL - mapCx) * mapScale + w / 2, (wy / CELL - mapCy) * mapScale + h / 2];
function drawMap() {
  mapFill();
  const { w, h, dpr } = mapSize();
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  mctx.fillStyle = '#a9cf72'; mctx.fillRect(0, 0, w, h);
  mctx.imageSmoothingEnabled = false;
  for (const b of mapBufs) {
    const [sx, sy] = mapToScreen(b.x0 * CELL, b.y0 * CELL, w, h);
    mctx.drawImage(b.cv, sx, sy, b.w * b.step * mapScale, b.h * b.step * mapScale);
  }
  // the storm's region, tinted
  if (state.storm) {
    const col = { N: '210,230,255', E: '50,50,110', S: '110,135,115', W: '235,140,60' }[state.storm.k], st = 12;
    for (let sy = 0; sy < h; sy += st) for (let sx = 0; sx < w; sx += st) {
      const I = stormCell(Math.floor(mapCx + (sx + st / 2 - w / 2) / mapScale), Math.floor(mapCy + (sy + st / 2 - h / 2) / mapScale));
      if (I > 0.02) { mctx.fillStyle = `rgba(${col},${0.45 * I})`; mctx.fillRect(sx, sy, st, st); }
    }
  }
  // dams: safe ring, a log icon and a label
  for (const dm of allDams()) {
    const [x, y] = mapToScreen(dm.x, dm.y, w, h), rr = Math.max(7, dm.r / CELL * mapScale);
    mctx.fillStyle = 'rgba(127,255,160,0.25)'; mctx.strokeStyle = 'rgba(40,120,60,0.9)'; mctx.lineWidth = 2;
    mctx.beginPath(); mctx.arc(x, y, rr, 0, 7); mctx.fill(); mctx.stroke();
    mctx.fillStyle = '#8b5a2b'; mctx.strokeStyle = '#3b2412'; mctx.lineWidth = 1.5;
    mctx.beginPath(); mctx.roundRect(x - 9, y - 4, 18, 8, 4); mctx.fill(); mctx.stroke();
    const lbl = (dm.main ? '🏠 Home' : '🦫 Dam ' + dm.n) + ' · Lv' + dm.lv;
    mctx.font = '900 12px Trebuchet MS, sans-serif'; mctx.textAlign = 'center'; mctx.lineWidth = 3; mctx.strokeStyle = '#3b2412'; mctx.fillStyle = '#fff3dc';
    mctx.strokeText(lbl, x, y - Math.max(rr, 9) - 5); mctx.fillText(lbl, x, y - Math.max(rr, 9) - 5);
  }
  // treasure chests: ❓ until opened, then the gear's icon, faded
  for (const c of chests) {
    const [x, y] = mapToScreen(c.x, c.y, w, h);
    if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
    const open = chestOpen(c);
    mctx.globalAlpha = open ? 0.6 : 1;
    mctx.fillStyle = open ? '#e8d4b0' : '#ffd23f'; mctx.strokeStyle = '#3b2412'; mctx.lineWidth = 2;
    mctx.beginPath(); mctx.arc(x, y, 11, 0, 7); mctx.fill(); mctx.stroke();
    mctx.font = '13px sans-serif'; mctx.textAlign = 'center'; mctx.textBaseline = 'middle';
    mctx.fillText(open ? GEAR[c.i].ic : '❓', x, y + 1); mctx.textBaseline = 'alphabetic';
    mctx.globalAlpha = 1;
  }
  // you: a pulsing dot with a heading arrow (pinned to the edge if you're off the map view)
  let [px, py] = mapToScreen(player.x, player.y, w, h);
  px = Math.max(10, Math.min(w - 10, px)); py = Math.max(10, Math.min(h - 10, py));
  mctx.fillStyle = 'rgba(255,217,138,0.35)'; mctx.beginPath(); mctx.arc(px, py, 13 + Math.sin(performance.now() / 200) * 3, 0, 7); mctx.fill();
  mctx.save(); mctx.translate(px, py); mctx.rotate(player.a);
  mctx.fillStyle = '#ffd98a'; mctx.strokeStyle = '#3b2412'; mctx.lineWidth = 2;
  mctx.beginPath(); mctx.moveTo(11, 0); mctx.lineTo(-7, -7); mctx.lineTo(-3, 0); mctx.lineTo(-7, 7); mctx.closePath(); mctx.fill(); mctx.stroke();
  mctx.restore();
  mctx.font = '900 13px Trebuchet MS, sans-serif'; mctx.textAlign = 'left'; mctx.fillStyle = '#3b2412'; mctx.fillText('N ↑', 10, 20);
}
function setMap(open) {
  mapOpen = open;
  mapEl.classList.toggle('hidden', !open);
  if (open) {
    if (!document.getElementById('panel').classList.contains('hidden')) setPanel(true);
    document.getElementById('help').classList.add('hidden');
    if (gearMenuOpen) setGearMenu(false);
    mapCx = player.x / CELL; mapCy = player.y / CELL; mapBufs = []; mapRender();
    for (const k in keys) keys[k] = false;
  }
  last = performance.now();
}
function mapZoom(f, ax, ay) { // zoom by f, keeping screen point (ax, ay) fixed
  const { w, h } = mapSize(), ns = Math.max(MAP_MIN, Math.min(MAP_MAX, mapScale * f));
  if (ax !== undefined) { mapCx += (ax - w / 2) / mapScale - (ax - w / 2) / ns; mapCy += (ay - h / 2) / mapScale - (ay - h / 2) / ns; }
  mapScale = ns;
}
document.getElementById('mapBtn').onclick = () => setMap(true);
document.getElementById('mapX').onclick = () => setMap(false);
document.getElementById('mapIn').onclick = () => { mapZoom(1.6); mapRender(); };
document.getElementById('mapOut').onclick = () => { mapZoom(1 / 1.6); mapRender(); };
document.getElementById('mapMe').onclick = () => { mapCx = player.x / CELL; mapCy = player.y / CELL; mapRender(); };
// drag to pan, pinch or wheel to zoom; the detail is redrawn when you let go
const mapPtrs = new Map();
let pinch0 = 0;
mapCv.addEventListener('pointerdown', e => { mapCv.setPointerCapture(e.pointerId); mapPtrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY }); pinch0 = 0; });
mapCv.addEventListener('pointermove', e => {
  const p = mapPtrs.get(e.pointerId); if (!p) return;
  if (mapPtrs.size === 1) { mapCx -= (e.offsetX - p.x) / mapScale; mapCy -= (e.offsetY - p.y) / mapScale; }
  p.x = e.offsetX; p.y = e.offsetY;
  if (mapPtrs.size === 2) {
    const [a, b] = [...mapPtrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch0) mapZoom(d / pinch0, (a.x + b.x) / 2, (a.y + b.y) / 2);
    pinch0 = d;
  }
});
const mapUp = e => { if (mapPtrs.delete(e.pointerId) && !mapPtrs.size) mapRender(); pinch0 = 0; };
mapCv.addEventListener('pointerup', mapUp); mapCv.addEventListener('pointercancel', mapUp);
let wheelT = 0;
mapCv.addEventListener('wheel', e => { e.preventDefault(); mapZoom(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY); clearTimeout(wheelT); wheelT = setTimeout(mapRender, 150); }, { passive: false });
window.addEventListener('resize', () => { if (mapOpen) mapRender(); });

// ---------- loop ----------
let last = performance.now();
function frame(t) {
  const dt = Math.min(0.05, (t - last) / 1000); last = t;
  if (mapOpen) { drawMap(); requestAnimationFrame(frame); return; } // the world waits while you read the map
  if (gearMenuOpen) { requestAnimationFrame(frame); return; }        // and while you change gear
  update(dt);
  ZOOM += (zoomGoal() - ZOOM) * Math.min(1, dt * 2.5);
  draw();
  drawJoystick();
  requestAnimationFrame(frame);
}
refreshUI();
requestAnimationFrame(frame);

// debug hook for testing
window.__beaver = { updateGrinder, grindHalfW, grindDps, chewCliff, sizeOfLv, riding, moverBlocked, moverGrind, cliffDmg, openCliff, MOVER_SPEED, CLIFF_HP, vehStep, unlocked, assignVehicle, drawWarWagon, WW, wwTier, wwRange, buyVehUp, VUP, buyVehSize, crewOf, vehScale, foesNear, hitFoe, beasts, startStorm, endStorm, stormAt, stormCell, spawnBeast, fires, strikes, topples, windV, nurseries, nurserySpot, placeNursery, nurseryCost, damZone, isWater, setGearMenu, equipGear, equippedSum, vehCost, vehHp, truckBoost, buyVehUp, VUP, campOver, campDebt: () => campDebt, foundCamp, razeCamp, zombies, spawnHorde, spawnZombie, chests, openChest, GEAR, gearLv, jabDmg, buyGear, setMap, mapCell, vehicles, assignVehicle, harvDmg, blasted, byState, nestHasRoom, hunters, camps, huntCamp, hitHunter, fireMusket, shots, activeTrucks, cap, findPath, clearLine, kitCap, kitDmg, eagles, eagleTerritory, canals, outposts, digCanal, placeOutpost, canalSpot, outpostSpot, damAt, assign, spawnMate, famSize, popCap, leavers, biome, terrain, isCliff, setBuddyMode, buddyIcons, state, player, buy, UPS, wasps, popNest, treeAt, hasNest, wolves, buddies, inSafeZone, hurtBeaver, killKit, graves };
})();

# Dam Beaver: notes for working on this project

A "stupid, mindless" 2D browser game: a beaver chomps an infinite procedural forest, hauls wood to dams, grows a family and fends off wasps, wolves and eagles. The player-facing rules are in `README.md`. This file covers how the code works and how to change it safely.

- Live: https://sailormetz.github.io/beaver-dam/ (GitHub Pages, `main` branch, repo root)
- Repo: `sailormetz/beaver-dam` (public)

## Files

- `index.html`: all CSS, the HUD (day/night ring, stash, tree and family count, HP and carry bars), the Family & Upgrades `#panel`, the `#build` menu, and the `#helpBtn` ? button (bottom right) that toggles the `#help` card. It loads `game.js?v=<timestamp>`, plus the `#mapBtn` dam button and `#map` overlay.
- `game.js`: the whole game in one IIFE (about 2,000 lines), plain Canvas 2D. There is no build step, framework or dependency.
- `README.md`: player-facing mechanics. Keep it in step when gameplay changes.
- `scripts/pre-commit`: the cache-busting hook (see Deploying).

## Running and testing locally

- Serve the folder with `python3 -m http.server 5178` (`.claude/launch.json` has a `beaver` config for the browser pane), then open http://localhost:5178/.
- `?reset` wipes the save (cookies and localStorage) and starts a fresh game.
- `window.__beaver` is a debug hook. It exposes `state`, `player`, `buy`, `UPS`, `buddies`, `wolves`, `eagles`, `wasps`, `canals`, `outposts`, `assign`, `placeOutpost`, `canalSpot`, `outpostSpot`, `damAt`, `inSafeZone`, `eagleTerritory`, `treeAt`, `biome`, `terrain` and more. Tests are done by driving this from the browser console: teleport `player.x/y`, set `state.wood`, set `state.cycle` (≥60 is night), push fake `buddies`, and so on.
- The game saves on `beforeunload`, so a cookie you write by hand gets overwritten on reload. Use `?reset` or edit `state` live instead.
- **No page zoom on phones:** the viewport tag, `touch-action: manipulation` on everything (`none` on canvases) and `body { position: fixed }` stop browser zoom and scroll. `game.js` also blocks iOS `gesture*` events, multi-touch `touchmove` and fast double taps (it clicks the button itself, so a quick double tap still counts twice), and snaps back if `visualViewport.scale` > 1. `resize()` sizes from `documentElement.clientWidth/Height`, not `innerWidth`. Keep new UI inside these rules.
- Check phones at 375×812: touch uses a floating joystick, and the panel and build menu share the bottom of the screen.

## Deploying

Run `git commit` then `git push` to `main`. Pages updates in about a minute.

- Pages serves files with `max-age=600`, so `index.html` loads `game.js?v=N`. The pre-commit hook bumps `N` to the current Unix time on every commit, so players get the new code right away.
- The hook isn't installed by cloning. Install it with:

  ```bash
  cp scripts/pre-commit .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
  ```

- To confirm a deploy, poll `curl -s "https://sailormetz.github.io/beaver-dam/game.js?v=$RANDOM" | grep -q "<new symbol>"`.

## Saving (do not break players' saves)

- **Cookie `db_save`**: URI-encoded JSON of `wood, carry, total, felledCount, lv{teeth,carry,jaw,speed,spear,kteeth,kcarry,timber,dam}, hp, cycle, buddyMode, fam{idle,worker,warrior,trucker,harvester}, mates, fem[[st 0 wild|1 follow|2 nest, x, y, t], ...], px, py, kv, g`. `kv` is a save-format version (currently 1). `g` is the 10 warrior gear levels (0 = chest not opened), in `GEAR` order; saves without it load as all 0. `eq: [armorIdx, weaponIdx]` is the equipped loadout (−1 = empty); invalid or missing slots are refilled after `placeChests()` with the best-levelled found piece. Keep it small, because cookies ride along on every request.
- **localStorage `db_forest`**: the felled-tree map, one 256-bit bitmap per 16×16-cell chunk, base64-encoded (`encodeFelled`/`decodeFelled`). Felled trees never grow back.
- **localStorage `db_camps`**: razed and newly founded hunter camps (see Hunters).
- **localStorage `db_build`**: `{c: ['cx,cy', ...] canal cells, x: ['cx,cy', ...] blasted cliff cells, d: [[cx,cy,lv,pdx,pdy], ...] built dams, n: [[x,y,t], ...] nurseries}`. It's written when `buildDirty` is set, and on every save while any nursery exists (their timers tick).
- **Cookie `db_build_open`**: whether the build menu is open.
- **When to save**: every 4s, plus `beforeunload`, `pagehide` and `visibilitychange`.
- **Migrations live in `load()`**: old `lv.buddy` becomes workers, an old single `mate` object becomes a one-item `state.females`, the legacy `db_felled` cookie and the `dambeaver` localStorage key are read, old `db_build` dams without a level load as Lv1, and saves without `kv` reset `lv.kteeth` to 0 (one release copied it from `lv.teeth`). Always add a migration when renaming or removing saved fields.

## World model

- **Grid and seed:** `CELL = 56` px grid. Everything procedural is a pure function of cell coords via `hash(x, y, seed)` and value noise `vnoise`, so nothing about the world is stored except player changes (felled trees, canals, dams).
- **River:** runs north–south, centred on `riverXf(cy)`. `isWater(cx, cy)` is true for the river (±1 cell), canals, and any dam's pond (`inPond`).
- **Trees:** `treeAt(cx, cy)` returns a tree for about 62% of cells (`hash > 0.62` cells stay empty). The six `TYPES` (Sapling → Ancient) unlock with distance from the dam, and there are none in water, on cliffs, in the spawn clearing or on felled cells.
- **Cliffs:** `terrain`/`isCliff` (memoised) are impassable and get denser with distance. `cliffPush` handles collision.
- **Kit pathfinding:** all kit movement goes through `kitWalk(b, tx, ty, speed, dt, stop)`. It walks straight while `clearLine` sees no cliff, otherwise follows an A* path over cells (`findPath`, 8-way, no corner cutting, `NAV_MAX` node budget), cached on `b.nav` and re-planned when the goal moves 1.5 cells or every 3s. If no path is found it falls back to walking straight; workers then skip that tree (`b.skip`).
- **Biomes:** purely visual (`biome`, `pickBiome`, `groundCol`, `treeLook`): N snowy, E pines, S marsh/willows, W autumn. They blend in from about 18 to 90 cells out, and stats never change.
- **Map (`// ---------- map`):** `setMap(open)` (M, Esc, `#mapBtn`). While open, `frame()` skips `update`/`draw` (the game pauses) and calls `drawMap`. `mapCell(cx, cy)` colours one cell from the world functions (it uses `rawTerrain`, not the memoised `terrain`, so a big map doesn't flush `terrainMemo`). `mapRender()` starts a buffer at one pixel per cell (per `ceil(1/mapScale)` cells when zoomed out), and `mapFill()` fills it in about 14ms of rows per frame; the previous buffer stays underneath until the new one finishes. Dams, labels and the player arrow are drawn on top at full resolution. `mapScale` is CSS px per cell, from `MAP_MIN` 0.8 to `MAP_MAX` 12. Drag pans, pinch and wheel zoom, and the detail redraws on release.
- **Camera:** `ZOOM = 0.82`, with `VW()/VH()` giving the world-space viewport. Sprites are y-sorted each frame. Night is drawn as a separate darkness canvas, with light holes cut using `destination-out`.

## Core systems in `game.js` (search for the `// ----------` section headers)

- **Player:** `update()` handles movement (keys, mouse-hold, touch joystick), auto-chomp of trees in reach, carry and deposit, and healing.
  - Speed = 170 × 1.08^Zoomies × `SWIM` (1.6) in water × `weightMult()`.
  - The weight slowdown runs up to −45% at a full pouch, and Thicc Tail lowers it toward −30%.
- **Wood:** felling adds to `state.carry` up to `cap()`, and the excess spills. Entering any dam's ring deposits it into `state.wood` (the stash) × `damMult(dam lv)`. Upgrades and builds are paid from the stash.
- **Upgrades (`UPS`):**
  - The panel shows teeth, carry, jaw, speed, spear, kteeth, kcarry, timber and dam (hotkeys 1–9).
  - Price is `cost(u, l) = ceil(base × g^l)`.
  - **"Grow the Dam" acts on the dam you're standing in** (`curDam()`/`lvOf(u)`). The home dam's level is `state.lv.dam`, and a built dam's level is `outposts[i].lv`.
  - The panel (`#panel`) can only be open inside a safe zone. It opens from the 🛠️ button under each dam or with U (Esc closes), and `refreshUI` closes it when you leave the ring. It's full screen (`.pTop` header with `#pWood`, scrolling `#ups`). `section(id, title, open)` builds a collapsible `.sec` (open state in localStorage `db_secs`) with a `#sb_<id>` badge: fam, veh, you, kits, dam. `UPS` buttons go into you / kits (kteeth, kcarry, spear) / dam; the gear link is in kits. The badges count enabled buy buttons, filled at the end of `refreshUI`. While it's open, `#hud` and `#build` are hidden, and opening the build menu or map closes it.
- **Dams:**
  - `allDams()` returns the home dam at cell (0,0) plus `outposts`. Every dam is identical in function. Its safe ring and its pond are one circle: `damZone(lv)` = `DAM_R0` (150) × (1 + 0.1·lv), and `inPond` marks every cell whose centre is within it (−8px). `pd` is now only used to orient the dam's logs. Ponds are drawn as plain circles under the dams.
  - Each dam is a wood drop-off, a heal spot, a no-enemy zone (`pushOutOfZones`) and an upgrade spot. It also has SLEEP/WORK/UPGRADES buttons (`buddyIcons`), which are canvas buttons hit-tested by `iconAt`.
  - Fish capacity is `popCap() = 2 + 6 × (sum of all dam levels)`.
- **Build menu (`#build`, B):**
  - **Canal digging** (C) is a toggle. While on, every dry cell the player stands on that touches water becomes canal, at `CANAL_COST` = 100 each. Crossing a corner digs an extra connecting cell. Digging switches itself off at 0 wood or when the menu closes.
  - **New dam** (V) goes on the nearest dug canal cell, ≥12 cells from other dams, and costs 2000 × 1.8^n.
  - **Nursery** (N): `nurserySpot()` needs the player inside a dam circle, ≥40px from its edge, off the dam's logs (checked in the dam's `pd` frame) and its `buddyIcons`, ≥`NURSERY_GAP` (64) from other lodges, and under `NURSERY_PER_LV` (2) × dam lv lodges in that circle (`nurseriesAt`). Cost `nurseryCost()` = 5000 × 1.35^n. `updateNurseries` adds dt to each `t` while `famRoom()` > 0 and adds an idle kit at `NURSERY_T` = 4 × `CYCLE` (480s); with no fish `n.full` freezes the timer. `drawNursery` draws the lodge, a progress ring and the countdown (or the ghost while the build menu is open).
  - **Demolition** (X): `blastSpot()` picks the nearest cliff cell within 1.5 cells of the player that has 4-way water next to it. `placeBlast()` charges `BLAST_COST` (800) and queues a `blasts` entry. `updateBlasts` walks the 2-beaver crew in from the water cell, plants at `FUSE_AT` (1s) and runs it back out; `boom()` fires at `BOOM_AT` (3.5s): it adds the cell to `blasted`, clears kit paths, and hits everything within `BLAST_R` (100px) (enemies 120, beavers 30). `terrain()` treats `blasted` cells as open ground, `treeAt` keeps them tree-free, and the ground pass draws rubble there.
- **Family:**
  - Kits are counted by job in `state.fam` and live as objects in `buddies` (rebuilt by `syncBuddies`).
  - **Vehicle sizes and upgrades:** one vehicle per kind. `state.vsize` (0 = not built, up to `VEH_SIZE_MAX` 5) and `state.vlv` (upgrade levels 0–`VEH_MAX` 10), saved in `db_save` as `vh: [sizeT, sizeH, lvT, lvH]` (the same slots used to hold the number owned, so old saves turn N vehicles into size N). `buyVehSize(kind)` builds/grows it at a dam for `vehCost` = `VEH_BUILD` × 1.5^size; if it's out, it pulls `VEH[kind].kits` more kits from `crewPool()` or refuses. `crewOf(kind)` = kits × size. `assignVehicle(kind, ±1)` crews (needs `crewOf` kits) or parks. A wreck lowers `vsize` by 1. `syncVehicles` (load) sets size ≥ crewed/kits, tops the crew up from resting kits, else parks it. Each size counts as one old vehicle: `activeTrucks()` returns `vsize.trucker`, the harvester cuts `harvTrees()`×size trees at reach ×(1 + 0.3·(size−1)), `vehHp` × size, and `vehScale(t)` (1 + 0.16·(size−1)) scales drawing and the follow gaps. `truckBoost()` = 2 + 0.25·lv; harvester `harvPow` 1 + 0.2·lv, `harvTrees` 5 + lv/2, `harvReach` 70 + 4·lv. UI: `VUP` / `vehCards` / `refreshVeh` / `buyVehUp` (`vehUpCost` = `VEH_UP` × 1.6^lv).
  - **Vehicles (truckers and harvesters):** `fam.trucker` / `fam.harvester` count the crew (`crewOf`). They stay in `buddies` with job `trucker`/`harvester` (`isVehJob`) but aren't drawn, targeted or moved on their own: `vehicles` holds `{kind, x, y, a, hp, down, kits}`, rebuilt from them by `syncVehicles` on load, created/parked by `assignVehicle(kind, ±1)` (R / T toggle), driven by `updateTrucks` (trucks in a convoy behind the player via `kitWalk`; harvesters via `updateHarvester`), drawn by `drawTruck` / `drawHarvester`.
  - **Harvester:** stays `115px` ahead of the player along `player.a` (several fan out sideways 84px apart). After `playerIdle` > 0.8s each claims the nearest standing tree within 260px (`t.goal`) and drives to it. Every `HARV_CD` (0.25s) its cutter (38px ahead) hits up to `HARV_TREES` (5) trees within `HARV_REACH` (70) for `harvDmg()` = 4 + 4 × `dmg(lv.teeth)`; the wood goes into the player's pouch (`damage` with no `by`), so while `isFull()` (`t.full`) it neither cuts nor seeks trees. `HARV_HP` 480. `cap()` = pouch × (1 + `TRUCK_BOOST` 2 × `activeTrucks()`), where active means not wounded and not on SLEEP. Vehicles are wolf/eagle/hunter targets (`hurtTruck`, wounded at 50%, a wreck runs `killKit` on every kit aboard).
  - Jobs: `idle` rests at the nearest dam, `worker` chomps trees near the player into its own `b.carry` (cap `kitCap(lv.kcarry)`, damage `kitDmg(lv.kteeth)`; `damage`/`fell` take a `by` kit so the wood lands in its pouch, TIMBER chains included), then sets `b.hauling` and walks to `nearestDam`; any kit inside a dam ring deposits its pouch × `damMult`. Kit pouches aren't saved, `warrior` runs `warriorAI`. `assign(job, ±1)` moves one kit between jobs.
  - Global `state.buddyMode` is 'work' or 'sleep'; sleep sends everyone home.
  - Kits die permanently. At ≤ `WOUNDED` (50%) HP a kit is `down`: it limps home, stays targetable by wolves and eagles until inside a ring, and returns to work once fully healed. At 0 HP `killKit` removes it from `buddies` and `state.fam` and leaves a fading 🪦 (`graves`, not saved).
- **Female / births:**
  - `state.females` is a list; `byState(st)` filters it. `updateMate` keeps `WILD_N` (5) wild ones alive via `spawnMate`, each around a random dam, 14 to min(60, 22 + 2 × `state.mates`) cells out and spread apart.
  - Touching one makes her 'follow' (at most `FOLLOW_MAX` = 3, trailing in a line). Inside any dam ring she becomes 'nest' with her own spot (`nx, ny`, fanned out in an arc).
  - Nests gestate together for `GESTATION` = 120s. `nestHasRoom(m)` serves them in order: each needs fish for 2 kits on top of the ones ahead of her. Then `birth()` adds 2 idle kits and she walks off.
  - Wild females draw a small ♀; `edgeArrow` takes an alpha and draws them small and faint, with a label only on the nearest one off screen.
- **Wasps:** about 2.5% of non-sapling trees have nests (`hasNest`). Chomping one spawns 3–5 wasps that chase for 10s at 5 damage per sting. Warriors swat them.
- **Day/night:** `CYCLE` = 120s (60 day, 60 night), stored in `state.cycle`. At nightfall `spawnPack()` sends 3 wolves, plus 1 per 6 family members: 120 HP, 15 per bite, lunges, slowed to 0.7× in water, flee at dawn.
- **Eagles:**
  - Active day and night. `eagleTerritory(kx, ky)` places at most one per 20×20-cell chunk: none within about 22 cells of home, and more likely farther out. Territories overlapping a dam ring are skipped.
  - States: `circle` → `hunt` (a beaver comes within `EAGLE_AGGRO`) → `dive` (25 damage) → `perch` (0.7s on the ground) → `climb` → `hunt`.
  - They give up past `EAGLE_LEASH` from their territory or at a safe zone. They have 260 HP and can only be speared while low (`alt < 0.5`), so warriors guard the eagle's target while it's high. A killed territory stays empty for 4 minutes (`deadEagles`, not saved).
- **Hunters:**
  - Camps come from `huntCamp(kx, ky)` (memoised, one possible camp per 24×24-cell chunk, ≥ `HUNTER_MIN_D` 38 cells out, never on cliffs or near the river). `campClearing` keeps trees off the 5×5 cells around each camp (it's checked inside `treeAt`). Camps near the player live in `camps`, each with 2 `hunters`, and none spawn within a dam ring + 350. `huntCamp` checks `campOver` (chunk key → camp, or null when razed) before the procedural `rawCamp`. When a camp's last hunter dies, `razeCamp` removes it for good (its clearing stays open ground: `campClearing` checks both) and pushes a `CAMP_RESPAWN` (300s) timer onto `campDebt`; when one runs out, `foundCamp` puts a new camp in an empty chunk 2–3 chunks from the player, ≥1100px away and clear of dams. `campOver` and `campDebt` save to localStorage `db_camps` (`{o: [[key] | [key, cx, cy]], d: [secs]}`) when `campsDirty`.
  - States: `watch` (sweep the cone around the fire, stroll to posts) → `aim` (whole camp via `alertCamp`, `AIM_T` 1.3s or `AIM_CLOSE` 0.8s within 120px, locks the aim point `LOCK_T` 0.5s before firing; `drawAimLane` draws the telegraph: a lane narrowing onto the target plus a closing reticle, then frozen at `LANE_W` 22 and flashing) → `reload` (`RELOAD_T` 2.6s, chases) → `search` (walks to the last seen spot) → `return`. `hunterSees` = cone (`HUNTER_FOV` ±0.55 rad, `sightOf()` 340 or ×0.7 at night) + `clearLine` past cliffs, or within 55px. Leash 800 from camp.
  - `fireMusket` raycasts from the muzzle to the locked point and hits the first beaver target within `MUSKET_W` 16px of the line (30 for trucks) for `MUSKET_DMG` 40. Clubbing within 55px: `CLUB_DMG` 18 every 1.1s. `HUNTER_HP` 420; warriors attack via `hitHunter`.
  - Drawing: `drawCampGround`, `drawTent`, `drawHunter` (1.35× scale), and `drawHunterSight` (cones, aim lines, tracers), which runs after `drawNight` so the cones stay visible.
- **Weather (`// ---------- weather`):** `state.day` (days survived, saved as `dy`, +1 at each dawn in `updateCycle`) and `state.storm` (`{k: 'N'|'E'|'S'|'W', t: secs left}`, saved as `st: [k, t]`). Every `STORM_EVERY` (7) days `startStorm()` picks the strongest `biome().dir` weight at the player (the 4 direction weights before the distance blend) and runs for `CYCLE`; `endStorm()` sends `beasts` away. `stormCell(cx, cy)` = 0–1 intensity: that direction's weight × distance ramp 10→30 cells, remapped from 0.35–0.7, × `stormRamp()` (6s fade in/out). `stormAt`, `stormIs`, `frozenAt`, `floodAt` and `stormRamp` are function declarations on purpose, because `isWater`/`inWaterAt` call them and may run before the section. Effects:
  - N: `stormSlow` on land (`swim()` uses it, as does the player's speed); `inWaterAt` is false on frozen water. Ice is drawn in `drawStormGround`.
  - E: `strikes` (1s telegraph, 40 to beavers, 60 to foes via `hitFoe`), `fires` (Map of tree key → burn; 5s, then `felled`; spreads 30% to neighbours, capped at 24), vehicle `stormSlow(..., true)` in `updateTrucks`.
  - S: `isWater` adds `floodAt` cells (±3 from the river); dam healing × (1 − 0.5·I) for the player and kits.
  - W: `windA`/`windV()` push the player in `updateStorm` and kits in `kitWalk`; pouch leak; `topples` (1.2s warning, then pushed to `falling` with `storm: true`, so `onFallLanded` skips TIMBER).
  - Foes are one `beasts` array with `kind` and stats in `BEAST` (wolverine, bear, gator, raccoon). `stormSpawn` runs every `BEAST[kind].every` seconds while the player's intensity is > 0.4, off-screen in cells with intensity > 0.5. `updateBeasts`/`hitBeast`/`drawBeast` handle them; they're in `warriorAI`, `foesNear`, `hitFoe` and the torch burn list (gators only once surfaced). Gator: `lurk` → `grab` (`e.hold`, pinned, releases on 60 damage `e.taken`, 2s for the player, 8s for kits) → `rest` (3s, vulnerable). Raccoon: steals into `e.loot`, `flee`s and escapes at 1150px; killing it refunds 1.5× to `state.wood`.
  - UI: `#storm` HUD badge (`.in` when you're in it), `drawStormSky` (haze, fog, rain, snow, leaves, wind arrow, lightning flash), and a region tint in `drawMap`.
- **Zombies:** `zombies` (`spawnZombie`, `spawnHorde`, `updateZombies`, `hitZombie`, `drawZombie`). `ZOMBIE_HP` 220, `ZOMBIE_DMG` 6, `ZOMBIE_BITE_CD` 1.2, `ZOMBIE_SPEED` 70, `ZOMBIE_AGGRO` 650, `ZOMBIE_MAX` 90. Night hordes (`z.night`) spawn in `updateCycle` at dusk and midnight (`hordeTwo`), 760–960px off-screen, sized 6 + famSize/3 + 1.25 × `equippedSum()` (≤45); they crumble (`z.dust`) at dawn. Chest guards (`z.guard` = chest index) wander near their chest, leash 480, and sink away when you're 1700px off. Straight-line movement with `moveCollide` and `pushOutOfZones` (no pathfinding, on purpose); half speed in water. Not saved.
- **Warrior gear and chests:** `GEAR` (10 items: `id, slot` ('armor' or 'weapon', 5 each), `ic, nm, d` (cells from home), `base, ds`), `state.gear[i]` levels, `state.equip.{armor,weapon}` (GEAR index), `gearLv(id)` returns the level only if that piece is equipped (so every effect follows the loadout), `equippedSum()`, `gearCost(g, l)` = base × 1.55^(l−1), `buyGear(i)`. UI: the `#gearMenu` overlay (`setGearMenu`, `renderGearMenu`, `equipGear`; `#gearBtn` or G; pauses `frame()` like the map), with upgrades enabled only in a safe zone; the dam panel has a `.gearLink` row (`refreshGear`). `chests` are placed once by `placeChests()` (golden-angle spread, `d` cells out, a 3×3 clear of cliffs and water; `chestClear` keeps trees off them via `treeAt`). `updateChests` raises 4 + 2i guards within 750px and opens a chest within 44px (`openChest`). Effects: armor/thorns in `hurtBeaver(t, amt, src)` (pass the attacker as `src`), helm in `maxHpOf`, boots in `warriorAI` speed and jab cooldown, sword/saber in `jabDmg()`, saber cleave and torch (`f.burnT/burnDps`) on the jab, musket/bombs in `gearShots`, moss in `mossHeal`. `foesNear(x, y, r)` and `hitFoe(f, amt, from, air)` route damage to any foe type; `updateGearFx` runs bombs and burning. Map: chests drawn in `drawMap`; `chestArrow` points to the nearest unopened chest within 35 cells.
- **Warrior damage:** `spearDmg(l)` = 10 + 3l (linear, because enemies don't scale), `JAB_CD` 1.0s. Warriors within 160px of their foe go to a slot from `ringSlot`: the nearest `RING_N` (6) get evenly spaced slots at `RING_R` 38px, ordered by where each one stands and starting from a fixed `foe.ringBase` angle; extras wait at `RING_OUT_R` 74. `b.foe` records each warrior's target. `FOE_GUARD` (0.16s) on each foe (`foe.guardT`) caps jabs to about one per slot per second; wasps are exempt. A jab knocks a wolf back 120. Rough benchmarks: 4 lv0 warriors beat a 3-wolf pack in about 25s and lose 1. Against a hunter camp, 4 lv0 warriors lose; 6 at Sharper Spears 5 kill one hunter in about 11s, but most end up wounded (the ring keeps them all inside the hunters' 55px clubbing range).
- **Damage:** `hurtPlayer` does nothing inside a safe zone or while invulnerable. `faint()` sends you to the nearest dam with full HP, 2.5s of invulnerability and no loss of progress. `hurtBeaver(t, amt)` routes damage to the player or a kit.

## Conventions and preferences

- Keep it one HTML file plus one JS file, with no dependencies and no build step.
- The owner asks for features one at a time and plays mostly on a **phone** (mobile Chrome). Every UI change must work on touch and at 375px wide, with big tap targets.
- Balance is meant to be challenging. When adding an enemy or cost, state its numbers relative to the existing ones (e.g. eagles are tougher than wolves).
- After each change: test it in the browser via `window.__beaver`, update `README.md` if mechanics changed, commit, push, and confirm the live `game.js` contains the change.

# Dam Beaver

A stupid, mindless 2D web game: you are a beaver chomping an infinite forest, hauling wood back to your dam, and buying upgrades.

Play: https://sailormetz.github.io/beaver-dam/

- Desktop: WASD / arrows, 1-9 to buy upgrades, Q / E to make a kit a worker / warrior, U to open the Family & Upgrades panel, B for the build menu (C toggles canal digging, V new dam)
- Phone: hold & drag anywhere to steer
- The fuller your pouch, the slower you waddle (up to -45% when full; Thicc Tail lowers that to a -30% floor).
- Watch out for wasp nests (~2% of trees). Chomp one and a swarm chases you for 10s. You have 100 HP; each sting is 5. Heal at any dam. Faint and you just wake up at the nearest dam with everything you had.
- **Grow your family.** A female beaver waits somewhere in the wild (follow the pink ♀ arrow). Reach her and she follows you home; once she's at the dam she nests for a day (2 min) and has 2 kits, then wanders off and a new female appears, a bit farther out each time.
- Kits need fish: you start with room for 2 kits, and every dam level at any dam adds room for 6 more (like houses in Age of Empires). If the dam is full, the female waits until you grow it.
- Give kits jobs in the Family panel: 🪓 workers chomp trees near you into their own pouch (8 wood to start), waddle home to the nearest dam on their own once it's full (slowed up to 30% by the load), stash it at that dam's bonus, then hurry back to you. Kits find their way around cliffs. Upgrade them with 🪓 Kit Teeth and 🧺 Kit Pouches. A worker that dies loses what it was carrying. 🗡️ warriors carry wooden spears, escort you, swat wasps and fight wolves (Sharper Spears upgrades their jab). Unassigned kits rest at the dam.
- Day and night alternate every minute. At night a pack of wolves (3, plus one per 6 family members) hunts you and your family (15 dmg per bite). The dam's ring is always a safe zone: no wolves, no wasps, no damage. **Kits can die for good.** A kit hurt to half HP limps home to heal (and goes back to work once healed), but wolves and eagles can still catch it on the way; at 0 HP it dies, leaving a 🪦, and the only way to replace it is to find another female. Workers have 45 HP, warriors 80.
- Click the 💤 SLEEP / 🪓 WORK buttons under the dam to park the whole family safely at home or send them back out.
- **Build menu** (🔨 bottom left): dig canals off the river (100 wood a cell; switch digging ON and every cell you walk onto from the water becomes canal, until you switch it off or run out of wood) and drop **new dams** on your canals (2,000 wood, ×1.8 for each one after; at least 12 cells from any other dam). Every dam works exactly like the home dam: it starts at Lv1, has its own Grow the Dam upgrade (buy it while standing in that dam's ring), grows its own pond and safe zone, drops off wood at its own multiplier, heals you, and has SLEEP / WORK buttons. Every dam level anywhere adds fish for 6 more kits, the female nests at whichever dam you lead her to, and resting kits go home to the nearest dam.
- The Family & Upgrades panel only opens inside a dam's safe ring: tap the 🛠️ UPGRADES button under any dam (or press U). Walking out of the ring closes it.
- Water is a beaver highway: you and your family swim 60% faster in the river and canals. Wolves slow down in water.
- 🦅 **Eagles** are out day and night. Each one circles its own territory (more of them the farther you go; none near the home dam, and dams scare them off). Get too close and it screeches, hovers over you and dive-bombs for 25 damage, lands on its prey for a moment, then climbs and dives again until you leave its territory or reach a safe zone. 260 HP: warriors guard whoever it's hunting and can only spear it when it swoops low. A killed eagle's territory stays empty for 4 minutes.
- The farther from the dam, the more cliffs you'll find (impassable, go around).
- The world slowly changes look as you travel: snowy north, pine forest east, marshy south, colorful autumn woods west.
- Progress saves in browser cookies; the map of felled trees is stored in localStorage (packed bitmaps) so the forest never grows back. Add `?reset` to the URL to start over.

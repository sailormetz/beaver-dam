# Dam Beaver

A stupid, mindless 2D web game: you are a beaver chomping an infinite forest, hauling wood back to your dam, and buying upgrades.

Play: https://sailormetz.github.io/beaver-dam/

- Desktop: WASD / arrows, 1-7 to buy upgrades, U to toggle the panel
- Phone: hold & drag anywhere to steer
- The fuller your pouch, the slower you waddle (up to -45% when full; Thicc Tail lowers that to a -30% floor).
- Watch out for wasp nests (~2% of trees). Chomp one and a swarm chases you for 10s. You have 100 HP; each sting is 5. Heal at the dam. Faint and you just wake up at the dam with everything you had.
- Day and night alternate every minute. At night a pack of 3 wolves hunts you and your buddies (15 dmg per bite). The dam's ring is always a safe zone: no wolves, no wasps, no damage. Knocked-out buddies limp home and rest until morning.
- Click the 💤 SLEEP / 🪓 WORK buttons under the dam to park your helper beavers safely at home or send them back to chomping.
- The farther from the dam, the more cliffs you'll find (impassable, go around).
- The world slowly changes look as you travel: snowy north, pine forest east, marshy south, colorful autumn woods west.
- Progress saves in browser cookies; the map of felled trees is stored in localStorage (packed bitmaps) so the forest never grows back. Add `?reset` to the URL to start over.

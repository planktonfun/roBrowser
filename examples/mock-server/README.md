# Local Ragnarok protocol mock

This development-only server implements the minimum login, character selection,
map entry, walking, public chat echo, and basic monster combat packets used by
the local demo. Monsters chase and attack nearby players. It is not a production
server and does not persist accounts or character state to disk. It uses one
shared demo account, so connected clients see the same character roster.

1. Install Node.js 18 or newer.
2. From this directory, run `npm install` and then `npm start`.
3. Serve the repository over HTTP and open
   `examples/api-mock-server-frame.html`.

The mock listens on port `9000` and accepts the login, character, and map
connections on that WebSocket port. The example uses a local WebSocket URL for
HTTP pages and the matching forwarded HTTPS port when served from GitHub
Codespaces. In Codespaces, make port `9000` visible to the browser.

The demo logs in automatically as `demo` / `demo`. Select an empty character
slot to create a novice with a name, hairstyle, and hair color. Names must use
printable ASCII and be unique (case-insensitively); the mock has nine slots.
The shared roster survives reconnects while the mock server is running, but
resets when it restarts. Character deletion is not implemented.

Click a nearby monster to
attack; continuous attacks stop when you move, cancel the lock-on, or defeat
the target. Hits show damage and play the client animation sounds; defeated
monsters play their death animation before a replacement spawns. Monsters avoid
one another while chasing. Each defeated monster grants 25 base EXP and 20 job
EXP; the first base and job levels require 50 and 40 EXP respectively, with
requirements increasing each level. The mock updates the level and experience
bars, refills HP and SP on either base or job level-up, and plays level-up
effects. Each base level grants three stat points; each job level grants one
skill point. Spend stat points in the status window and skill points to raise
Bash up to level 10. Stats cost one point each: STR increases normal attack
damage, VIT increases maximum HP, and INT increases maximum SP. The other
stats can be raised but do not yet affect combat. Base levels also increase
maximum HP and SP. Progress survives reconnects until the server restarts.

Each monster drops one red potion. Click it to walk over and pick it up; it is
added to your potion stack with a pickup animation and disappears after 60
seconds if left on the floor. On death, choose return to save point to revive in place with full HP
(the mock does not implement save-point travel).

The character starts with 10 red potions in the usable inventory tab. Using one
restores up to 40 HP and consumes it; inventory survives reconnects until the
server restarts.
Sounds require the client audio to be enabled and the relevant assets to be
available.

The mock grants level 1 Bash and First Aid. The default shortcut bar binds Bash
(F1, then click an adjacent monster), First Aid (F2), and a red potion (F3).
You can drag skills and items to other slots; changes last for the current map
session only. Bash costs 8 SP and deals 20 plus 10 damage per skill level;
First Aid costs 3 SP and restores up to 5 HP. Bash uses a fallback hit animation and sound; First Aid,
potions, and revival show recovery effects. Healing amounts appear as green
numbers. Effects and sounds require the corresponding client settings and
assets; a first effect can take longer to appear while its STR and textures
load. SP is restored on revival, but does not regenerate. Other skills and
First Aid upgrades are not implemented.

Click the Demo Guide for a short explanation. To travel between Prontera and
Payon, step on the portal five tiles south of the arrival point, or click the
Travel Guide. The portal uses the existing Pneuma ground effect as a visual
fallback, so effects and their assets must be enabled to see it.

Click the Potion Merchant to buy red potions for 50 zeny or sell them for 25
zeny each; characters start with 500 zeny. Money and upgrades remain in memory
until the server restarts, as does the potion inventory.
Travel keeps your HP, SP, inventory and shortcuts for the current connection, but clears ground drops. Two simulated
novice players walk back and forth; they are local decorative bots, not shared
players and do not fight or chat. The mock does not validate map terrain for
its actors.

Map assets are still loaded from the configured remote client, so an internet
connection is required.

Run the packet builder tests with `npm test`.

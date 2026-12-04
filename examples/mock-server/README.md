# Local Ragnarok protocol mock

This development-only Ragnarok protocol mock runs in an elected browser host
and connects clients through PeerJS data channels. It is not a production
server and does not persist character state to disk.

1. Install Node.js 18 or newer.
2. Run `npm install` and `npm run build` in this directory. Rebuild the bundle
   whenever the mock or PeerJS demo code changes.
3. Serve the repository over HTTP (or HTTPS) and open
   `examples/api-mock-server-frame.html` in a WebRTC-capable browser.
4. To join the same room from another browser, open the same URL, optionally
   with the same `?room=my-room` parameter. The default room is shared by
   everyone using the default PeerJS signaling service. Use a unique room name
   to avoid collisions with other demos.

The first browser to claim the room ID hosts the mock; later browsers connect to
it. If the host leaves, a remaining client attempts to become the new host
without reloading the game. The host replicates world and session checkpoints
to clients, which use the most recent one to restore state and reconnect their
existing game streams. This experimental recovery is best-effort, not a
consensus protocol or an event-sourced log: actions or timer outcomes near the
failure can roll back or be lost, and a network partition can produce divergent
hosts. Host clock differences can also affect restored timers. If no usable
checkpoint is available, recovery stops instead of resetting the world. Voice
is disabled during a handoff and can be re-enabled afterward. Each connection
has an isolated mock account. Players on the same map can see each other, move, sit, chat, and
see basic attack, skill, pickup, death and revival animations. Movement and
presence are sent by the elected host; players on different maps are hidden.
Monsters, their health and AI, combat animations, and ground loot are shared
per map. The player who lands the killing blow receives the EXP, and the first
valid pickup receives the item. The host remains authoritative; accounts and
inventory are still per player. Checkpoints contain all player account data
and are sent to every peer; all participants can inspect or modify that data,
so this is not suitable for untrusted play.

PeerJS uses its public PeerServer for signaling (including a signaling
WebSocket); game packet traffic uses WebRTC data channels. Internet access and
working WebRTC connectivity are required. Some networks need TURN relay support,
which this demo does not configure. Game assets are also loaded remotely.

Map movement and direction inputs are sampled at approximately 60 Hz and sent
on a 100 ms accumulator tick, in order. Other inputs flush pending movement
first and are sent immediately; movement can wait up to one tick plus browser
scheduling delays. The accumulator catches up after timer throttling without
dropping queued input.

Voice chat is optional and off by default. Use **Enable voice** to grant
microphone access and speak directly to other opted-in players in the room;
**Disable voice** stops the microphone and disconnects media calls. This is
room-wide audio, not proximity voice. Microphone access requires HTTPS (or
localhost), a compatible browser, and permission; some networks require TURN.

For the legacy standalone WebSocket demo, run `npm start` and open
`examples/api-websocket-mock-frame.html`; it still uses port 9000 and its
existing shared in-memory roster. The PeerJS demo does not use that server.

The demo logs in automatically as `demo` / `demo`. Select an empty character
slot to create a novice with a name, hairstyle, and hair color. Names must use
printable ASCII and be unique (case-insensitively); the mock has nine slots.
Each PeerJS connection has its own roster, which survives game reconnects
while that peer connection remains open but resets on page reload or host loss. Character deletion is not implemented.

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
maximum HP and SP. Progress survives game reconnects on the same PeerJS connection.

Each monster drops one item using a two-stage loot roll: rarity is selected
first (common 60%, uncommon 25%, rare 10%, epic 4%, legendary 1%), then an
item is selected from that tier's pool. Common loot can include red potions;
higher tiers contain equipment. Pick items up with the usual ground-item
interaction. Equipment persists on the character, can be equipped from the
equipment inventory, and grants small STR or VIT bonuses while worn; STR raises
attack damage, while VIT raises maximum HP and reduces monster damage.
Uncollected loot disappears after 60 seconds. On death, choose return to save
point to revive in place with full HP (the mock does not implement save-point
travel).

The character starts with 10 red potions in the usable inventory tab. Using one
restores up to 40 HP and consumes it; inventory survives reconnects until the
PeerJS connection ends.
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
while the PeerJS connection remains open, as does the potion inventory.
Travel keeps your HP, SP, inventory and shortcuts for the current connection. Ground drops stay on their map for other
players until picked up or expired. Two simulated
novice players walk back and forth; they are decorative bots, not shared
players and do not fight or chat. The mock does not validate map terrain for
its actors.

Map assets are still loaded from the configured remote client, so an internet
connection is required.

Run the packet builder tests with `npm test`.

'use strict';

// Presence is authoritative on the elected host. A distinct visible entity ID
// is assigned per peer; each isolated mock account still uses its own local AID.
const core = require('./core');

function createWorld(checkpoint) {
	// Restoring must not mutate the checkpoint retained by another peer.
	if (checkpoint) checkpoint = JSON.parse(JSON.stringify(checkpoint));
	const players = new Map();
	const maps = new Map();
	let nextId = 6_000_000;
	let nextMonsterId = 7_000_000;
	let nextDropId = 8_000_000;

	function unref(timer) { if (timer && typeof timer.unref === 'function') timer.unref(); }
	function mapPlayers(mapName) {
		return [...players.values()].filter(entry => entry.session.mapName === mapName && entry.socket.readyState === 1);
	}
	function sendMap(map, packet) {
		for (const entry of mapPlayers(map.name)) entry.socket.send(packet);
	}
	function getMap(name, anchor) {
		let map = maps.get(name);
		if (!map) {
			map = { name, anchor: anchor.slice(), monsters: new Map(), dying: new Map(), items: new Map(), timer: null, tasks: new Map(), nextTaskId: 1 };
			core.spawnMonsters({ position: map.anchor, monsters: map.monsters });
			maps.set(name, map);
		}
		return map;
	}
	// Timed effects are data, not opaque timer handles, so a new authority can
	// resume them from an absolute deadline after restoring a checkpoint.
	function schedule(map, task) {
		const id = task.id;
		const delay = Math.max(0, task.at - Date.now());
		const timer = setTimeout(() => {
			map.tasks.delete(id);
			if (task.type === 'death') {
				const monster = task.monster;
				map.dying.delete(monster.id);
				const item = { id: nextDropId++, itemId: 501, position: monster.position.slice(), count: 1 };
				map.items.set(item.id, item);
				sendMap(map, Buffer.concat([vanish(monster.id, 1), core.groundItem(item)]));
				addTask(map, 'expiry', { itemId: item.id }, Date.now() + 60000);
				addTask(map, 'respawn', { monster }, Date.now() + 5000);
			} else if (task.type === 'expiry') {
				if (map.items.delete(task.itemId)) sendMap(map, core.itemDisappear(task.itemId));
			} else if (task.type === 'respawn') {
				const monster = task.monster;
				const position = core.findSpawnPosition({ position: map.anchor, monsters: map.monsters });
				if (!position) return;
				const next = { id: nextMonsterId++, job: monster.job, name: monster.name, hp: monster.maxHP, maxHP: monster.maxHP, position };
				map.monsters.set(next.id, next);
				sendMap(map, Buffer.concat([core.monsterEntry(next), core.monsterHP(next)]));
			}
		}, delay);
		map.tasks.set(id, { task, timer });
		unref(timer);
	}
	function addTask(map, type, data, at) {
		schedule(map, { id: map.nextTaskId++, type, at, ...data });
	}
	if (checkpoint) {
		if (checkpoint.version !== 1 || !Array.isArray(checkpoint.maps)) throw new Error('Invalid world checkpoint');
		nextId = checkpoint.nextId;
		nextMonsterId = checkpoint.nextMonsterId;
		nextDropId = checkpoint.nextDropId;
		for (const saved of checkpoint.maps) {
			const map = { name: saved.name, anchor: saved.anchor.slice(),
				monsters: new Map(saved.monsters.map(monster => [monster.id, monster])),
				dying: new Map((saved.dying || []).map(monster => [monster.id, monster])),
				items: new Map((saved.items || []).map(item => [item.id, item])),
				timer: null, tasks: new Map(), nextTaskId: saved.nextTaskId || 1 };
			maps.set(saved.name, map);
			for (const task of saved.tasks || []) schedule(map, task);
		}
	}

	function tickMap(map) {
		const active = mapPlayers(map.name).filter(entry => entry.session.playerHP > 0);
		const occupied = new Set([...map.monsters.values()].map(monster => monster.position.join(',')));
		for (const monster of map.monsters.values()) {
			const distance = entry => Math.max(Math.abs(entry.session.position[0] - monster.position[0]), Math.abs(entry.session.position[1] - monster.position[1]));
			const target = active.reduce((best, entry) => !best || distance(entry) < distance(best) ? entry : best, null);
			if (!target) continue;
			const dist = distance(target);
			if (dist > 1 && dist <= 8) {
				const choices = [];
				for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
					if (!x && !y) continue;
					const position = [monster.position[0] + x, monster.position[1] + y];
					const next = Math.max(Math.abs(target.session.position[0] - position[0]), Math.abs(target.session.position[1] - position[1]));
					if (position[0] >= 0 && position[1] >= 0 && position[0] <= 1023 && position[1] <= 1023 && next < dist && !occupied.has(position.join(','))) choices.push({ position, next });
				}
				choices.sort((a, b) => a.next - b.next);
				if (choices.length) {
					const from = monster.position;
					occupied.delete(from.join(','));
					monster.position = choices[0].position;
					occupied.add(monster.position.join(','));
					sendMap(map, core.monsterMove(monster.id, from, monster.position));
				}
			}
			else if (dist <= 1) {
				const damage = Math.min(5, target.session.playerHP);
				target.socket.send(Buffer.concat(core.monsterHit(target.socket, target.session, monster)));
				for (const entry of mapPlayers(map.name)) {
					if (entry !== target) entry.socket.send(core.entityAction(monster.id, target.session.worldId, damage, 0));
				}
				if (target.session.playerHP <= 0) active.splice(active.indexOf(target), 1);
			}
		}
	}
	function viewers(session) {
		if (!players.has(session.worldId) || players.get(session.worldId).session !== session) return [];
		return [...players.values()].filter(entry => entry.session !== session && entry.session.mapName === session.mapName);
	}
	function broadcast(session, packet) {
		for (const entry of viewers(session)) if (entry.socket.readyState === 1) entry.socket.send(packet);
	}
	function actor(session) {
		const character = session.character || {};
		return core.monsterEntry({ id: session.worldId, objecttype: 0, job: 0,
			head: character.head || 2, headPal: character.headPal || 0,
			position: session.position, dead: session.playerHP <= 0, sitting: session.sitting });
	}
	function vanish(id, type) {
		const payload = Buffer.alloc(5);
		payload.writeUInt32LE(id);
		payload[4] = type;
		return core.staticPacket(0x80, payload);
	}
	return {
		checkpoint() {
			return JSON.parse(JSON.stringify({ version: 1, nextId, nextMonsterId, nextDropId,
				maps: [...maps.values()].map(map => ({ name: map.name, anchor: map.anchor,
					monsters: [...map.monsters.values()], dying: [...map.dying.values()],
					items: [...map.items.values()], nextTaskId: map.nextTaskId,
					tasks: [...map.tasks.values()].map(entry => entry.task) })) }));
		},
		dispose() {
			for (const map of maps.values()) {
				clearInterval(map.timer);
				for (const entry of map.tasks.values()) clearTimeout(entry.timer);
				map.tasks.clear();
			}
			players.clear();
		},
		hasPlayer(session) { return players.get(session.worldId)?.session === session; },
		restorePlayer(session, socket) {
			if (players.has(session.worldId)) throw new Error('Duplicate restored player');
			const map = maps.get(session.mapName);
			if (!map) throw new Error('Restored player map is missing');
			players.set(session.worldId, { session, socket });
			if (!map.timer) { map.timer = setInterval(() => tickMap(map), 1000); unref(map.timer); }
		},
		allocate() { return nextId++; },
		prepare(session, anchor) {
			const map = getMap(session.mapName, anchor);
			session.monsters = map.monsters;
			session.groundItems = map.items;
			return [
				...[...map.monsters.values(), ...map.dying.values()].flatMap(monster => [core.monsterEntry(monster), core.monsterHP(monster)]),
				...[...map.items.values()].map(core.groundItem)
			];
		},
		spawnPosition(base, id) {
			// Keep nearby arrivals distinct, including after a map transition.
			const offsets = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
			const offset = offsets[(id - 6_000_000) % offsets.length];
			return [base[0] + offset[0], base[1] + offset[1]];
		},
		join(session, socket) {
			const existing = players.get(session.worldId);
			if (existing && existing.session === session) return;
			if (existing) this.leave(existing.session);
			// Send existing actors only after the joining client's map has loaded.
			for (const entry of players.values()) {
				if (entry.session.mapName !== session.mapName || entry.socket.readyState !== 1) continue;
				socket.send(actor(entry.session));
				entry.socket.send(actor(session));
			}
			players.set(session.worldId, { session, socket });
			const map = maps.get(session.mapName);
			if (map && !map.timer) {
				map.timer = setInterval(() => tickMap(map), 1000);
				unref(map.timer);
			}
		},
		leave(session) {
			if (!players.has(session.worldId) || players.get(session.worldId).session !== session) return;
			// Type 2 removes the entity immediately, including on a rapid return.
			broadcast(session, vanish(session.worldId, 2));
			players.delete(session.worldId);
			const map = maps.get(session.mapName);
			if (map && !mapPlayers(map.name).length) {
				clearInterval(map.timer);
				map.timer = null;
			}
		},
		move(session, from, to) { broadcast(session, core.monsterMove(session.worldId, from, to)); },
		stop(session) { broadcast(session, core.stopMove(session.worldId, session.position)); },
		direction(session, head, dir) {
			const payload = Buffer.alloc(7);
			payload.writeUInt32LE(session.worldId, 0);
			payload.writeUInt16LE(head, 4);
			payload[6] = dir;
			broadcast(session, core.staticPacket(0x9c, payload));
		},
		chat(session, text) {
			const id = Buffer.alloc(4); id.writeUInt32LE(session.worldId);
			broadcast(session, core.variablePacket(0x8d, Buffer.concat([id, text])));
		},
		action(session, action) { broadcast(session, core.entityAction(session.worldId, 0, 0, action)); },
		effect(session, effectId) {
			const payload = Buffer.alloc(8);
			payload.writeUInt32LE(session.worldId, 0);
			payload.writeInt32LE(effectId, 4);
			broadcast(session, core.staticPacket(0x1f3, payload));
		},
		monsterAttack(session, monster, damage) {
			broadcast(session, Buffer.concat([
				core.entityAction(session.worldId, monster.id, damage, 0), core.monsterHP(monster)
			]));
		},
		monsterKilled(session, monster) {
			const map = maps.get(session.mapName);
			if (!map || !map.monsters.delete(monster.id)) return;
			map.dying.set(monster.id, monster);
			addTask(map, 'death', { monster }, Date.now() + 600);
		},
		pickedUp(session, id) {
			broadcast(session, Buffer.concat([core.entityAction(session.worldId, id, 0, 1), core.itemDisappear(id)]));
		},
		skill(session, id, level, monster, damage) {
			if (id === 142) {
				const payload = Buffer.alloc(13);
				payload.writeUInt16LE(id, 0); payload.writeInt16LE(level, 2);
				payload.writeUInt32LE(session.worldId, 4); payload.writeUInt32LE(session.worldId, 8);
				payload[12] = 1;
				broadcast(session, core.staticPacket(0x11a, payload));
			}
			else {
				const payload = Buffer.alloc(29);
				payload.writeUInt16LE(id, 0); payload.writeUInt32LE(session.worldId, 2);
				payload.writeUInt32LE(monster.id, 6);
				payload.writeUInt32LE(Date.now() >>> 0, 10);
				payload.writeInt32LE(500, 14); payload.writeInt32LE(500, 18);
				payload.writeInt16LE(damage, 22); payload.writeInt16LE(level, 24); payload.writeInt16LE(1, 26);
				broadcast(session, Buffer.concat([core.staticPacket(0x114, payload), core.monsterHP(monster)]));
			}
		},
		death(session) { broadcast(session, vanish(session.worldId, 1)); },
		revive(session) {
			const payload = Buffer.alloc(6); payload.writeUInt32LE(session.worldId);
			broadcast(session, core.staticPacket(0x148, payload));
		},
		tick(mapName) { const map = maps.get(mapName); if (map) tickMap(map); },
		sendName(session, socket, id) {
			const target = players.get(id);
			if (!target || !players.has(session.worldId) || target.session.mapName !== session.mapName) return false;
			const payload = Buffer.alloc(28);
			payload.writeUInt32LE(id, 0);
			payload.write((target.session.character && target.session.character.name) || 'Mock Novice', 4, 24, 'ascii');
			socket.send(core.staticPacket(0x95, payload));
			return true;
		}
	};
}
module.exports = { createWorld };

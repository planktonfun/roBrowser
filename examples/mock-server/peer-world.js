'use strict';

// Presence is authoritative on the elected host. A distinct visible entity ID
// is assigned per peer; each isolated mock account still uses its own local AID.
const core = require('./core');

function createWorld() {
	const players = new Map();
	let nextId = 6_000_000;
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
		allocate() { return nextId++; },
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
		},
		leave(session) {
			if (!players.has(session.worldId) || players.get(session.worldId).session !== session) return;
			// Type 2 removes the entity immediately, including on a rapid return.
			broadcast(session, vanish(session.worldId, 2));
			players.delete(session.worldId);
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
		skill(session, id, level) {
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
				payload.writeUInt32LE(Date.now() >>> 0, 10);
				payload.writeInt32LE(500, 14); payload.writeInt32LE(500, 18);
				payload.writeInt16LE(level, 24); payload.writeInt16LE(1, 26);
				broadcast(session, core.staticPacket(0x114, payload));
			}
		},
		death(session) { broadcast(session, vanish(session.worldId, 1)); },
		revive(session) {
			const payload = Buffer.alloc(6); payload.writeUInt32LE(session.worldId);
			broadcast(session, core.staticPacket(0x148, payload));
		},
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

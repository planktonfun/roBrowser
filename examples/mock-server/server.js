'use strict';

const http = require('node:http');
const { WebSocketServer } = require('ws');

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 9000);
const MAP_NAME = 'prontera.gat';
const ACCOUNT_ID = 2_000_001;
const CHARACTER_ID = 2_000_002;
const AUTH_CODE = 12_345;

// On the map server the player entity is identified by the account ID: the
// client stores the raw AID packet sent on map entry as Session.Character.GID
// and looks the player up by that ID in ZC.NOTIFY_ACT / ZC.STOPMOVE. Using
// CHARACTER_ID here makes the client drop every combat packet (unknown
// source entity), so attack animations and floating damage never display.
const PLAYER_GID = ACCOUNT_ID;
const ATTACK_DELAY_MS = 500;

const httpServer = http.createServer((request, response) => {
	response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
	response.end('roBrowser development mock server\n');
});
const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const sessions = new WeakMap();
let nextMonsterId = 3_000_000;

httpServer.on('upgrade', (request, socket, head) => {
	const match = /^\/(?:127\.0\.0\.1|localhost):(6900|6121|5121)\/?$/.exec(
		new URL(request.url, 'http://localhost').pathname
	);

	if (!match) {
		socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
		socket.destroy();
		return;
	}

	webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
		sessions.set(webSocket, {
			role: { 6900: 'login', 6121: 'character', 5121: 'map' }[match[1]],
			position: [150, 150],
			playerHP: 100,
			moveTimer: null,
			monsterTimer: null,
			attackTimer: null,
			monsters: new Map()
		});
		webSocketServer.emit('connection', webSocket, request);
	});
});

webSocketServer.on('connection', (webSocket) => {
	webSocket.on('message', (message) => {
		try {
			handlePackets(webSocket, Buffer.from(message));
		}
		catch (error) {
			console.error('[mock] Invalid client packet:', error.message);
			webSocket.close(1003, 'Unsupported packet');
		}
	});

	webSocket.on('close', () => {
		const session = sessions.get(webSocket);
		if (session.moveTimer) {
			clearTimeout(session.moveTimer);
		}
		if (session.monsterTimer) {
			clearInterval(session.monsterTimer);
		}
		stopAttacking(session);
	});
});

function handlePackets(webSocket, data) {
	const session = sessions.get(webSocket);
	let offset = 0;

	while (offset < data.length) {
		if (data.length - offset < 2) {
			throw new Error('truncated packet header');
		}

		const id = data.readUInt16LE(offset);
		const length = packetLength(session.role, id, data, offset);
		if (length < 2 || offset + length > data.length) {
			throw new Error(`invalid packet length for 0x${id.toString(16)}`);
		}

		const packet = data.subarray(offset, offset + length);
		handlePacket(webSocket, session, id, packet);
		offset += length;
	}
}

function packetLength(role, id, data, offset) {
	if ((role === 'login' && id === 0x64) ||
	    (role === 'character' && id === 0x65) ||
	    (role === 'map' && id === 0x022d)) {
		return { 0x64: 55, 0x65: 17, 0x022d: 19 }[id];
	}

	if (role === 'character') {
		switch (id) {
			case 0x66: return 3;
			case 0x187: return 6;
		}
	}

	if (role === 'map') {
		switch (id) {
			case 0x0437: return 5;
			case 0x0369: return 7;
			case 0x035f: return 6;
			case 0x096a: return 6;
			case 0x007e: return 6;
			case 0x007d: return 2;
			case 0x0118: return 2;
			case 0x0082: return 2;
			case 0x018a: return 4;
			case 0x00f3: return data.length - offset >= 4 ? data.readUInt16LE(offset + 2) : 0;
		}
	}

	throw new Error(`unexpected packet 0x${id.toString(16)} for ${role} server`);
}

function handlePacket(webSocket, session, id, packet) {
	switch (session.role) {
		case 'login':
			if (id === 0x64) {
				console.log('[login] Accepted demo account');
				webSocket.send(acceptLogin());
			}
			break;

		case 'character':
			if (id === 0x65) {
				const enter = Buffer.alloc(4);
				enter.writeUInt32LE(ACCOUNT_ID);
				sendRawAndPacket(webSocket, enter, acceptCharacterList());
			}
			else if (id === 0x66) {
				console.log('[character] Selected demo novice');
				webSocket.send(zoneServerInfo());
			}
			break;

		case 'map':
			if (id === 0x022d) {
				const aid = Buffer.alloc(4);
				aid.writeUInt32LE(PLAYER_GID);
				sendRawAndPacket(webSocket, aid, acceptMapEntry(session.position));
				console.log('[map] Character entered', MAP_NAME);
			}
			else if (id === 0x007d) {
				webSocket.send(Buffer.concat([
					statusChange(5, 100),
					statusChange(6, 100),
					...spawnMonsters(session)
				]));
				startMonsterAI(webSocket, session);
			}
		else if (id === 0x0437) {
				stopAttacking(session);
				const destination = unpackMove(packet, 2);
				const distance = Math.max(
					Math.abs(destination[0] - session.position[0]),
					Math.abs(destination[1] - session.position[1])
				);

				if (session.moveTimer) {
					clearTimeout(session.moveTimer);
				}

				webSocket.send(playerMove(PLAYER_GID, session.position, destination));
				session.position = destination;
				session.moveTimer = setTimeout(() => {
					session.moveTimer = null;
					if (webSocket.readyState === 1) {
						webSocket.send(stopMove(PLAYER_GID, session.position));
					}
				}, Math.max(150, distance * 150));
				session.moveTimer.unref();
			}
			else if (id === 0x0369) {
				stopAttacking(session);
				const action = packet[6];
				if (action === 0 || action === 7) {
					const target = packet.readUInt32LE(2);
					if (attackMonster(webSocket, session, target) && action === 7) {
						session.attackTimer = setInterval(() => {
							if (!attackMonster(webSocket, session, target)) stopAttacking(session);
						}, ATTACK_DELAY_MS);
						session.attackTimer.unref();
					}
				}
			}
			else if (id === 0x0118) {
				stopAttacking(session);
			}
			else if (id === 0x00f3) {
				webSocket.send(variablePacket(0x8e, packet.subarray(4)));
			}
			else if (id === 0x096a) {
				sendMonsterName(webSocket, session, packet.readUInt32LE(2));
			}
			else if (id === 0x007e) {
				const response = Buffer.alloc(6);
				response.writeUInt16LE(0x7f, 0);
				response.writeUInt32LE(Date.now() >>> 0, 2);
				webSocket.send(response);
			}
			else if (id === 0x035f || id === 0x0082 || id === 0x018a) {
				if (id === 0x0082) {
					webSocket.send(Buffer.from([0x83, 0x00]));
				}
			}
			break;
	}
}

function acceptLogin() {
	const server = Buffer.alloc(32);
	server.writeUInt32LE(0x0100007f, 0);
	server.writeUInt16LE(6121, 4);
	writeString(server, 6, 20, 'Local Mock');
	server.writeUInt16LE(1, 26);

	const payload = Buffer.alloc(16 + 26 + 1);
	payload.writeInt32LE(AUTH_CODE, 0);
	payload.writeUInt32LE(ACCOUNT_ID, 4);
	payload.writeUInt32LE(0, 8);
	payload.writeUInt32LE(0x0100007f, 12);
	writeString(payload, 16, 26, '11/28/2026 00:00:00');
	payload[42] = 0;

	return variablePacket(0x69, Buffer.concat([payload, server]));
}

function acceptCharacterList() {
	const header = Buffer.alloc(23);
	header[0] = 9;
	header[1] = 0;
	header[2] = 0;
	header[3] = 0;
	header.writeUInt32LE(1, 4);

	const character = Buffer.alloc(144);
	let offset = 0;
	character.writeUInt32LE(CHARACTER_ID, offset); offset += 4;
	character.writeUInt32LE(0, offset); offset += 4; // experience
	character.writeUInt32LE(0, offset); offset += 4; // zeny
	character.writeUInt32LE(0, offset); offset += 4; // job experience
	character.writeUInt32LE(1, offset); offset += 4; // job level
	character.writeUInt32LE(0, offset); offset += 4; // body state
	character.writeUInt32LE(0, offset); offset += 4; // health state
	character.writeUInt32LE(0, offset); offset += 4; // effect state
	character.writeUInt32LE(0, offset); offset += 4; // virtue
	character.writeUInt32LE(0, offset); offset += 4; // honor
	character.writeUInt16LE(0, offset); offset += 2; // job points
	character.writeUInt32LE(100, offset); offset += 4;
	character.writeUInt32LE(100, offset); offset += 4;
	character.writeUInt16LE(50, offset); offset += 2;
	character.writeUInt16LE(50, offset); offset += 2;
	character.writeUInt16LE(150, offset); offset += 2; // movement speed
	character.writeUInt16LE(0, offset); offset += 2; // novice job
	character.writeUInt16LE(2, offset); offset += 2; // hair
	character.writeUInt16LE(0, offset); offset += 2; // weapon
	character.writeUInt16LE(1, offset); offset += 2; // base level
	character.writeUInt16LE(0, offset); offset += 2; // skill points
	character.writeUInt16LE(0, offset); offset += 2; // accessory
	character.writeUInt16LE(0, offset); offset += 2; // shield
	character.writeUInt16LE(0, offset); offset += 2; // accessory 2
	character.writeUInt16LE(0, offset); offset += 2; // accessory 3
	character.writeUInt16LE(0, offset); offset += 2; // hair palette
	character.writeUInt16LE(0, offset); offset += 2; // body palette
	writeString(character, offset, 24, 'Mock Novice'); offset += 24;
	character.fill(1, offset, offset + 6); offset += 6; // base stats
	character[offset++] = 0; // character slot
	character[offset++] = 0; // hair color
	character.writeUInt16LE(0, offset); offset += 2; // name changed
	writeString(character, offset, 16, MAP_NAME); offset += 16;
	character.writeUInt32LE(0, offset); offset += 4; // deletion time
	character.writeUInt32LE(0, offset); offset += 4; // robe
	character.writeUInt32LE(0, offset); offset += 4; // slot addon
	character.writeUInt32LE(0, offset); offset += 4; // rename addon

	if (offset !== character.length) {
		throw new Error(`character block size mismatch: ${offset}`);
	}

	return variablePacket(0x6b, Buffer.concat([header, character]));
}

function zoneServerInfo() {
	const packet = Buffer.alloc(28);
	packet.writeUInt16LE(0x71, 0);
	packet.writeUInt32LE(CHARACTER_ID, 2);
	writeString(packet, 6, 16, MAP_NAME);
	packet.writeUInt32LE(0x0100007f, 22);
	packet.writeUInt16LE(5121, 26);
	return packet;
}

function acceptMapEntry(position) {
	const packet = Buffer.alloc(11);
	packet.writeUInt16LE(0x73, 0);
	packet.writeUInt32LE(Date.now() >>> 0, 2);
	packPosition(packet, 6, position[0], position[1], 0);
	packet[9] = 5;
	packet[10] = 5;
	return packet;
}

function spawnMonsters(session) {
	const definitions = [
		{ job: 1002, name: 'Poring', dx: 3, dy: 1 },
		{ job: 1007, name: 'Fabre', dx: -3, dy: 1 },
		{ job: 1113, name: 'Drops', dx: 0, dy: -3 }
	];
	const packets = [];

	for (const definition of definitions) {
		const id = nextMonsterId++;
		const monster = {
			id,
			job: definition.job,
			name: definition.name,
			hp: 60,
			maxHP: 60,
			position: [session.position[0] + definition.dx, session.position[1] + definition.dy]
		};
		session.monsters.set(id, monster);
		packets.push(monsterEntry(monster), monsterHP(monster));
	}

	return packets;
}

function monsterEntry(monster) {
	const packet = Buffer.alloc(55);
	let offset = 0;
	packet.writeUInt16LE(0x78, offset); offset += 2;
	packet[offset++] = 5; // monster object type
	packet.writeUInt32LE(monster.id, offset); offset += 4;
	packet.writeUInt16LE(150, offset); offset += 2;
	packet.writeUInt16LE(0, offset); offset += 2; // body state
	packet.writeUInt16LE(0, offset); offset += 2; // health state
	packet.writeUInt16LE(0, offset); offset += 2; // effect state
	packet.writeUInt16LE(monster.job, offset); offset += 2;
	for (let i = 0; i < 9; i++) {
		packet.writeUInt16LE(0, offset);
		offset += 2;
	}
	packet.writeUInt32LE(0, offset); offset += 4; // guild ID
	packet.writeUInt16LE(0, offset); offset += 2;
	packet.writeUInt16LE(0, offset); offset += 2;
	packet.writeUInt16LE(0, offset); offset += 2;
	packet[offset++] = 0; // PK mode
	packet[offset++] = 0; // sex
	packPosition(packet, offset, monster.position[0], monster.position[1], 0); offset += 3;
	packet[offset++] = 5;
	packet[offset++] = 5;
	packet[offset++] = 0; // state
	packet.writeUInt16LE(1, offset); offset += 2; // level

	if (offset !== packet.length) {
		throw new Error(`monster packet size mismatch: ${offset}`);
	}

	return packet;
}

function startMonsterAI(webSocket, session) {
	if (session.monsterTimer) {
		return;
	}

	session.monsterTimer = setInterval(() => {
		if (webSocket.readyState !== 1) {
			return;
		}

		const packets = [];
		for (const monster of session.monsters.values()) {
			const dx = session.position[0] - monster.position[0];
			const dy = session.position[1] - monster.position[1];
			const distance = Math.max(Math.abs(dx), Math.abs(dy));

			if (distance > 1 && distance <= 8) {
				const previous = monster.position;
				monster.position = [
					previous[0] + Math.sign(dx),
					previous[1] + Math.sign(dy)
				];
				packets.push(monsterMove(monster.id, previous, monster.position));
			}
			else if (distance <= 1 && session.playerHP > 0) {
				session.playerHP = Math.max(0, session.playerHP - 5);
				packets.push(
					entityAction(monster.id, PLAYER_GID, 5, 0),
					statusChange(5, session.playerHP)
				);
			}
		}

		if (packets.length) {
			webSocket.send(Buffer.concat(packets));
		}
	}, 1000);
	session.monsterTimer.unref();
}

function stopAttacking(session) {
	if (session.attackTimer) {
		clearInterval(session.attackTimer);
		session.attackTimer = null;
	}
}

function attackMonster(webSocket, session, target) {
	const monster = session.monsters.get(target);
	if (webSocket.readyState !== 1 || !monster || session.playerHP <= 0 ||
	    Math.max(Math.abs(monster.position[0] - session.position[0]),
	             Math.abs(monster.position[1] - session.position[1])) > 1) {
		return false;
	}

	const damage = 20;
	monster.hp = Math.max(0, monster.hp - damage);
	webSocket.send(Buffer.concat([
		entityAction(PLAYER_GID, monster.id, damage, 0),
		monsterHP(monster)
	]));

	if (!monster.hp) {
		// Remove it from combat immediately, but let the final hit land before
		// the death packet replaces the client's scheduled hurt animation.
		session.monsters.delete(monster.id);
		setTimeout(() => {
			if (webSocket.readyState !== 1) return;
			webSocket.send(vanish(monster.id));
			setTimeout(() => {
				if (webSocket.readyState !== 1) return;
				const replacement = {
					id: nextMonsterId++,
					job: monster.job,
					name: monster.name,
					hp: monster.maxHP,
					maxHP: monster.maxHP,
					position: [session.position[0] + 2, session.position[1] + 2]
				};
				session.monsters.set(replacement.id, replacement);
				webSocket.send(Buffer.concat([monsterEntry(replacement), monsterHP(replacement)]));
			}, 5000).unref();
		}, ATTACK_DELAY_MS + 100).unref();
		return false;
	}

	return true;
}

function sendMonsterName(webSocket, session, id) {
	const monster = session.monsters.get(id);
	if (!monster) {
		return;
	}

	const payload = Buffer.alloc(28);
	payload.writeUInt32LE(id, 0);
	writeString(payload, 4, 24, monster.name);
	webSocket.send(staticPacket(0x95, payload));
}

function statusChange(variable, amount) {
	const payload = Buffer.alloc(6);
	payload.writeUInt16LE(variable, 0);
	payload.writeInt32LE(amount, 2);
	return staticPacket(0xb0, payload);
}

function stopMove(id, position) {
	const payload = Buffer.alloc(8);
	payload.writeUInt32LE(id, 0);
	payload.writeInt16LE(position[0], 4);
	payload.writeInt16LE(position[1], 6);
	return staticPacket(0x88, payload);
}

function playerMove(id, from, to) {
	const packet = Buffer.alloc(12);
	packet.writeUInt16LE(0x87, 0);
	packet.writeUInt32LE(Date.now() >>> 0, 2);
	packMoveData(packet, 6, from[0], from[1], to[0], to[1]);
	return packet;
}

function monsterMove(id, from, to) {
	const packet = Buffer.alloc(16);
	packet.writeUInt16LE(0x86, 0);
	packet.writeUInt32LE(id, 2);
	packMoveData(packet, 6, from[0], from[1], to[0], to[1]);
	packet.writeUInt32LE(Date.now() >>> 0, 11);
	return packet;
}

function monsterHP(monster) {
	const payload = Buffer.alloc(12);
	payload.writeUInt32LE(monster.id, 0);
	payload.writeUInt32LE(monster.hp, 4);
	payload.writeUInt32LE(monster.maxHP, 8);
	return staticPacket(0x977, payload);
}

function entityAction(source, target, damage, action) {
	const payload = Buffer.alloc(27);
	payload.writeUInt32LE(source, 0);
	payload.writeUInt32LE(target, 4);
	payload.writeUInt32LE(Date.now() >>> 0, 8);
	payload.writeInt32LE(ATTACK_DELAY_MS, 12);
	payload.writeInt32LE(ATTACK_DELAY_MS, 16);
	payload.writeInt16LE(damage, 20);
	payload.writeInt16LE(1, 22);
	payload[24] = action;
	payload.writeInt16LE(0, 25);
	return staticPacket(0x8a, payload);
}

function vanish(id) {
	const payload = Buffer.alloc(5);
	payload.writeUInt32LE(id, 0);
	payload[4] = 1; // death, rather than leaving the area
	return staticPacket(0x80, payload);
}

function unpackMove(packet, offset) {
	const x = packet[offset] << 2 | packet[offset + 1] >> 6;
	const y = (packet[offset + 1] & 0x3f) << 4 | packet[offset + 2] >> 4;
	return [x, y];
}

function packPosition(packet, offset, x, y, direction) {
	const value = (x << 14 | y << 4 | direction) >>> 0;
	packet[offset] = value >>> 16 & 0xff;
	packet[offset + 1] = value >>> 8 & 0xff;
	packet[offset + 2] = value & 0xff;
}

function packMove(packet, offset, x, y) {
	packet[offset] = x >> 2;
	packet[offset + 1] = (x % 4) << 6 | y >> 4;
	packet[offset + 2] = (y % 16) << 4;
}

function packMoveData(packet, offset, x1, y1, x2, y2) {
	packet[offset] = x1 >> 2;
	packet[offset + 1] = (x1 & 0x03) << 6 | y1 >> 4;
	packet[offset + 2] = (y1 & 0x0f) << 4 | (x2 & 0x3c0) >> 6;
	packet[offset + 3] = (x2 & 0x3f) << 2 | (y2 & 0x300) >> 8;
	packet[offset + 4] = y2 & 0xff;
}

function writeString(buffer, offset, length, value) {
	buffer.write(value, offset, length, 'ascii');
}

function staticPacket(id, payload) {
	const header = Buffer.alloc(2);
	header.writeUInt16LE(id);
	return Buffer.concat([header, payload]);
}

function sendRawAndPacket(webSocket, raw, packet) {
	webSocket.send(raw);
	webSocket.send(packet);
}

function variablePacket(id, payload) {
	const header = Buffer.alloc(4);
	header.writeUInt16LE(id);
	header.writeUInt16LE(header.length + payload.length, 2);
	return Buffer.concat([header, payload]);
}

if (require.main === module) {
	httpServer.listen(PORT, HOST, () => {
		console.log(`roBrowser mock server listening on ws://${HOST}:${PORT}`);
		console.log('Use examples/api-mock-server-frame.html; demo login is automatic.');
	});
}

module.exports = {
	acceptCharacterList,
	acceptLogin,
	acceptMapEntry,
	attackMonster,
	entityAction,
	handlePacket,
	monsterEntry,
	monsterMove,
	packetLength,
	packMove,
	packMoveData,
	packPosition,
	playerMove,
	sendRawAndPacket,
	unpackMove,
	vanish
};

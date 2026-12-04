'use strict';

const MAP_NAME = 'prontera.gat';
const MAPS = { 'prontera.gat': [150, 150], 'payon.gat': [156, 191] };
const GUIDE_ID = 5_000_001;
const TRAVEL_ID = 5_000_002;
const BOT_IDS = [5_000_003, 5_000_004];
const SHOP_ID = 5_000_005;
const PORTAL_ID = 5_000_006;
const BUY_PRICE = 50;
const SELL_PRICE = 25;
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
const MAX_PLAYER_HP = 100;
const POTION_INDEX = 2;
const POTION_ID = 501;
const POTION_HEAL = 40;
const EQUIP_SLOTS = {
	WEAPON: 1 << 1,
	SHIELD: 1 << 5,
	SHOES: 1 << 6,
	HEAD_TOP: 1 << 8,
	ARMOR: 1 << 4
};
const LOOT_TIERS = [
	{ rarity: 'common', weight: 60, items: [
		{ itemId: POTION_ID, type: 0 },
		{ itemId: 1201, type: 4, location: EQUIP_SLOTS.WEAPON, viewId: 1, str: 1 },
		{ itemId: 2301, type: 5, location: EQUIP_SLOTS.ARMOR, vit: 1 },
		{ itemId: 2401, type: 5, location: EQUIP_SLOTS.SHOES, vit: 1 }
	] },
	{ rarity: 'uncommon', weight: 25, items: [
		{ itemId: 1204, type: 4, location: EQUIP_SLOTS.WEAPON, viewId: 1, str: 2 },
		{ itemId: 2101, type: 5, location: EQUIP_SLOTS.SHIELD, viewId: 1, vit: 1 },
		{ itemId: 2215, type: 5, location: EQUIP_SLOTS.HEAD_TOP, viewId: 5, vit: 1 }
	] },
	{ rarity: 'rare', weight: 10, items: [
		{ itemId: 1207, type: 4, location: EQUIP_SLOTS.WEAPON, viewId: 1, str: 3 },
		{ itemId: 2305, type: 5, location: EQUIP_SLOTS.ARMOR, vit: 2 },
		{ itemId: 2403, type: 5, location: EQUIP_SLOTS.SHOES, vit: 2 }
	] },
	{ rarity: 'epic', weight: 4, items: [
		{ itemId: 1104, type: 4, location: EQUIP_SLOTS.WEAPON, viewId: 2, str: 4 },
		{ itemId: 2314, type: 5, location: EQUIP_SLOTS.ARMOR, vit: 3 },
		{ itemId: 2405, type: 5, location: EQUIP_SLOTS.SHOES, vit: 3 }
	] },
	{ rarity: 'legendary', weight: 1, items: [
		{ itemId: 1107, type: 4, location: EQUIP_SLOTS.WEAPON, viewId: 2, str: 5 },
		{ itemId: 2316, type: 5, location: EQUIP_SLOTS.ARMOR, vit: 4 },
		{ itemId: 2408, type: 5, location: EQUIP_SLOTS.SHOES, vit: 4 }
	] }
];
const MAX_PLAYER_SP = 50;
const SKILL_BASH = 5;
const SKILL_FIRST_AID = 142;
const SHORTCUT_COUNT = 38;
const CHARACTER_SLOTS = 9;
const BASE_EXP_PER_KILL = 25;
const JOB_EXP_PER_KILL = 20;

// Each transport supplies a socket-like object and chooses an account.
const sessions = new WeakMap();
let nextMonsterId = 3_000_000;
let nextDropId = 4_000_000;

function openSession(socket, role, account, world, worldId) {
	if (!['login', 'character', 'map'].includes(role)) throw new Error('Unknown server role');
	sessions.set(socket, {
		role, account, world, worldId, position: [150, 150], mapName: MAP_NAME, mapGeneration: 0,
		playerHP: MAX_PLAYER_HP, potionCount: 10, playerSP: MAX_PLAYER_SP,
		shortcuts: defaultShortcuts(), deathTimer: null, moveTimer: null,
		monsterTimer: null, attackTimer: null, monsters: new Map(), modernEquipment: true
	});
}

// Timer deadlines and attack targets are part of the checkpoint, rather than
// opaque browser timer handles, so an authority can re-arm them after handoff.
function checkpointSession(socket) {
	const session = sessions.get(socket);
	if (!session) throw new Error('Unknown session');
	const state = {
		role: session.role, position: session.position, mapName: session.mapName,
		mapGeneration: session.mapGeneration, playerHP: session.playerHP, playerSP: session.playerSP,
		potionCount: session.potionCount, shortcuts: session.shortcuts,
		characterId: session.character && session.character.id,
		sitting: !!session.sitting, shopMode: session.shopMode || null,
		botTicks: session.botTicks || 0,
		modernEquipment: !!session.modernEquipment,
		moveDue: session.moveDue || null, deathDue: session.deathDue || null,
		attackDue: session.attackDue || null, attackTarget: session.attackTarget ?? null,
		demoActors: session.demoActors ? [...session.demoActors.values()] : null,
		joined: !!(session.world && session.world.hasPlayer(session))
	};
	return JSON.parse(JSON.stringify(state));
}
function restoreSession(socket, state, account, world, worldId) {
	if (!state || !['login', 'character', 'map'].includes(state.role)) throw new Error('Invalid session checkpoint');
	openSession(socket, state.role, account, world, worldId);
	const session = sessions.get(socket);
	Object.assign(session, {
		position: state.position.slice(), mapName: state.mapName, mapGeneration: state.mapGeneration,
		playerHP: state.playerHP, playerSP: state.playerSP, potionCount: state.potionCount,
		shortcuts: JSON.parse(JSON.stringify(state.shortcuts)), sitting: state.sitting,
		shopMode: state.shopMode, botTicks: state.botTicks,
		modernEquipment: state.modernEquipment ?? true
	});
	if (state.characterId != null) {
		session.character = account.characters.find(character => character.id === state.characterId);
		if (!session.character) throw new Error('Restored character is missing');
		session.progress = getProgress(session.character);
	}
	if (state.demoActors) session.demoActors = new Map(state.demoActors.map(actor => [actor.id, actor]));
	if (state.joined) {
		if (!world || !MAPS[state.mapName]) throw new Error('Restored world map is missing');
		world.prepare(session, MAPS[state.mapName]);
		world.restorePlayer(session, socket);
		startMonsterAI(socket, session);
	}
	if (state.moveDue) scheduleMoveStop(socket, session, state.moveDue);
	if (state.deathDue) schedulePlayerDeath(socket, session, state.deathDue);
	if (state.attackDue && state.attackTarget != null) scheduleAttack(socket, session, state.attackTarget, state.attackDue);
}

function closeSession(socket) {
	const session = sessions.get(socket);
	if (!session) return;
	if (session.world) session.world.leave(session);
	clearTimeout(session.moveTimer);
	clearInterval(session.monsterTimer);
	stopAttacking(session);
	clearTimeout(session.deathTimer);
	sessions.delete(socket);
}

// Node timers can be unreferenced; browser timers are numeric handles.
function unref(timer) {
	if (timer && typeof timer.unref === 'function') timer.unref();
	return timer;
}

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
			case 0x67: return 37;
			case 0x970: return 31;
			case 0x187: return 6;
		}
	}

	if (role === 'map') {
		switch (id) {
			case 0x0437: return 5;
			case 0x0090: return 7;
			case 0x0146: return 6;
			case 0x0202: return 5;
			case 0x00ba: return 2;
			case 0x00bb: return 5;
			case 0x00c5: return 7;
			case 0x00c8:
			case 0x00c9: return data.length - offset >= 4 ? data.readUInt16LE(offset + 2) : 0;
			case 0x00a9: return 6;
			case 0x00ab: return 4;
			case 0x0998: return 8;
			case 0x07e4: return 6;
			case 0x0439: return 8;
			case 0x083c: return 10;
			case 0x0438: return 10;
			case 0x0366: return 90;
			case 0x02ba: return 11;
			case 0x0112: return 4;
			case 0x00b2: return 3;
			case 0x0292: return 2;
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
				sendRawAndPacket(webSocket, enter, acceptCharacterList(session.account.characters));
			}
			else if (id === 0x67 || id === 0x970) {
				createCharacter(webSocket, session.account, id, packet);
			}
			else if (id === 0x66) {
				const character = session.account.characters.find(entry => entry.slot === packet[2]);
				if (character) {
					console.log('[character] Selected', character.name);
					webSocket.send(zoneServerInfo(character.id));
				}
				else {
					webSocket.send(Buffer.from([0x6c, 0, 0]));
				}
			}
			break;

		case 'map':
		if (id === 0x022d) {
				const character = session.account.characters.find(entry => entry.id === packet.readUInt32LE(6));
				session.character = character || session.account.characters[0];
				session.progress = getProgress(character || session);
				session.potionCount = session.progress.potionCount;
				if (session.world) session.position = session.world.spawnPosition(MAPS[session.mapName], session.worldId);
				session.playerHP = maxHP(session);
				session.playerSP = maxSP(session);
				session.groundItems = new Map();
				const aid = Buffer.alloc(4);
				aid.writeUInt32LE(PLAYER_GID);
				sendRawAndPacket(webSocket, aid, acceptMapEntry(session.position));
				console.log('[map] Character entered', MAP_NAME);
			}
			else if (id === 0x007d) {
				webSocket.send(Buffer.concat([
					statusChange(5, session.playerHP),
					statusChange(6, maxHP(session)),
					statusChange(7, session.playerSP),
					statusChange(8, maxSP(session)),
					...progressPackets(session.progress || (session.progress = getProgress(session))),
					statusChange(9, session.progress.statusPoints),
					statusPacket(session),
					statusChange(12, session.progress.skillPoints),
					statusChange(20, session.progress.zeny),
					potionInventory(session.potionCount),
					equipmentInventory(session.progress.items),
					skillList(session),
					shortcutList(session.shortcuts),
					...spawnDemoActors(session),
					...(session.world ? session.world.prepare(session, MAPS[session.mapName]) : spawnMonsters(session))
				]));
				startMonsterAI(webSocket, session);
				if (session.world) session.world.join(session, webSocket);
			}
			else if (id === 0x0437) {
				if (session.playerHP <= 0) break;
				stopAttacking(session);
				session.sitting = false;
				const destination = unpackMove(packet, 2);
				const distance = Math.max(
					Math.abs(destination[0] - session.position[0]),
					Math.abs(destination[1] - session.position[1])
				);

				if (session.moveTimer) {
					clearTimeout(session.moveTimer);
				}

				webSocket.send(playerMove(PLAYER_GID, session.position, destination));
				if (session.world) session.world.move(session, session.position, destination);
				session.position = destination;
				scheduleMoveStop(webSocket, session, Date.now() + Math.max(150, distance * 150));
			}
			else if (id === 0x0369) {
				stopAttacking(session);
				const action = packet[6];
				if (action === 0 || action === 7) {
					const target = packet.readUInt32LE(2);
					if (attackMonster(webSocket, session, target) && action === 7) {
						scheduleAttack(webSocket, session, target, Date.now() + ATTACK_DELAY_MS);
					}
				}
				else if ((action === 2 || action === 3) && session.playerHP > 0) {
					session.sitting = action === 2;
					webSocket.send(entityAction(PLAYER_GID, 0, 0, action));
					if (session.world) session.world.action(session, action);
				}
			}
			else if (id === 0x0202) {
				if (session.world) session.world.direction(session, packet.readUInt16LE(2), packet[4]);
			}
			else if (id === 0x00ba) {
				webSocket.send(statusPacket(session));
			}
			else if (id === 0x00bb) {
				upgradeStat(webSocket, session, packet);
			}
			else if (id === 0x00a9 || id === 0x0998) {
				equipItem(webSocket, session, packet, id === 0x0998);
			}
			else if (id === 0x00ab) {
				unequipItem(webSocket, session, packet.readUInt16LE(2));
			}
			else if (id === 0x00c5) {
				selectShop(webSocket, session, packet);
			}
			else if (id === 0x00c8 || id === 0x00c9) {
				shopTransaction(webSocket, session, id, packet);
			}
			else if (id === 0x0090) {
				contactNpc(webSocket, session, packet.readUInt32LE(2));
			}
			else if (id === 0x0146) {
				webSocket.send(staticPacket(0x8d6, packet.subarray(2, 6)));
			}
			else if (id === 0x07e4) {
				pickupItem(webSocket, session, packet.readUInt32LE(2));
			}
			else if (id === 0x083c) {
				useSkill(webSocket, session, packet);
			}
			else if (id === 0x0438 || id === 0x0366) {
				webSocket.send(skillFailure(packet.readUInt16LE(4)));
			}
			else if (id === 0x0112) {
				upgradeSkill(webSocket, session, packet.readUInt16LE(2));
			}
			else if (id === 0x02ba) {
				const index = packet.readUInt16LE(2);
				if (index < SHORTCUT_COUNT && packet[4] <= 1) {
					session.shortcuts[index] = { isSkill: packet[4], id: packet.readUInt32LE(5), count: packet.readInt16LE(9) };
				}
			}
			else if (id === 0x0439) {
				usePotion(webSocket, session, packet);
			}
			else if (id === 0x00b2) {
				if (packet[2] === 0) revivePlayer(webSocket, session);
				else if (packet[2] === 1) webSocket.send(Buffer.from([0xb3, 0x00, 1]));
			}
			else if (id === 0x0292) {
				revivePlayer(webSocket, session);
			}
			else if (id === 0x0118) {
				stopAttacking(session);
			}
			else if (id === 0x00f3) {
				webSocket.send(variablePacket(0x8e, packet.subarray(4)));
				if (session.world) session.world.chat(session, packet.subarray(4));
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

function createMockAccount() {
	return {
		nextCharacterId: CHARACTER_ID + 1,
		characters: [{ id: CHARACTER_ID, name: 'Mock Novice', slot: 0, head: 2, headPal: 0, stats: [1, 1, 1, 1, 1, 1] }]
	};
}

function acceptCharacterList(characters = createMockAccount().characters) {
	const header = Buffer.alloc(23);
	header[0] = CHARACTER_SLOTS;
	header.writeUInt32LE(1, 4);
	return variablePacket(0x6b, Buffer.concat([header, ...characters.map(characterRecord)]));
}

function characterRecord(data) {
	const character = Buffer.alloc(144);
	let offset = 0;
	character.writeUInt32LE(data.id, offset); offset += 4;
	character.writeUInt32LE(getProgress(data).baseExp, offset); offset += 4; // experience
	character.writeUInt32LE(getProgress(data).zeny, offset); offset += 4; // zeny
	character.writeUInt32LE(getProgress(data).jobExp, offset); offset += 4; // job experience
	character.writeUInt32LE(getProgress(data).jobLevel, offset); offset += 4; // job level
	character.writeUInt32LE(0, offset); offset += 4; // body state
	character.writeUInt32LE(0, offset); offset += 4; // health state
	character.writeUInt32LE(0, offset); offset += 4; // effect state
	character.writeUInt32LE(0, offset); offset += 4; // virtue
	character.writeUInt32LE(0, offset); offset += 4; // honor
	character.writeUInt16LE(getProgress(data).statusPoints, offset); offset += 2; // status points
	character.writeUInt32LE(maxHP({ progress: getProgress(data) }), offset); offset += 4;
	character.writeUInt32LE(maxHP({ progress: getProgress(data) }), offset); offset += 4;
	character.writeUInt16LE(maxSP({ progress: getProgress(data) }), offset); offset += 2;
	character.writeUInt16LE(maxSP({ progress: getProgress(data) }), offset); offset += 2;
	character.writeUInt16LE(150, offset); offset += 2; // movement speed
	character.writeUInt16LE(0, offset); offset += 2; // novice job
	character.writeUInt16LE(data.head, offset); offset += 2; // hair
	character.writeUInt16LE(0, offset); offset += 2; // weapon
	character.writeUInt16LE(getProgress(data).baseLevel, offset); offset += 2; // base level
	character.writeUInt16LE(getProgress(data).skillPoints, offset); offset += 2; // skill points
	character.writeUInt16LE(0, offset); offset += 2; // accessory
	character.writeUInt16LE(0, offset); offset += 2; // shield
	character.writeUInt16LE(0, offset); offset += 2; // accessory 2
	character.writeUInt16LE(0, offset); offset += 2; // accessory 3
	character.writeUInt16LE(data.headPal, offset); offset += 2; // hair palette
	character.writeUInt16LE(0, offset); offset += 2; // body palette
	writeString(character, offset, 24, data.name); offset += 24;
	for (const stat of getProgress(data).stats) character[offset++] = stat;
	character[offset++] = data.slot; // character slot
	character[offset++] = data.headPal; // hair color
	character.writeUInt16LE(0, offset); offset += 2; // name changed
	writeString(character, offset, 16, MAP_NAME); offset += 16;
	character.writeUInt32LE(0, offset); offset += 4; // deletion time
	character.writeUInt32LE(0, offset); offset += 4; // robe
	character.writeUInt32LE(0, offset); offset += 4; // slot addon
	character.writeUInt32LE(0, offset); offset += 4; // rename addon

	if (offset !== character.length) {
		throw new Error(`character block size mismatch: ${offset}`);
	}

	return character;
}

function createCharacter(webSocket, account, id, packet) {
	const nameBytes = packet.subarray(2, 26);
	const end = nameBytes.indexOf(0);
	const name = nameBytes.subarray(0, end < 0 ? 24 : end).toString('latin1');
	const legacy = id === 0x67;
	const slot = packet[legacy ? 32 : 26];
	const headPal = packet.readInt16LE(legacy ? 33 : 27);
	const head = packet.readInt16LE(legacy ? 35 : 29);
	const stats = legacy ? Array.from(packet.subarray(26, 32)) : [1, 1, 1, 1, 1, 1];
	let error = null;
	if (slot >= CHARACTER_SLOTS || account.characters.some(entry => entry.slot === slot)) error = 3;
	else if (!name.trim() || /[^\x20-\x7e]/.test(name)) error = 2;
	else if (account.characters.some(entry => entry.name.toLowerCase() === name.toLowerCase())) error = 0;
	else if (head < 2 || head > 26 || headPal < 0 || headPal > 9 ||
	         stats.some(stat => stat < 1 || stat > 9)) error = 0xff;
	if (error !== null) {
		webSocket.send(Buffer.from([0x6e, 0, error]));
		return;
	}
	const character = { id: account.nextCharacterId++, name, slot, head, headPal, stats };
	account.characters.push(character);
	// The client parses 0x6d as a size-zero packet using the remainder of the
	// WebSocket message, so send exactly one character record in its own frame.
	webSocket.send(staticPacket(0x6d, characterRecord(character)));
}

function zoneServerInfo(characterId = CHARACTER_ID) {
	const packet = Buffer.alloc(28);
	packet.writeUInt16LE(0x71, 0);
	packet.writeUInt32LE(characterId, 2);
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
		{ job: 1113, name: 'Drops', dx: 2, dy: -3 }
	];
	const packets = [];

	for (const definition of definitions) {
		const id = nextMonsterId++;
		let position = [session.position[0] + definition.dx, session.position[1] + definition.dy];
		if ([...session.monsters.values()].some(monster => monster.position.join(',') === position.join(','))) {
			position = findSpawnPosition(session);
		}
		if (!position) continue;
		const monster = {
			id,
			job: definition.job,
			name: definition.name,
			hp: 60,
			maxHP: 60,
			position
		};
		session.monsters.set(id, monster);
		packets.push(monsterEntry(monster), monsterHP(monster));
	}

	return packets;
}


// Local demo actors are per connection, not real shared players.
function spawnDemoActors(session) {
	const [x, y] = session.world ? MAPS[session.mapName] : session.position;
	const actors = [
		{ id: GUIDE_ID, objecttype: 6, job: 100, name: 'Demo Guide', position: [x + 2, y + 2] },
		{ id: TRAVEL_ID, objecttype: 6, job: 100, name: 'Travel Guide', position: [x - 2, y + 2] },
		{ id: BOT_IDS[0], objecttype: 0, job: 0, head: 3, name: 'Demo Alice', position: [x + 4, y + 2] },
		{ id: BOT_IDS[1], objecttype: 0, job: 0, head: 4, name: 'Demo Bob', position: [x - 4, y + 2] },
		{ id: SHOP_ID, objecttype: 6, job: 101, name: 'Potion Merchant', position: [x, y + 3] },
		{ id: PORTAL_ID, objecttype: 6, job: 45, name: 'Town Portal', position: [x, y - 5] }
	];
	session.demoActors = new Map(actors.map(actor => [actor.id, actor]));
	const portal = actors[5];
	const effect = Buffer.alloc(14);
	effect.writeUInt32LE(PORTAL_ID, 0);
	effect.writeUInt32LE(PORTAL_ID, 4);
	effect.writeInt16LE(portal.position[0], 8);
	effect.writeInt16LE(portal.position[1], 10);
	effect[12] = 0x81; // warp skill zone
	effect[13] = 1;
	return [...actors.map(monsterEntry), staticPacket(0x11f, effect)];
}

function botTick(webSocket, session) {
	if (webSocket.readyState !== 1 || !session.demoActors) return;
	session.botTicks = (session.botTicks || 0) + 1;
	if (session.botTicks % 4 !== 0) return;
	for (const id of BOT_IDS) {
		const bot = session.demoActors.get(id);
		if (!bot) continue;
		const from = bot.position;
		const to = [from[0], from[1] + (session.botTicks % 8 === 0 ? -1 : 1)];
		bot.position = to;
		webSocket.send(monsterMove(bot.id, from, to));
	}
}

function contactNpc(webSocket, session, id) {
	if (session.playerHP <= 0 || !session.demoActors || !session.demoActors.has(id)) return;
	if (id === TRAVEL_ID) {
		travelMap(webSocket, session);
	}
	else if (id === SHOP_ID) {
		session.shopMode = 'select';
		const payload = Buffer.alloc(4);
		payload.writeUInt32LE(id);
		webSocket.send(staticPacket(0xc4, payload));
	}
	else if (id === GUIDE_ID) {
		const owner = Buffer.alloc(4);
		owner.writeUInt32LE(id);
		const text = Buffer.from('[Demo Guide] Fight monsters for EXP and potions. Spend points on stats and Bash. Visit the merchant, or step into the portal to travel.\0', 'ascii');
		webSocket.send(Buffer.concat([variablePacket(0xb4, Buffer.concat([owner, text])), staticPacket(0xb6, owner)]));
	}
}

function travelMap(webSocket, session) {
	if (session.world) session.world.leave(session);
	session.sitting = false;
	stopAttacking(session);
	clearTimeout(session.moveTimer);
	clearInterval(session.monsterTimer);
	session.moveTimer = null;
	session.moveDue = null;
	session.monsterTimer = null;
	session.shopMode = null;
	session.mapGeneration = (session.mapGeneration || 0) + 1;
	session.mapName = session.mapName === 'payon.gat' ? MAP_NAME : 'payon.gat';
	session.position = session.world ? session.world.spawnPosition(MAPS[session.mapName], session.worldId) : MAPS[session.mapName].slice();
	if (session.world) session.monsters = new Map();
	else session.monsters.clear();
	session.groundItems = new Map();
	session.demoActors.clear();
	const payload = Buffer.alloc(20);
	writeString(payload, 0, 16, session.mapName);
	payload.writeInt16LE(session.position[0], 16);
	payload.writeInt16LE(session.position[1], 18);
	webSocket.send(staticPacket(0x91, payload));
}

function selectShop(webSocket, session, packet) {
	if (session.playerHP <= 0 || session.shopMode !== 'select' || packet.readUInt32LE(2) !== SHOP_ID) return;
	const type = packet[6];
	if (type === 0) {
		session.shopMode = 'buy';
		const item = Buffer.alloc(11);
		item.writeInt32LE(BUY_PRICE, 0);
		item.writeInt32LE(BUY_PRICE, 4);
		item[8] = 0;
		item.writeUInt16LE(POTION_ID, 9);
		webSocket.send(variablePacket(0xc6, item));
	}
	else if (type === 1) {
		session.shopMode = 'sell';
		const item = session.potionCount ? Buffer.alloc(10) : Buffer.alloc(0);
		if (item.length) {
			item.writeInt16LE(POTION_INDEX, 0);
			item.writeInt32LE(SELL_PRICE, 2);
			item.writeInt32LE(SELL_PRICE, 6);
		}
		webSocket.send(variablePacket(0xc7, item));
	}
	else session.shopMode = null;
}
function shopTransaction(webSocket, session, id, packet) {
	const buy = id === 0xc8;
	const p = session.progress || (session.progress = getProgress(session));
	const mode = buy ? 'buy' : 'sell';
	let count = 0;
	let result = 1;
	if (session.shopMode === mode && session.playerHP > 0 && packet.length === 8) {
		count = packet.readInt16LE(buy ? 4 : 6);
		const item = packet.readUInt16LE(buy ? 6 : 4);
		if (count > 0 && item === (buy ? POTION_ID : POTION_INDEX) &&
		    (buy ? count * BUY_PRICE <= p.zeny && session.potionCount + count <= 32767 : count <= session.potionCount && p.zeny + count * SELL_PRICE <= 2147483647)) result = 0;
	}
	session.shopMode = null;
	const packets = [];
	if (!result) {
		if (buy) {
			p.zeny -= count * BUY_PRICE;
			session.potionCount += count;
			p.potionCount = session.potionCount;
			const payload = Buffer.alloc(21);
			payload.writeUInt16LE(POTION_INDEX, 0);
			payload.writeUInt16LE(count, 2);
			payload.writeUInt16LE(POTION_ID, 4);
			payload[6] = 1;
			packets.push(staticPacket(0xa0, payload));
		}
		else {
			p.zeny += count * SELL_PRICE;
			session.potionCount -= count;
			p.potionCount = session.potionCount;
			const payload = Buffer.alloc(6);
			payload.writeUInt16LE(POTION_INDEX, 2);
			payload.writeInt16LE(count, 4);
			packets.push(staticPacket(0x7fa, payload));
		}
		packets.push(statusChange(20, p.zeny));
	}
	packets.push(staticPacket(buy ? 0xca : 0xcb, Buffer.from([result])));
	webSocket.send(Buffer.concat(packets));
}

function monsterEntry(monster) {
	const packet = Buffer.alloc(55);
	let offset = 0;
	packet.writeUInt16LE(0x78, offset); offset += 2;
	packet[offset++] = monster.objecttype ?? 5; // entity type
	packet.writeUInt32LE(monster.id, offset); offset += 4;
	packet.writeUInt16LE(150, offset); offset += 2;
	packet.writeUInt16LE(0, offset); offset += 2; // body state
	packet.writeUInt16LE(0, offset); offset += 2; // health state
	packet.writeUInt16LE(0, offset); offset += 2; // effect state
	packet.writeUInt16LE(monster.job, offset); offset += 2;
	for (let i = 0; i < 9; i++) {
		packet.writeUInt16LE(i === 0 ? (monster.head || 0) : i === 6 ? (monster.headPal || 0) : 0, offset);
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
	packet[offset++] = monster.dead ? 1 : monster.sitting ? 2 : 0; // state
	packet.writeUInt16LE(1, offset); offset += 2; // level

	if (offset !== packet.length) {
		throw new Error(`monster packet size mismatch: ${offset}`);
	}

	return packet;
}

// Reserve tiles as each monster moves so later monsters cannot choose the same
// destination (or swap into a tile still occupied at the start of their turn).
function monsterTick(webSocket, session) {
	if (webSocket.readyState !== 1 || session.playerHP <= 0) return;
	const occupied = new Set([...session.monsters.values()].map(m => m.position.join(',')));
	const packets = [];
	for (const monster of session.monsters.values()) {
		const dx = session.position[0] - monster.position[0];
		const dy = session.position[1] - monster.position[1];
		const distance = Math.max(Math.abs(dx), Math.abs(dy));
		if (distance > 1 && distance <= 8) {
			const candidates = [];
			for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
				if (!x && !y) continue;
				const pos = [monster.position[0] + x, monster.position[1] + y];
				const nextDistance = Math.max(Math.abs(session.position[0] - pos[0]), Math.abs(session.position[1] - pos[1]));
				if (pos[0] >= 0 && pos[1] >= 0 && pos[0] <= 1023 && pos[1] <= 1023 &&
				    nextDistance < distance && !occupied.has(pos.join(','))) candidates.push({ pos, nextDistance });
			}
			candidates.sort((a, b) => a.nextDistance - b.nextDistance);
			if (candidates.length) {
				const previous = monster.position;
				occupied.delete(previous.join(','));
				monster.position = candidates[0].pos;
				occupied.add(monster.position.join(','));
				packets.push(monsterMove(monster.id, previous, monster.position));
			}
		}
		else if (distance <= 1 && session.playerHP > 0) {
			packets.push(...monsterHit(webSocket, session, monster));
			if (!session.playerHP) break;
		}
	}
	if (packets.length) webSocket.send(Buffer.concat(packets));
}

// Apply one authoritative monster hit to a player. The returned packets are
// private to that player; the shared world sends a translated action to others.
function monsterHit(webSocket, session, monster) {
	if (session.playerHP <= 0) return [];
	const damage = Math.min(Math.max(1, 5 - equipmentBonuses(session).vit), session.playerHP);
	session.playerHP -= damage;
	if (!session.playerHP) {
		session.sitting = false;
		stopAttacking(session);
		clearTimeout(session.moveTimer);
		session.moveTimer = null;
		session.moveDue = null;
		schedulePlayerDeath(webSocket, session, Date.now() + ATTACK_DELAY_MS + 100);
	}
	return [entityAction(monster.id, PLAYER_GID, damage, 0), statusChange(5, session.playerHP)];
}

function scheduleMoveStop(webSocket, session, due) {
	session.moveDue = due;
	session.moveTimer = setTimeout(() => {
		session.moveTimer = null;
		session.moveDue = null;
		if (webSocket.readyState === 1) {
			webSocket.send(stopMove(PLAYER_GID, session.position));
			if (session.world) session.world.stop(session);
			const portal = session.demoActors && session.demoActors.get(PORTAL_ID);
			if (portal && portal.position[0] === session.position[0] && portal.position[1] === session.position[1]) travelMap(webSocket, session);
		}
	}, Math.max(0, due - Date.now()));
	unref(session.moveTimer);
}
function schedulePlayerDeath(webSocket, session, due) {
	session.deathDue = due;
	session.deathTimer = setTimeout(() => {
		session.deathTimer = null;
		session.deathDue = null;
		if (webSocket.readyState === 1 && session.playerHP === 0) {
			webSocket.send(vanish(PLAYER_GID));
			if (session.world) session.world.death(session);
		}
	}, Math.max(0, due - Date.now()));
	unref(session.deathTimer);
}
function scheduleAttack(webSocket, session, target, due) {
	session.attackDue = due;
	session.attackTarget = target;
	session.attackTimer = setTimeout(() => {
		session.attackTimer = null;
		session.attackDue = null;
		if (attackMonster(webSocket, session, target)) scheduleAttack(webSocket, session, target, Date.now() + ATTACK_DELAY_MS);
		else stopAttacking(session);
	}, Math.max(0, due - Date.now()));
	unref(session.attackTimer);
}

function startMonsterAI(webSocket, session) {
	if (session.monsterTimer) return;
	session.monsterTimer = setInterval(() => {
		if (!session.world) monsterTick(webSocket, session);
		botTick(webSocket, session);
	}, 1000);
	unref(session.monsterTimer);
}

function revivePlayer(webSocket, session) {
	if (session.playerHP > 0 || session.deathTimer) return;
	session.playerHP = maxHP(session);
	session.playerSP = maxSP(session);
	if (session.world) { session.world.revive(session); session.world.effect(session, 77); }
	const payload = Buffer.alloc(6);
	payload.writeUInt32LE(PLAYER_GID, 0);
	webSocket.send(Buffer.concat([
		staticPacket(0x148, payload), statusChange(5, session.playerHP),
		statusChange(7, session.playerSP), notifyEffect(PLAYER_GID, 77)
	]));
}

function potionInventory(count) {
	const item = Buffer.alloc(10);
	item.writeInt16LE(POTION_INDEX, 0);
	item.writeUInt16LE(POTION_ID, 2);
	item[4] = 0; // healing item
	item[5] = 1; // identified
	item.writeInt16LE(count, 6);
	return variablePacket(0xa3, item);
}

function equipmentInventory(items = []) {
	const entries = items.map(item => {
		const entry = Buffer.alloc(20);
		entry.writeInt16LE(item.index, 0);
		entry.writeUInt16LE(item.itemId, 2);
		entry[4] = item.type;
		entry[5] = 1;
		entry.writeUInt16LE(item.location, 6);
		entry.writeUInt16LE(item.wearLocation, 8);
		return entry;
	});
	return variablePacket(0xa4, Buffer.concat(entries));
}

function equipmentAck(item, location, success, modern = false) {
	if (modern) {
		const payload = Buffer.alloc(9);
		payload.writeUInt16LE(item.index, 0);
		payload.writeUInt32LE(location, 2);
		payload.writeUInt16LE(item.viewId ?? item.itemId, 6);
		payload[8] = success ? 0 : 1;
		return staticPacket(0x999, payload);
	}
	const payload = Buffer.alloc(7);
	payload.writeUInt16LE(item.index, 0);
	payload.writeUInt16LE(location, 2);
	payload.writeUInt16LE(item.viewId ?? item.itemId, 4);
	payload[6] = success ? 1 : 0;
	return staticPacket(0xaa, payload);
}

function takeoffAck(item, location, success, modern = false) {
	if (modern) {
		const payload = Buffer.alloc(7);
		payload.writeUInt16LE(item.index, 0);
		payload.writeUInt32LE(location, 2);
		payload[6] = success ? 0 : 1;
		return staticPacket(0x99a, payload);
	}
	const payload = Buffer.alloc(5);
	payload.writeUInt16LE(item.index, 0);
	payload.writeUInt16LE(location, 2);
	payload[4] = success ? 1 : 0;
	return staticPacket(0xac, payload);
}

function sendEquipmentStatus(webSocket, session) {
	session.playerHP = Math.min(session.playerHP, maxHP(session));
	session.playerSP = Math.min(session.playerSP, maxSP(session));
	webSocket.send(Buffer.concat([
		statusChange(6, maxHP(session)), statusChange(8, maxSP(session)),
		statusChange(5, session.playerHP), statusChange(7, session.playerSP),
		statusPacket(session)
	]));
}

function equipItem(webSocket, session, packet, modern) {
	const p = session.progress || (session.progress = getProgress(session));
	const index = packet.readUInt16LE(2);
	const requestedLocation = packet.readUInt16LE(4);
	const item = p.items.find(entry => entry.index === index);
	const location = item && item.location;
	const valid = session.playerHP > 0 && item && item.type !== 0 &&
		(!requestedLocation || requestedLocation === location);
	session.modernEquipment = modern;
	if (!valid) {
		if (item) webSocket.send(equipmentAck(item, location || 0, false, modern));
		return;
	}

	const displaced = p.items.find(entry => entry.wearLocation === location);
	if (displaced) {
		displaced.wearLocation = 0;
		webSocket.send(takeoffAck(displaced, location, true, modern));
	}
	item.wearLocation = location;
	webSocket.send(equipmentAck(item, location, true, modern));
	sendEquipmentStatus(webSocket, session);
}

function unequipItem(webSocket, session, index) {
	const p = session.progress || (session.progress = getProgress(session));
	const item = p.items.find(entry => entry.index === index && entry.wearLocation);
	if (!item) return;
	const location = item.wearLocation;
	item.wearLocation = 0;
	webSocket.send(takeoffAck(item, location, true, session.modernEquipment));
	sendEquipmentStatus(webSocket, session);
}

function usePotion(webSocket, session, packet) {
	const index = packet.readUInt16LE(2);
	const success = index === POTION_INDEX && packet.readUInt32LE(4) === PLAYER_GID &&
	                session.playerHP > 0 && session.potionCount > 0;
	let healed = 0;
	if (success) {
		session.potionCount--;
		if (session.progress) session.progress.potionCount = session.potionCount;
		healed = Math.min(POTION_HEAL, maxHP(session) - session.playerHP);
		session.playerHP += healed;
	}
	const ack = Buffer.alloc(5);
	ack.writeUInt16LE(index, 0);
	ack.writeInt16LE(index === POTION_INDEX ? session.potionCount : 0, 2);
	ack[4] = success ? 1 : 0;
	const packets = [staticPacket(0xa8, ack)];
	if (success) {
		if (session.world) session.world.effect(session, 78);
		if (healed) packets.push(recovery(5, healed));
		packets.push(statusChange(5, session.playerHP), notifyEffect(PLAYER_GID, 78));
	}
	webSocket.send(Buffer.concat(packets));
}

function stopAttacking(session) {
	session.attackDue = null;
	session.attackTarget = null;
	if (session.attackTimer) {
		clearTimeout(session.attackTimer);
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

	session.sitting = false;
	const damage = 20 + ((session.progress && session.progress.stats[0]) || 1) - 1 + equipmentBonuses(session).str;
	monster.hp = Math.max(0, monster.hp - damage);
	const packets = [entityAction(PLAYER_GID, monster.id, damage, 0), monsterHP(monster)];
	if (session.world) session.world.monsterAttack(session, monster, damage);
	if (!monster.hp) packets.push(...awardExperience(session));
	webSocket.send(Buffer.concat(packets));

	if (!monster.hp) {
		removeDefeatedMonster(webSocket, session, monster);
		return false;
	}

	return true;
}

function removeDefeatedMonster(webSocket, session, monster) {
	if (session.world) {
		session.world.monsterKilled(session, monster);
		return;
	}
	// Let the hit land before the death animation replaces the hurt animation.
	const generation = session.mapGeneration;
	session.monsters.delete(monster.id);
	unref(setTimeout(() => {
		if (webSocket.readyState !== 1 || generation !== session.mapGeneration) return;
		const item = { id: nextDropId++, ...rollLoot(), position: monster.position.slice(), count: 1 };
		if (!session.groundItems) session.groundItems = new Map();
		session.groundItems.set(item.id, item);
		webSocket.send(Buffer.concat([vanish(monster.id), groundItem(item)]));
		unref(setTimeout(() => {
			if (session.groundItems.delete(item.id) && webSocket.readyState === 1) {
				webSocket.send(itemDisappear(item.id));
			}
		}, 60000));
		unref(setTimeout(() => {
			if (webSocket.readyState !== 1 || generation !== session.mapGeneration) return;
			const replacement = {
				id: nextMonsterId++, job: monster.job, name: monster.name,
				hp: monster.maxHP, maxHP: monster.maxHP, position: findSpawnPosition(session)
			};
			if (!replacement.position) return;
			session.monsters.set(replacement.id, replacement);
			webSocket.send(Buffer.concat([monsterEntry(replacement), monsterHP(replacement)]));
		}, 5000));
	}, ATTACK_DELAY_MS + 100));
}

// Progress is kept on the selected in-memory character across map reconnects.
function getProgress(owner) {
	if (!owner.progress) owner.progress = { baseLevel: 1, jobLevel: 1, baseExp: 0, jobExp: 0, statusPoints: 0, skillPoints: 0, bashLevel: 1, zeny: 500, potionCount: owner.potionCount ?? 10, stats: (owner.stats || [1, 1, 1, 1, 1, 1]).slice(), items: [] };
	if (!Array.isArray(owner.progress.items)) owner.progress.items = [];
	return owner.progress;
}

function rollLoot(random = Math.random) {
	const roll = random() * 100;
	let threshold = 0;
	const tier = LOOT_TIERS.find(entry => {
		threshold += entry.weight;
		return roll < threshold;
	});
	const selectedTier = tier || LOOT_TIERS[0];
	const item = selectedTier.items[Math.floor(random() * selectedTier.items.length)];
	return { ...item, rarity: selectedTier.rarity, count: 1 };
}

function equipmentBonuses(session) {
	const items = session.progress && session.progress.items || [];
	return items.reduce((bonus, item) => {
		if (!item.wearLocation) return bonus;
		bonus.str += (item.bonuses && item.bonuses.str) || 0;
		bonus.vit += (item.bonuses && item.bonuses.vit) || 0;
		bonus.int += (item.bonuses && item.bonuses.int) || 0;
		return bonus;
	}, { str: 0, vit: 0, int: 0 });
}

function maxHP(session) {
	const p = session.progress;
	const bonus = equipmentBonuses(session);
	return p ? MAX_PLAYER_HP + (p.baseLevel - 1) * 10 + (p.stats[2] + bonus.vit - 1) * 2 : MAX_PLAYER_HP;
}
function maxSP(session) {
	const p = session.progress;
	const bonus = equipmentBonuses(session);
	return p ? MAX_PLAYER_SP + (p.baseLevel - 1) * 5 + (p.stats[3] + bonus.int - 1) * 2 : MAX_PLAYER_SP;
}
function statusPacket(session) {
	const p = session.progress || (session.progress = getProgress(session));
	const bonus = equipmentBonuses(session);
	const payload = Buffer.alloc(42);
	payload.writeInt16LE(p.statusPoints, 0);
	for (let i = 0; i < 6; i++) {
		payload[2 + i * 2] = p.stats[i] + (i === 0 ? bonus.str : i === 2 ? bonus.vit : i === 3 ? bonus.int : 0);
		payload[3 + i * 2] = 1;
	}
	payload.writeInt16LE(20 + p.stats[0] + bonus.str - 1, 14);
	return staticPacket(0xbd, payload);
}
function upgradeStat(webSocket, session, packet) {
	const p = session.progress || (session.progress = getProgress(session));
	const id = packet.readUInt16LE(2);
	const index = id - 13;
	const valid = session.playerHP > 0 && index >= 0 && index < 6 && packet[4] === 1 && p.statusPoints > 0 && p.stats[index] < 99;
	const ack = Buffer.alloc(4);
	ack.writeUInt16LE(id, 0);
	if (valid) {
		p.statusPoints--;
		p.stats[index]++;
		ack[2] = 1;
		ack[3] = p.stats[index];
	}
	webSocket.send(Buffer.concat([staticPacket(0xbc, ack), statusChange(9, p.statusPoints), statusPacket(session), statusChange(6, maxHP(session)), statusChange(8, maxSP(session))]));
}
function upgradeSkill(webSocket, session, id) {
	const p = session.progress || (session.progress = getProgress(session));
	if (session.playerHP <= 0 || id !== SKILL_BASH || p.skillPoints < 1 || p.bashLevel >= 10) {
		webSocket.send(skillFailure(id));
		return;
	}
	p.skillPoints--;
	p.bashLevel++;
	const payload = Buffer.alloc(9);
	payload.writeUInt16LE(id, 0);
	payload.writeInt16LE(p.bashLevel, 2);
	payload.writeInt16LE(8, 4);
	payload.writeInt16LE(1, 6);
	payload[8] = p.bashLevel < 10 ? 1 : 0;
	webSocket.send(Buffer.concat([statusChange(12, p.skillPoints), staticPacket(0x10e, payload)]));
}

function baseExpRequired(level) { return 50 + 25 * (level - 1); }
function jobExpRequired(level) { return 40 + 20 * (level - 1); }

function progressPackets(progress, baseLevelUp = false, jobLevelUp = false) {
	const packets = [];
	if (baseLevelUp) packets.push(statusChange(0x0b, progress.baseLevel));
	if (jobLevelUp) packets.push(statusChange(0x37, progress.jobLevel));
	packets.push(
		statusChange(0x16, baseExpRequired(progress.baseLevel)), statusChange(0x17, jobExpRequired(progress.jobLevel)),
		statusChange(1, progress.baseExp), statusChange(2, progress.jobExp)
	);
	return packets;
}

function awardExperience(session) {
	const progress = session.progress || (session.progress = getProgress(session));
	let baseLevelUp = false;
	let jobLevelUp = false;
	if (progress.baseLevel < 99) progress.baseExp += BASE_EXP_PER_KILL;
	if (progress.jobLevel < 50) progress.jobExp += JOB_EXP_PER_KILL;
	while (progress.baseLevel < 99 && progress.baseExp >= baseExpRequired(progress.baseLevel)) {
		progress.baseExp -= baseExpRequired(progress.baseLevel++);
		baseLevelUp = true;
		progress.statusPoints += 3;
	}
	while (progress.jobLevel < 50 && progress.jobExp >= jobExpRequired(progress.jobLevel)) {
		progress.jobExp -= jobExpRequired(progress.jobLevel++);
		jobLevelUp = true;
		progress.skillPoints++;
	}
	if (progress.baseLevel === 99) progress.baseExp = 0;
	if (progress.jobLevel === 50) progress.jobExp = 0;
	const packets = progressPackets(progress, baseLevelUp, jobLevelUp);
	if (baseLevelUp || jobLevelUp) {
		session.playerHP = maxHP(session);
		session.playerSP = maxSP(session);
		packets.push(statusChange(6, maxHP(session)), statusChange(8, maxSP(session)), statusChange(5, session.playerHP), statusChange(7, session.playerSP), statusChange(9, progress.statusPoints), statusChange(12, progress.skillPoints), statusPacket(session));
	}
	if (baseLevelUp) {
		if (session.world) session.world.effect(session, 371);
		packets.push(notifyEffect(PLAYER_GID, 371));
	}
	if (jobLevelUp) {
		if (session.world) session.world.effect(session, 158);
		packets.push(notifyEffect(PLAYER_GID, 158));
	}
	return packets;
}

function groundItem(item) {
	const payload = Buffer.alloc(15);
	payload.writeUInt32LE(item.id, 0);
	payload.writeUInt16LE(item.itemId, 4);
	payload[6] = 1;
	payload.writeInt16LE(item.position[0], 7);
	payload.writeInt16LE(item.position[1], 9);
	payload[11] = 6;
	payload[12] = 6;
	payload.writeInt16LE(item.count, 13);
	return staticPacket(0x9e, payload);
}

function itemDisappear(id) {
	const payload = Buffer.alloc(4);
	payload.writeUInt32LE(id, 0);
	return staticPacket(0xa1, payload);
}

function pickupItem(webSocket, session, id) {
	const item = session.groundItems && session.groundItems.get(id);
	const isPotion = item && item.type === 0;
	const progress = session.progress || (session.progress = getProgress(session));
	const valid = item && session.playerHP > 0 &&
		(isPotion ? session.potionCount + item.count <= 32767 : progress.items.length < 100) &&
		Math.hypot(item.position[0] - session.position[0], item.position[1] - session.position[1]) <= 2;
	const payload = Buffer.alloc(21);
	const inventoryIndex = isPotion ? POTION_INDEX : Math.max(2, ...progress.items.map(entry => entry.index)) + 1;
	payload.writeUInt16LE(inventoryIndex, 0);
	payload.writeUInt16LE(valid ? item.count : 0, 2);
	payload.writeUInt16LE(item ? item.itemId : 0, 4);
	payload[6] = 1; // identified
	payload.writeUInt16LE(item && item.location || 0, 17);
	payload[19] = item && item.type || 0;
	payload[20] = valid ? 0 : 1;
	const packets = [staticPacket(0xa0, payload)];
	if (valid) {
		if (isPotion) {
			session.potionCount += item.count;
			progress.potionCount = session.potionCount;
		}
		else {
			progress.items.push({
				index: inventoryIndex, itemId: item.itemId, type: item.type, location: item.location,
				wearLocation: 0, rarity: item.rarity,
				bonuses: { str: item.str || 0, vit: item.vit || 0, int: item.int || 0 },
				viewId: item.viewId
			});
		}
		session.groundItems.delete(id);
		packets.push(entityAction(PLAYER_GID, id, 0, 1), itemDisappear(id));
		if (session.world) session.world.pickedUp(session, id);
	}
	webSocket.send(Buffer.concat(packets));
}

function skillList(session = {}) {
	const progress = session.progress || getProgress(session);
	const skills = [
		{ id: SKILL_BASH, type: 1, cost: 8, range: 1, name: 'SM_BASH' },
		{ id: SKILL_FIRST_AID, type: 4, cost: 3, range: 1, name: 'NV_FIRSTAID' }
	];
	const entries = skills.map(skill => {
		const entry = Buffer.alloc(37);
		entry.writeInt16LE(skill.id, 0);
		entry.writeInt32LE(skill.type, 2);
		entry.writeInt16LE(skill.id === SKILL_BASH ? progress.bashLevel : 1, 6);
		entry.writeInt16LE(skill.cost, 8);
		entry.writeInt16LE(skill.range, 10);
		writeString(entry, 12, 24, skill.name);
		entry[36] = skill.id === SKILL_BASH && progress.bashLevel < 10 ? 1 : 0;
		return entry;
	});
	return variablePacket(0x10f, Buffer.concat(entries));
}

function defaultShortcuts() {
	const shortcuts = Array.from({ length: SHORTCUT_COUNT }, () => ({ isSkill: 0, id: 0, count: 0 }));
	shortcuts[0] = { isSkill: 1, id: SKILL_BASH, count: 1 };
	shortcuts[1] = { isSkill: 1, id: SKILL_FIRST_AID, count: 1 };
	shortcuts[2] = { isSkill: 0, id: POTION_ID, count: 0 };
	return shortcuts;
}

function shortcutList(shortcuts) {
	const packet = Buffer.alloc(2 + SHORTCUT_COUNT * 7);
	packet.writeUInt16LE(0x7d9, 0);
	shortcuts.forEach((shortcut, index) => {
		const offset = 2 + index * 7;
		packet[offset] = shortcut.isSkill;
		packet.writeUInt32LE(shortcut.id, offset + 1);
		packet.writeInt16LE(shortcut.count, offset + 5);
	});
	return packet;
}

function skillFailure(id) {
	const payload = Buffer.alloc(8);
	payload.writeUInt16LE(id, 0);
	payload[7] = 1; // generic skill failure
	return staticPacket(0x110, payload);
}

function useSkill(webSocket, session, packet) {
	const level = packet.readInt16LE(2);
	const id = packet.readUInt16LE(4);
	const target = packet.readUInt32LE(6);
	const monster = session.monsters.get(target);
	const cost = id === SKILL_BASH ? 8 : id === SKILL_FIRST_AID ? 3 : 0;
	const validTarget = id === SKILL_FIRST_AID ? target === PLAYER_GID :
		id === SKILL_BASH && monster && Math.max(Math.abs(monster.position[0] - session.position[0]),
			Math.abs(monster.position[1] - session.position[1])) <= 1;
	if (!cost || level < 1 || level > (id === SKILL_BASH ? (session.progress || getProgress(session)).bashLevel : 1) || session.playerHP <= 0 || session.playerSP < cost || !validTarget) {
		webSocket.send(skillFailure(id));
		return;
	}
	stopAttacking(session);
	session.sitting = false;
	session.playerSP -= cost;
	const packets = [statusChange(7, session.playerSP)];
	if (session.world && id === SKILL_FIRST_AID) session.world.skill(session, id, level);
	if (id === SKILL_FIRST_AID) {
		const healed = Math.min(5, maxHP(session) - session.playerHP);
		session.playerHP += healed;
		const payload = Buffer.alloc(13);
		payload.writeUInt16LE(id, 0);
		payload.writeInt16LE(level, 2);
		payload.writeUInt32LE(PLAYER_GID, 4);
		payload.writeUInt32LE(PLAYER_GID, 8);
		payload[12] = 1;
		packets.push(staticPacket(0x11a, payload));
		if (healed) packets.push(recovery(5, healed));
		packets.push(statusChange(5, session.playerHP));
	}
	else {
		const damage = 20 + 10 * level + equipmentBonuses(session).str;
		monster.hp = Math.max(0, monster.hp - damage);
		if (session.world) session.world.skill(session, id, level, monster, damage);
		const payload = Buffer.alloc(29);
		payload.writeUInt16LE(id, 0);
		payload.writeUInt32LE(PLAYER_GID, 2);
		payload.writeUInt32LE(target, 6);
		payload.writeUInt32LE(Date.now() >>> 0, 10);
		payload.writeInt32LE(ATTACK_DELAY_MS, 14);
		payload.writeInt32LE(ATTACK_DELAY_MS, 18);
		payload.writeInt16LE(damage, 22);
		payload.writeInt16LE(level, 24);
		payload.writeInt16LE(1, 26);
		packets.push(staticPacket(0x114, payload), monsterHP(monster));
	}
	if (monster && !monster.hp) packets.push(...awardExperience(session));
	webSocket.send(Buffer.concat(packets));
	if (monster && !monster.hp) removeDefeatedMonster(webSocket, session, monster);
}

function findSpawnPosition(session) {
	const occupied = new Set([...session.monsters.values()].map(m => m.position.join(',')));
	for (let r = 2; r <= 8; r++) {
		for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
			if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
			const pos = [session.position[0] + dx, session.position[1] + dy];
			if (pos[0] >= 0 && pos[1] >= 0 && pos[0] <= 1023 && pos[1] <= 1023 && !occupied.has(pos.join(','))) return pos;
		}
	}
	return null;
}

function sendMonsterName(webSocket, session, id) {
	if (session.world && session.world.sendName(session, webSocket, id)) return;
	const monster = session.monsters.get(id) || (session.demoActors && session.demoActors.get(id));
	if (!monster) {
		return;
	}

	const payload = Buffer.alloc(28);
	payload.writeUInt32LE(id, 0);
	writeString(payload, 4, 24, monster.name);
	webSocket.send(staticPacket(0x95, payload));
}

// RECOVERY increments client HP and shows a green number. Send an absolute
// status update after it so client and server stay synchronized.
function recovery(variable, amount) {
	const payload = Buffer.alloc(4);
	payload.writeInt16LE(variable, 0);
	payload.writeInt16LE(amount, 2);
	return staticPacket(0x13d, payload);
}

function notifyEffect(id, effect) {
	const payload = Buffer.alloc(8);
	payload.writeUInt32LE(id, 0);
	payload.writeInt32LE(effect, 4);
	return staticPacket(0x1f3, payload);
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

module.exports = {
	openSession,
	checkpointSession,
	restoreSession,
	closeSession,
	handlePackets,
	acceptCharacterList,
	createMockAccount,
	characterRecord,
	acceptLogin,
	acceptMapEntry,
	attackMonster,
	spawnDemoActors,
	contactNpc,
	botTick,
	pickupItem,
	entityAction,
	handlePacket,
	monsterEntry,
	monsterHP,
	monsterHit,
	spawnMonsters,
	itemDisappear,
	groundItem,
	findSpawnPosition,
	stopMove,
	staticPacket,
	variablePacket,
	monsterMove,
	monsterTick,
	getProgress,
	awardExperience,
	defaultShortcuts,
	skillList,
	shortcutList,
	potionInventory,
	equipmentInventory,
	rollLoot,
	packetLength,
	packMove,
	packMoveData,
	packPosition,
	playerMove,
	sendRawAndPacket,
	unpackMove,
	vanish
};

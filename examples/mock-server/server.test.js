'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
	acceptCharacterList,
	createMockAccount,
	acceptLogin,
	acceptMapEntry,
	attackMonster,
	entityAction,
	handlePacket,
	monsterEntry,
	monsterMove,
	monsterTick,
	findSpawnPosition,
	defaultShortcuts,
	skillList,
	shortcutList,
	potionInventory,
	equipmentInventory,
	rollLoot,
	packetLength,
	packMove,
	packPosition,
	playerMove,
	sendRawAndPacket,
	unpackMove,
	vanish
} = require('./server');

test('login response includes a 32-byte local server entry', () => {
	const packet = acceptLogin();
	assert.equal(packet.readUInt16LE(0), 0x69);
	assert.equal(packet.readUInt16LE(2), packet.length);
	assert.equal(packet.length, 4 + 16 + 26 + 1 + 32);
	assert.equal(packet.readUInt16LE(packet.length - 32 + 4), 6121);
});

test('character response contains one 144-byte novice record', () => {
	const packet = acceptCharacterList();
	assert.equal(packet.readUInt16LE(0), 0x6b);
	assert.equal(packet.readUInt16LE(2), packet.length);
	assert.equal(packet.length, 4 + 23 + 144);
	assert.equal(packet.subarray(4 + 23 + 78, 4 + 23 + 102).toString('ascii').replace(/\0+$/, ''), 'Mock Novice');
});

test('map-entry and monster packets match the client packet sizes', () => {
	assert.equal(acceptMapEntry([150, 150]).length, 11);
	assert.equal(monsterEntry({
		id: 3_000_000,
		job: 1002,
		position: [153, 151]
	}).length, 55);
});

test('character server accepts the six-byte keepalive packet', () => {
	assert.equal(packetLength('character', 0x187, Buffer.alloc(6), 0), 6);
});

test('map server accepts the two-byte cancel-lockon packet', () => {
	assert.equal(packetLength('map', 0x118, Buffer.from([0x18, 0x01]), 0), 2);
	assert.equal(packetLength('map', 0x998, Buffer.alloc(8), 0), 8);
});

test('loot rolls rarity before selecting an item from that rarity pool', () => {
	const values = [0.99, 0.66];
	const drop = rollLoot(() => values.shift());
	assert.equal(drop.rarity, 'legendary');
	assert.equal(drop.itemId, 2316);
	assert.equal(drop.type, 5);
	assert.equal(drop.vit, 4);
	assert.equal(values.length, 0);

	const tierAt = roll => {
		const sequence = [roll, 0];
		return rollLoot(() => sequence.shift()).rarity;
	};
	assert.equal(tierAt(0.5999), 'common');
	assert.equal(tierAt(0.6), 'uncommon');
	assert.equal(tierAt(0.85), 'rare');
	assert.equal(tierAt(0.95), 'epic');
	assert.equal(tierAt(0.99), 'legendary');

	const equipped = { index: 3, itemId: 1201, type: 4, location: 2, wearLocation: 2 };
	const list = equipmentInventory([equipped]);
	assert.equal(list.readUInt16LE(0), 0xa4);
	assert.equal(list.readUInt16LE(2), 24);
	assert.equal(list.readUInt16LE(4), 3);
	assert.equal(list.readUInt16LE(10), 2);
});

test('equipment can be picked up, equipped, and unequipped with stat bonuses', () => {
	const session = { role: 'map', position: [150, 150], playerHP: 100, playerSP: 50, monsters: new Map(),
		groundItems: new Map([[4_000_001, { id: 4_000_001, itemId: 1201, type: 4, location: 2, viewId: 1, rarity: 'rare', str: 3, position: [150, 150], count: 1 }]]) };
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	const pickup = Buffer.alloc(6);
	pickup.writeUInt32LE(4_000_001, 2);
	handlePacket(socket, session, 0x7e4, pickup);
	assert.equal(messages[0].readUInt16LE(0), 0xa0);
	assert.equal(messages[0].readUInt16LE(6), 1201);
	assert.equal(messages[0][21], 4);
	assert.equal(session.progress.items[0].index, 3);

	const wear = Buffer.alloc(6);
	wear.writeUInt16LE(0xa9, 0);
	wear.writeUInt16LE(3, 2);
	handlePacket(socket, session, 0xa9, wear);
	assert.equal(messages[1].readUInt16LE(0), 0xaa);
	assert.equal(messages[1].readUInt16LE(6), 1);
	assert.equal(messages[1][8], 1);
	assert.equal(session.progress.items[0].wearLocation, 2);
	assert.equal(session.progress.items[0].bonuses.str, 3);

	const monster = { id: 3_000_001, hp: 30, maxHP: 30, position: [151, 150] };
	session.monsters.set(monster.id, monster);
	attackMonster(socket, session, monster.id);
	assert.equal(monster.hp, 7);

	const takeoff = Buffer.alloc(4);
	takeoff.writeUInt16LE(0xab, 0);
	takeoff.writeUInt16LE(3, 2);
	handlePacket(socket, session, 0xab, takeoff);
	assert.equal(messages[4].readUInt16LE(0), 0xac);
	assert.equal(messages[4][6], 1);
	assert.equal(session.progress.items[0].wearLocation, 0);

	const modernWear = Buffer.alloc(8);
	modernWear.writeUInt16LE(0x998, 0);
	modernWear.writeUInt16LE(3, 2);
	handlePacket(socket, session, 0x998, modernWear);
	assert.equal(messages[6].readUInt16LE(0), 0x999);
	assert.equal(messages[6][10], 0);
	handlePacket(socket, session, 0xab, takeoff);
	assert.equal(messages[8].readUInt16LE(0), 0x99a);
	assert.equal(messages[8][8], 0);
});

test('map server reads variable-length public chat packets', () => {
	const chat = Buffer.from([0xf3, 0x00, 0x0d, 0x00, 0x68, 0x69, 0x00, 0, 0, 0, 0, 0, 0]);
	assert.equal(packetLength('map', 0xf3, chat, 0), chat.length);
});

test('player movement notification encodes start and destination coordinates', () => {
	const packet = playerMove(2_000_002, [150, 150], [321, 456]);
	assert.equal(packet.length, 12);
	assert.equal(packet.readUInt16LE(0), 0x87);
	assert.deepEqual(decodeMoveData(packet, 6), [150, 150, 321, 456]);
});

test('monster movement notification encodes source, destination, and monster ID', () => {
	const packet = monsterMove(3_000_001, [150, 150], [151, 152]);
	assert.equal(packet.length, 16);
	assert.equal(packet.readUInt16LE(0), 0x86);
	assert.equal(packet.readUInt32LE(2), 3_000_001);
	assert.deepEqual(decodeMoveData(packet, 6), [150, 150, 151, 152]);
});

test('raw account ID and following packet are sent in separate WebSocket messages', () => {
	const messages = [];
	const webSocket = { send: message => messages.push(message) };
	const raw = Buffer.alloc(4);
	raw.writeUInt32LE(2_000_001);
	const packet = acceptMapEntry([150, 150]);

	sendRawAndPacket(webSocket, raw, packet);

	assert.equal(messages.length, 2);
	assert.equal(messages[0].length, 4);
	assert.equal(messages[0].readUInt32LE(0), 2_000_001);
	assert.equal(messages[1].readUInt16LE(0), 0x73);
});

test('movement coordinates round-trip using the RO 5-byte position encoding', () => {
	const movement = Buffer.alloc(5);
	movement.writeUInt16LE(0x0437, 0);
	packMove(movement, 2, 321, 456);
	assert.deepEqual(unpackMove(movement, 2), [321, 456]);
});

test('combat packet encodes a regular damaging hit and death', () => {
	const packet = entityAction(2_000_001, 3_000_000, 20, 0);
	assert.equal(packet.length, 29);
	assert.equal(packet.readUInt16LE(0), 0x8a);
	assert.equal(packet.readUInt32LE(2), 2_000_001);
	assert.equal(packet.readUInt32LE(6), 3_000_000);
	assert.equal(packet.readInt32LE(14), 500);
	assert.equal(packet.readInt32LE(18), 500);
	assert.equal(packet.readInt16LE(22), 20);
	assert.equal(packet.readInt16LE(24), 1);
	assert.equal(packet[26], 0);
	assert.equal(packet.readInt16LE(27), 0);
	assert.equal(vanish(3_000_000).readUInt8(6), 1);
});

test('attacks use the map AID and delay death until the last hit lands', async () => {
	const monster = { id: 3_000_000, hp: 20, maxHP: 60, position: [151, 150], job: 1002, name: 'Poring' };
	const session = { position: [150, 150], playerHP: 100, monsters: new Map([[monster.id, monster]]) };
	const messages = [];
	const socket = { readyState: 1, send: message => messages.push(message) };
	assert.equal(attackMonster(socket, session, monster.id), false);
	assert.equal(session.monsters.size, 0);
	assert.equal(messages.length, 1);
	assert.equal(messages[0].readUInt32LE(2), 2_000_001);
	assert.equal(messages[0].readUInt32LE(6), monster.id);
	assert.equal(messages[0].readUInt16LE(29), 0x977);
	assert.equal(messages[0].readUInt32LE(35), 0);
	assert.equal(attackMonster(socket, session, monster.id), false);
	await new Promise(resolve => setTimeout(resolve, 650));
	assert.equal(messages.length, 2);
	assert.equal(messages[1].readUInt16LE(0), 0x80);
	assert.equal(messages[1].readUInt32LE(2), monster.id);
	assert.equal(messages[1][6], 1);
	socket.readyState = 3;
});

test('continuous attacks repeat and cancel lockon stops them', async () => {
	const monster = { id: 3_000_001, hp: 60, maxHP: 60, position: [151, 150] };
	const session = { role: 'map', position: [150, 150], playerHP: 100, monsters: new Map([[monster.id, monster]]) };
	const messages = [];
	const socket = { readyState: 1, send: message => messages.push(message) };
	const request = Buffer.alloc(7);
	request.writeUInt32LE(monster.id, 2);
	request[6] = 7;
	handlePacket(socket, session, 0x0369, request);
	assert.equal(monster.hp, 40);
	await new Promise(resolve => setTimeout(resolve, 550));
	assert.equal(monster.hp, 20);
	handlePacket(socket, session, 0x0118, Buffer.alloc(2));
	assert.equal(session.attackTimer, null);
	assert.equal(messages.length, 2);
});

test('non-attack actions and targets out of range do not cause damage', () => {
	const monster = { id: 3_000_001, hp: 60, maxHP: 60, position: [153, 150] };
	const session = { role: 'map', position: [150, 150], playerHP: 100, monsters: new Map([[monster.id, monster]]) };
	const messages = [];
	const socket = { readyState: 1, send: message => messages.push(message) };
	const request = Buffer.alloc(7);
	request.writeUInt32LE(monster.id, 2);
	request[6] = 7;
	handlePacket(socket, session, 0x0369, request);
	monster.position = [151, 150];
	request[6] = 2;
	handlePacket(socket, session, 0x0369, request);
	assert.equal(monster.hp, 60);
	assert.equal(messages.length, 1);
	assert.equal(messages[0][26], 2); // sitting animation
	assert.ok(!session.attackTimer);
});

function decodeMoveData(packet, offset) {
	const a = packet[offset];
	const b = packet[offset + 1];
	const c = packet[offset + 2];
	const d = packet[offset + 3];
	const e = packet[offset + 4];

	return [
		(a << 2) | (b >> 6),
		((b & 0x3f) << 4) | (c >> 4),
		((d & 0xfc) >> 2) | ((c & 0x0f) << 6),
		((d & 0x03) << 8) | e
	];
}

test('weapon attack sound is set for unarmed and equipped characters', () => {
	const fs = require('node:fs');
	const vm = require('node:vm');
	const path = require('node:path');
	let init;
	const pending = [];
	const dependencies = {
		'Core/Client': { loadFile: (file, callback) => { if (callback) pending.push(callback); } },
		'DB/DBManager': {
			getWeaponSound: id => `sound-${id}`,
			getWeaponPath: id => `weapon-${id}`
		},
		'DB/Monsters/ShadowTable': {},
		'DB/Jobs/MountTable': {},
		'./EntityAction': () => {}
	};
	const code = fs.readFileSync(path.join(__dirname, '../../src/Renderer/Entity/EntityView.js'), 'utf8');
	vm.runInNewContext(code, { define: factory => { init = factory(id => dependencies[id]); } });
	const entity = { sound: {}, _sex: 0 };
	init.call(entity);
	entity.weapon = 0;
	assert.equal(entity.sound.attackFile, 'sound-0');
	entity.weapon = 1;
	assert.equal(entity.sound.attackFile, 'sound-1');
	entity.weapon = 0;
	pending.forEach(callback => callback());
	assert.equal(entity.sound.attackFile, 'sound-0');
});


test('potion inventory and item-use requests heal, decrement and reject invalid uses', () => {
	assert.equal(packetLength('map', 0x439, Buffer.alloc(8), 0), 8);
	const list = potionInventory(10);
	assert.equal(list.readUInt16LE(0), 0xa3);
	assert.equal(list.readUInt16LE(2), 14);
	assert.equal(list.readUInt16LE(4), 2);
	assert.equal(list.readUInt16LE(6), 501);
	assert.equal(list.readInt16LE(10), 10);
	const session = { role: 'map', playerHP: 75, potionCount: 2 };
	const messages = [];
	const socket = { send: packet => messages.push(packet) };
	const use = Buffer.alloc(8);
	use.writeUInt16LE(2, 2);
	use.writeUInt32LE(2_000_001, 4);
	handlePacket(socket, session, 0x439, use);
	assert.equal(session.playerHP, 100);
	assert.equal(session.potionCount, 1);
	assert.equal(messages[0].readUInt16LE(0), 0xa8);
	assert.equal(messages[0].readUInt16LE(4), 1);
	assert.equal(messages[0][6], 1);
	assert.equal(messages[0].readUInt16LE(7), 0x13d);
	assert.equal(messages[0].readInt16LE(9), 5);
	assert.equal(messages[0].readInt16LE(11), 25);
	assert.equal(messages[0].readUInt16LE(13), 0xb0);
	assert.equal(messages[0].readInt32LE(17), 100);
	assert.equal(messages[0].readUInt16LE(21), 0x1f3);
	assert.equal(messages[0].readUInt32LE(23), 2_000_001);
	assert.equal(messages[0].readInt32LE(27), 78);
	session.playerHP = 0;
	handlePacket(socket, session, 0x439, use);
	assert.equal(messages[1][6], 0);
	assert.equal(session.potionCount, 1);
	session.playerHP = 50;
	use.writeUInt16LE(99, 2);
	handlePacket(socket, session, 0x439, use);
	assert.equal(messages[2][6], 0);
	assert.equal(session.playerHP, 50);
	session.potionCount = 0;
	use.writeUInt16LE(2, 2);
	handlePacket(socket, session, 0x439, use);
	assert.equal(messages[3][6], 0);
});

test('lethal monster attack sends death once, blocks actions, and permits revival', async () => {
	const monster = { id: 3_000_001, hp: 60, maxHP: 60, position: [151, 150] };
	const session = { role: 'map', position: [150, 150], playerHP: 5, potionCount: 2, monsters: new Map([[monster.id, monster]]) };
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	monsterTick(socket, session);
	assert.equal(session.playerHP, 0);
	monsterTick(socket, session);
	assert.equal(messages.length, 1);
	handlePacket(socket, session, 0x0437, Buffer.alloc(5));
	assert.deepEqual(session.position, [150, 150]);
	assert.equal(attackMonster(socket, session, monster.id), false);
	await new Promise(resolve => setTimeout(resolve, 650));
	assert.equal(messages[1].readUInt16LE(0), 0x80);
	assert.equal(messages[1].readUInt32LE(2), 2_000_001);
	assert.equal(messages[1][6], 1);
	handlePacket(socket, session, 0xb2, Buffer.from([0xb2, 0, 0]));
	assert.equal(session.playerHP, 100);
	assert.equal(messages[2].readUInt16LE(0), 0x148);
	assert.equal(messages[2].readUInt32LE(2), 2_000_001);
	assert.equal(messages[2].readUInt16LE(8), 0xb0);
	assert.equal(messages[2].readUInt16LE(24), 0x1f3);
	assert.equal(messages[2].readUInt32LE(26), 2_000_001);
	assert.equal(messages[2].readInt32LE(30), 77);
	assert.equal(packetLength('map', 0xb2, Buffer.alloc(3), 0), 3);
	assert.equal(packetLength('map', 0x292, Buffer.alloc(2), 0), 2);
});

test('monsters reserve distinct tiles while chasing and respawning', () => {
	const monsters = [
		{ id: 1, position: [153, 150] },
		{ id: 2, position: [153, 151] },
		{ id: 3, position: [153, 149] }
	];
	const session = { position: [150, 150], playerHP: 100, monsters: new Map(monsters.map(m => [m.id, m])) };
	const socket = { readyState: 1, send: () => {} };
	for (let i = 0; i < 2; i++) {
		monsterTick(socket, session);
		assert.equal(new Set(monsters.map(m => m.position.join(','))).size, monsters.length);
		assert.ok(monsters.every(m => m.position.join(',') !== session.position.join(',')));
	}
	const spawn = findSpawnPosition(session);
	assert.ok(!monsters.some(m => m.position.join(',') === spawn.join(',')));
});


test('skill and hotkey packets match client layouts and shortcut changes are kept for the session', () => {
	const skills = skillList();
	assert.equal(skills.readUInt16LE(0), 0x10f);
	assert.equal(skills.readUInt16LE(2), 78);
	assert.equal(skills.readInt16LE(4), 5);
	assert.equal(skills.readInt32LE(6), 1);
	assert.equal(skills.readInt16LE(10), 1);
	assert.equal(skills.readInt16LE(41), 142);
	assert.equal(skills.readInt32LE(43), 4);
	const session = { role: 'map', shortcuts: defaultShortcuts() };
	let bar = shortcutList(session.shortcuts);
	assert.equal(bar.length, 268);
	assert.equal(bar.readUInt16LE(0), 0x7d9);
	assert.equal(bar[2], 1);
	assert.equal(bar.readUInt32LE(3), 5);
	assert.equal(bar.readUInt32LE(10), 142);
	assert.equal(bar.readUInt32LE(17), 501);
	const change = Buffer.alloc(11);
	change.writeUInt16LE(4, 2);
	change[4] = 1;
	change.writeUInt32LE(142, 5);
	change.writeInt16LE(1, 9);
	handlePacket({}, session, 0x2ba, change);
	bar = shortcutList(session.shortcuts);
	assert.equal(bar[30], 1);
	assert.equal(bar.readUInt32LE(31), 142);
	change.writeUInt16LE(38, 2);
	handlePacket({}, session, 0x2ba, change);
	assert.equal(session.shortcuts.length, 38);
	assert.equal(packetLength('map', 0x2ba, change, 0), 11);
});

test('bash damages monsters, spends SP, and sends skill animation and death', async () => {
	const monster = { id: 3_000_001, hp: 30, maxHP: 60, position: [151, 150] };
	const session = { role: 'map', position: [150, 150], playerHP: 100, playerSP: 50, monsters: new Map([[monster.id, monster]]) };
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	const request = Buffer.alloc(10);
	request.writeInt16LE(1, 2);
	request.writeUInt16LE(5, 4);
	request.writeUInt32LE(monster.id, 6);
	assert.equal(packetLength('map', 0x83c, request, 0), 10);
	handlePacket(socket, session, 0x83c, request);
	assert.equal(session.playerSP, 42);
	assert.equal(session.monsters.size, 0);
	const response = messages[0];
	assert.equal(response.readUInt16LE(0), 0xb0);
	assert.equal(response.readUInt16LE(2), 7);
	assert.equal(response.readInt32LE(4), 42);
	assert.equal(response.readUInt16LE(8), 0x114);
	assert.equal(response.readUInt16LE(10), 5);
	assert.equal(response.readUInt32LE(12), 2_000_001);
	assert.equal(response.readUInt32LE(16), monster.id);
	assert.equal(response.readInt16LE(32), 30);
	assert.equal(response.readInt16LE(36), 1);
	assert.equal(response.readUInt16LE(39), 0x977);
	await new Promise(resolve => setTimeout(resolve, 650));
	assert.equal(messages[1].readUInt16LE(0), 0x80);
	assert.equal(messages[1][6], 1);
	socket.readyState = 3;
});

test('first aid heals self and invalid skills or targets fail without consuming SP', () => {
	const monster = { id: 3_000_001, hp: 60, position: [154, 150] };
	const session = { role: 'map', position: [150, 150], playerHP: 90, playerSP: 10, monsters: new Map([[monster.id, monster]]) };
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	const request = Buffer.alloc(10);
	request.writeInt16LE(1, 2);
	request.writeUInt16LE(142, 4);
	request.writeUInt32LE(2_000_001, 6);
	handlePacket(socket, session, 0x83c, request);
	assert.equal(session.playerHP, 95);
	assert.equal(session.playerSP, 7);
	assert.equal(messages[0].readUInt16LE(8), 0x11a);
	assert.equal(messages[0].readUInt16LE(23), 0x13d);
	assert.equal(messages[0].readInt16LE(25), 5);
	assert.equal(messages[0].readInt16LE(27), 5);
	assert.equal(messages[0].readUInt16LE(29), 0xb0);
	assert.equal(messages[0].readInt32LE(33), 95);
	request.writeUInt16LE(5, 4);
	request.writeUInt32LE(monster.id, 6);
	handlePacket(socket, session, 0x83c, request);
	assert.equal(messages[1].readUInt16LE(0), 0x110);
	assert.equal(messages[1][8], 0);
	assert.equal(session.playerSP, 7);
	assert.equal(monster.hp, 60);
	request.writeUInt16LE(999, 4);
	handlePacket(socket, session, 0x83c, request);
	assert.equal(messages[2].readUInt16LE(0), 0x110);
	session.playerHP = 0;
	request.writeUInt16LE(142, 4);
	request.writeUInt32LE(2_000_001, 6);
	handlePacket(socket, session, 0x83c, request);
	assert.equal(session.playerSP, 7);
	assert.equal(session.playerHP, 0);
});

test('mock skills use renderable client effect mappings', () => {
	const fs = require('node:fs');
	const vm = require('node:vm');
	const path = require('node:path');
	let effects;
	const ids = { SM_BASH: 5, NV_FIRSTAID: 142 };
	const code = fs.readFileSync(path.join(__dirname, '../../src/DB/Skills/SkillEffect.js'), 'utf8');
	vm.runInNewContext(code, { define: (deps, factory) => { effects = factory(ids); } });
	assert.equal(effects[5].effectId, 16);
	assert.equal(effects[5].hitEffectId, 147);
	assert.equal(effects[142].effectId, 78);
});

test('healing at full HP does not display a recovery number or change HP', () => {
	const session = { role: 'map', playerHP: 100, playerSP: 50, potionCount: 1, monsters: new Map() };
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	const potion = Buffer.alloc(8);
	potion.writeUInt16LE(2, 2);
	potion.writeUInt32LE(2_000_001, 4);
	handlePacket(socket, session, 0x439, potion);
	assert.equal(messages[0].readUInt16LE(7), 0xb0);
	assert.equal(messages[0].readUInt16LE(15), 0x1f3);
	const skill = Buffer.alloc(10);
	skill.writeInt16LE(1, 2);
	skill.writeUInt16LE(142, 4);
	skill.writeUInt32LE(2_000_001, 6);
	handlePacket(socket, session, 0x83c, skill);
	assert.equal(messages[1].readUInt16LE(23), 0xb0);
	assert.equal(session.playerHP, 100);
});

test('one-shot STR effects wait for the file and textures before starting', () => {
	const fs = require('node:fs');
	const vm = require('node:vm');
	const path = require('node:path');
	let StrEffect;
	let loaded = null;
	const Client = { loadFile: () => loaded };
	const glMatrix = { mat4: { create: () => new Float32Array(16) } };
	const code = fs.readFileSync(path.join(__dirname, '../../src/Renderer/Effects/StrEffect.js'), 'utf8');
	vm.runInNewContext(code, { define: (dependencies, factory) => { StrEffect = factory({}, glMatrix, Client); } });
	const effect = new StrEffect('data/texture/effect/recovery.str', [0, 0, 0], 100);
	const frames = [];
	effect.renderAnimation = (gl, material, animation) => frames.push(material);
	effect.render({}, 100);
	const layer = { materials: [undefined], anikeynum: 1, animations: [{
		frame: 0, type: 0, srcalpha: 1, destalpha: 1, angle: 0, aniframe: 0,
		color: [1, 1, 1, 1], pos: [0, 0], uv: Array(8).fill(0), xy: Array(8).fill(0)
	}] };
	loaded = { fps: 10, maxKey: 5, layernum: 1, layers: [layer] };
	effect.render({}, 2000);
	assert.ok(!effect.needCleanUp);
	assert.equal(frames.length, 0);
	layer.materials[0] = 'texture';
	effect.render({}, 3000);
	assert.equal(effect.startTick, 3000);
	assert.deepEqual(frames, ['texture']);
	assert.ok(!effect.needCleanUp);
	effect.render({}, 3600);
	assert.equal(effect.needCleanUp, true);

	// Cached effects keep their requested future start time.
	const scheduled = new StrEffect('cached.str', [0, 0, 0], 5000);
	scheduled.renderAnimation = () => frames.push('scheduled');
	scheduled.render({}, 4000);
	assert.equal(scheduled.startTick, 5000);
	assert.equal(frames.length, 1);
	scheduled.render({}, 5000);
	assert.equal(frames[1], 'scheduled');

	// A permanently missing texture cannot leak an effect indefinitely.
	loaded = null;
	const missing = new StrEffect('missing.str', [0, 0, 0], 0);
	missing.render({}, 15001);
	assert.equal(missing.needCleanUp, true);
});


function makeCharacterRequest(name, slot, head, color, legacy = false) {
	const packet = Buffer.alloc(legacy ? 37 : 31);
	packet.writeUInt16LE(legacy ? 0x67 : 0x970, 0);
	packet.write(name, 2, 24, 'ascii');
	if (legacy) packet.set([2, 3, 4, 5, 6, 7], 26);
	const offset = legacy ? 32 : 26;
	packet[offset] = slot;
	packet.writeInt16LE(color, offset + 1);
	packet.writeInt16LE(head, offset + 3);
	return packet;
}

test('character creation packets build selectable roster entries that survive reconnect', () => {
	const account = createMockAccount();
	const session = { role: 'character', account };
	const messages = [];
	const socket = { send: packet => messages.push(packet) };
	const request = makeCharacterRequest('Alice', 1, 8, 3);
	assert.equal(packetLength('character', 0x970, request, 0), 31);
	handlePacket(socket, session, 0x970, request);
	assert.equal(messages.length, 1);
	const response = messages[0];
	assert.equal(response.length, 146);
	assert.equal(response.readUInt16LE(0), 0x6d);
	assert.equal(response.readUInt32LE(2), 2_000_003);
	assert.equal(response.readUInt16LE(60), 8);
	assert.equal(response.readUInt16LE(76), 3);
	assert.equal(response.subarray(80, 104).toString('ascii').replace(/\0+$/, ''), 'Alice');
	assert.equal(response[110], 1);
	assert.deepEqual([...response.subarray(104, 110)], [1, 1, 1, 1, 1, 1]);

	// A new character connection reads the same account roster.
	const reconnect = { role: 'character', account };
	handlePacket(socket, reconnect, 0x65, Buffer.alloc(17));
	const roster = messages[2];
	assert.equal(roster.readUInt16LE(0), 0x6b);
	assert.equal(roster.length, 27 + 2 * 144);
	assert.deepEqual(roster.subarray(27 + 144), response.subarray(2));
	handlePacket(socket, reconnect, 0x66, Buffer.from([0x66, 0, 1]));
	assert.equal(messages[3].readUInt16LE(0), 0x71);
	assert.equal(messages[3].readUInt32LE(2), 2_000_003);
	handlePacket(socket, reconnect, 0x66, Buffer.from([0x66, 0, 8]));
	assert.equal(messages[4].readUInt16LE(0), 0x6c);
});

test('legacy creation uses supplied stats and rejects invalid or duplicate entries', () => {
	const account = createMockAccount();
	const session = { role: 'character', account };
	const messages = [];
	const socket = { send: packet => messages.push(packet) };
	const legacy = makeCharacterRequest('Legacy', 2, 5, 2, true);
	assert.equal(packetLength('character', 0x67, legacy, 0), 37);
	handlePacket(socket, session, 0x67, legacy);
	assert.equal(messages[0].readUInt16LE(0), 0x6d);
	assert.deepEqual([...messages[0].subarray(104, 110)], [2, 3, 4, 5, 6, 7]);
	const cases = [
		[makeCharacterRequest('legacy', 3, 2, 0), 0],
		[makeCharacterRequest('New', 2, 2, 0), 3],
		[makeCharacterRequest('New', 9, 2, 0), 3],
		[makeCharacterRequest('', 3, 2, 0), 2],
		[makeCharacterRequest('BadHair', 3, 99, 0), 255]
	];
	for (const [packet, error] of cases) {
		handlePacket(socket, session, 0x970, packet);
		assert.deepEqual(messages.at(-1), Buffer.from([0x6e, 0, error]));
	}
	assert.equal(account.characters.length, 2);
	assert.equal(account.nextCharacterId, 2_000_004);
});

test('client character-info parser reads a standalone creation response', () => {
	const fs = require('node:fs');
	const vm = require('node:vm');
	const path = require('node:path');
	let packetver;
	const source = fs.readFileSync(path.join(__dirname, '../../src/Network/PacketVerManager.js'), 'utf8');
	vm.runInNewContext(source, { console, define: (deps, factory) => { packetver = factory({ get: () => null }); } });
	packetver.value = 20131223;
	const account = createMockAccount();
	const messages = [];
	const socket = { send: packet => messages.push(packet) };
	handlePacket(socket, { role: 'character', account }, 0x970, makeCharacterRequest('Reader', 4, 8, 3));
	const data = messages[0];
	const reader = {
		length: data.length, offset: 2,
		tell() { return this.offset; },
		readULong() { const v = data.readUInt32LE(this.offset); this.offset += 4; return v; },
		readLong() { const v = data.readInt32LE(this.offset); this.offset += 4; return v; },
		readShort() { const v = data.readInt16LE(this.offset); this.offset += 2; return v; },
		readUShort() { const v = data.readUInt16LE(this.offset); this.offset += 2; return v; },
		readUChar() { return data[this.offset++]; },
		readString(n) { return this.readBinaryString(n); },
		readBinaryString(n) { const v = data.subarray(this.offset, this.offset + n).toString('ascii').replace(/\0.*$/, ''); this.offset += n; return v; }
	};
	const result = packetver.parseCharInfo(reader, 0);
	assert.equal(result.length, 1);
	assert.equal(result[0].name, 'Reader');
	assert.equal(result[0].CharNum, 4);
	assert.equal(result[0].head, 8);
	assert.equal(result[0].headpalette, 3);
	assert.equal(reader.tell(), data.length);
});

test('STR renderer translates legacy blend modes and rejects invalid factors', () => {
	const fs = require('node:fs');
	const vm = require('node:vm');
	const path = require('node:path');
	let StrEffect;
	const program = { uniform: {}, attribute: {} };
	const WebGL = { createShaderProgram: () => program };
	const glMatrix = { mat4: { create: () => [], identity: () => {}, rotateZ: () => {} } };
	const code = fs.readFileSync(path.join(__dirname, '../../src/Renderer/Effects/StrEffect.js'), 'utf8');
	vm.runInNewContext(code, { console, define: (deps, factory) => { StrEffect = factory(WebGL, glMatrix, { loadFile: () => null }); } });
	const blends = [];
	const gl = {
		ZERO: 0, ONE: 1, SRC_COLOR: 2, ONE_MINUS_SRC_COLOR: 3,
		SRC_ALPHA: 4, ONE_MINUS_SRC_ALPHA: 5, DST_ALPHA: 6, ONE_MINUS_DST_ALPHA: 7,
		DST_COLOR: 8, ONE_MINUS_DST_COLOR: 9, SRC_ALPHA_SATURATE: 10,
		CONSTANT_COLOR: 11, ONE_MINUS_CONSTANT_COLOR: 12, ARRAY_BUFFER: 13,
		FLOAT: 14, STREAM_DRAW: 15, TEXTURE_2D: 16, TRIANGLE_STRIP: 17,
		createBuffer: () => ({}), blendColor: () => {}, blendFunc: (...args) => blends.push(args),
		uniform4fv: () => {}, uniform2fv: () => {}, uniform3fv: () => {}, uniformMatrix4fv: () => {},
		bindBuffer: () => {}, vertexAttribPointer: () => {}, bufferData: () => {},
		bindTexture: () => {}, drawArrays: () => {}
	};
	StrEffect.init(gl);
	const effect = new StrEffect('hit.str', [150, 150, 0], 0);
	const animation = { xy: Array(8).fill(0), angle: 0, pos: [320, 320], color: [1, 1, 1, 1] };
	animation.srcalpha = 12; animation.destalpha = 2;
	effect.renderAnimation(gl, {}, animation);
	assert.deepEqual(blends.pop(), [gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA]);
	animation.srcalpha = 13;
	effect.renderAnimation(gl, {}, animation);
	assert.deepEqual(blends.pop(), [gl.ONE_MINUS_SRC_ALPHA, gl.SRC_ALPHA]);
	animation.srcalpha = 15; animation.destalpha = 2;
	effect.renderAnimation(gl, {}, animation);
	assert.deepEqual(blends.pop(), [gl.ONE_MINUS_CONSTANT_COLOR, gl.ONE]);
	animation.srcalpha = 1; animation.destalpha = 11;
	effect.renderAnimation(gl, {}, animation);
	assert.equal(blends.length, 0);
});

test('game effect manager renders STR effects in the game camera and entity position', () => {
	const fs = require('node:fs');
	const vm = require('node:vm');
	const path = require('node:path');
	const entity = { position: [150, 151, 3] };
	const calls = [];
	function StrEffect(filename, position, tick) {
		this.filename = filename; this.position = position; this.startTick = tick;
		calls.push(this);
	}
	StrEffect.init = function () { this.ready = true; };
	StrEffect.prototype.init = function () { this.ready = true; };
	StrEffect.prototype.render = function (gl, tick) { this.renderedTick = tick; };
	StrEffect.beforeRender = (gl, modelView, projection) => calls.push([modelView, projection]);
	StrEffect.afterRender = () => {};
	const dependencies = {
		'DB/Effects/EffectTable': { 78: [{ type: 'STR', file: 'recovery', attachedEntity: true }] },
		'DB/Skills/SkillEffect': {}, 'DB/Skills/SkillUnit': {},
		'Core/Events': {}, 'Renderer/Effects/Cylinder': function () {},
		'Renderer/Effects/StrEffect': StrEffect, 'Renderer/Entity/Entity': function () {},
		'Renderer/EntityManager': { get: id => id === 2000001 ? entity : null },
		'Renderer/Renderer': { tick: 100 }, 'Renderer/Map/Altitude': {},
		'Audio/SoundManager': {}, 'Preferences/Map': { effect: true, mineffect: false }
	};
	let manager;
	const code = fs.readFileSync(path.join(__dirname, '../../src/Renderer/EffectManager.js'), 'utf8');
	vm.runInNewContext(code, { define: factory => { manager = factory(id => dependencies[id]); } });
	manager.init({});
	manager.spam(78, 2000001, null, 200);
	assert.equal(calls[0].filename, 'data/texture/effect/recovery.str');
	assert.equal(calls[0].position, entity.position);
	assert.equal(calls[0].startTick, 200);
	const modelView = {}, projection = {};
	manager.render({}, modelView, projection, {}, 200, false);
	assert.equal(calls[0].renderedTick, 200);
	assert.equal(calls[1][0], modelView);
	assert.equal(calls[1][1], projection);
});

test('defeating monsters grants base and job EXP, levels up, and retains progress on reconnect', () => {
	const account = createMockAccount();
	const enter = Buffer.alloc(19);
	enter.writeUInt32LE(account.characters[0].id, 6);
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	const session = { role: 'map', account, position: [150, 150], playerHP: 100, monsters: new Map() };
	handlePacket(socket, session, 0x22d, enter);
	const monster = { id: 3_000_001, hp: 20, maxHP: 60, position: [151, 150] };
	session.monsters.set(monster.id, monster);
	attackMonster(socket, session, monster.id);
	assert.equal(session.progress.baseExp, 25);
	assert.equal(session.progress.jobExp, 20);
	assert.equal(session.progress.baseLevel, 1);
	assert.equal(messages[2].readUInt16LE(43), 0xb0); // first EXP status packet
	assert.equal(attackMonster(socket, session, monster.id), false);
	assert.equal(session.progress.baseExp, 25);
	session.playerHP = 37;
	session.playerSP = 2;
	const next = { id: 3_000_002, hp: 20, maxHP: 60, position: [151, 150] };
	session.monsters.set(next.id, next);
	attackMonster(socket, session, next.id);
	assert.equal(session.progress.baseLevel, 2);
	assert.equal(session.progress.jobLevel, 2);
	assert.equal(session.progress.baseExp, 0);
	assert.equal(session.progress.jobExp, 0);
	const levelResponse = messages[3];
	assert.equal(session.playerHP, 110);
	assert.equal(session.playerSP, 55);
	assert.equal(session.progress.statusPoints, 3);
	assert.equal(session.progress.skillPoints, 1);
	assert.equal(levelResponse.readUInt16LE(91), 0xb0);
	assert.equal(levelResponse.readUInt16LE(93), 6);
	assert.equal(levelResponse.readUInt32LE(95), 110);
	assert.equal(levelResponse.readUInt16LE(99), 0xb0);
	assert.equal(levelResponse.readUInt16LE(101), 8);
	assert.equal(levelResponse.readUInt32LE(103), 55);
	assert.equal(levelResponse.readUInt16LE(183), 0x1f3);
	assert.equal(levelResponse.readInt32LE(189), 371);
	assert.equal(levelResponse.readUInt16LE(193), 0x1f3);
	assert.equal(levelResponse.readInt32LE(199), 158);
	const reconnect = { role: 'map', account, position: [150, 150] };
	handlePacket(socket, reconnect, 0x22d, enter);
	assert.equal(reconnect.progress.baseLevel, 2);
	assert.equal(reconnect.progress, session.progress);
	const roster = acceptCharacterList(account.characters);
	assert.equal(roster.readUInt32LE(27 + 16), 2); // job level
	assert.equal(roster.readUInt16LE(27 + 62), 2); // base level
	socket.readyState = 3;
});

test('defeated monster drops pickable loot; pickup updates inventory exactly once', async () => {
	const monster = { id: 3_000_100, hp: 20, maxHP: 60, position: [151, 150] };
	const session = { role: 'map', position: [150, 150], playerHP: 100, potionCount: 0, monsters: new Map([[monster.id, monster]]) };
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	attackMonster(socket, session, monster.id);
	await new Promise(resolve => setTimeout(resolve, 650));
	const notification = messages[1];
	assert.equal(notification.readUInt16LE(0), 0x80);
	assert.equal(notification.readUInt16LE(7), 0x9e);
	const dropId = notification.readUInt32LE(9);
	const drop = session.groundItems.get(dropId);
	assert.equal(notification.readUInt16LE(13), drop.itemId);
	assert.ok(['common', 'uncommon', 'rare', 'epic', 'legendary'].includes(drop.rarity));
	assert.equal(notification.readUInt16LE(16), 151);
	assert.equal(notification.readUInt16LE(18), 150);
	assert.equal(notification.readUInt16LE(22), 1);
	const pickup = Buffer.alloc(6);
	pickup.writeUInt32LE(dropId, 2);
	assert.equal(packetLength('map', 0x7e4, pickup, 0), 6);
	handlePacket(socket, session, 0x7e4, pickup);
	assert.equal(session.potionCount, drop.type === 0 ? 1 : 0);
	assert.equal(session.groundItems.size, 0);
	const result = messages[2];
	assert.equal(result.readUInt16LE(0), 0xa0);
	assert.equal(result.readUInt16LE(2), drop.type === 0 ? 2 : 3);
	assert.equal(result.readUInt16LE(4), 1);
	assert.equal(result.readUInt16LE(6), drop.itemId);
	assert.equal(result[21], drop.type);
	assert.equal(result[22], 0);
	assert.equal(result.readUInt16LE(23), 0x8a);
	assert.equal(result[47], 1); // pickup action
	assert.equal(result.readUInt16LE(52), 0xa1);
	assert.equal(result.readUInt32LE(54), dropId);
	handlePacket(socket, session, 0x7e4, pickup);
	assert.equal(messages[3][22], 1);
	assert.equal(session.potionCount, drop.type === 0 ? 1 : 0);
	socket.readyState = 3;
});

test('pickup refuses distant or dead players without consuming the loot', () => {
	const item = { id: 4_000_001, itemId: 501, position: [155, 150], count: 1 };
	const session = { role: 'map', position: [150, 150], playerHP: 100, potionCount: 10, groundItems: new Map([[item.id, item]]) };
	const messages = [];
	const socket = { send: packet => messages.push(packet) };
	const packet = Buffer.alloc(6);
	packet.writeUInt32LE(item.id, 2);
	handlePacket(socket, session, 0x7e4, packet);
	assert.equal(messages[0][22], 1);
	session.position = item.position.slice();
	session.playerHP = 0;
	handlePacket(socket, session, 0x7e4, packet);
	assert.equal(messages[1][22], 1);
	assert.equal(session.groundItems.size, 1);
	assert.equal(session.potionCount, 10);
});

test('skill kills award EXP as well as regular attacks', () => {
	const monster = { id: 3_000_001, hp: 30, maxHP: 60, position: [151, 150] };
	const session = { role: 'map', position: [150, 150], playerHP: 100, playerSP: 50, monsters: new Map([[monster.id, monster]]) };
	const socket = { readyState: 1, send: () => {} };
	const request = Buffer.alloc(10);
	request.writeInt16LE(1, 2);
	request.writeUInt16LE(5, 4);
	request.writeUInt32LE(monster.id, 6);
	handlePacket(socket, session, 0x83c, request);
	assert.equal(session.progress.baseExp, 25);
	assert.equal(session.progress.jobExp, 20);
	socket.readyState = 3;
});

test('local attack sounds play per attack packet without duplicate sprite atk sounds', () => {
	const fs = require('node:fs');
	const vm = require('node:vm');
	const path = require('node:path');
	const played = [];
	let init;
	const code = fs.readFileSync(path.join(__dirname, '../../src/Renderer/Entity/EntitySound.js'), 'utf8');
	vm.runInNewContext(code, { define: (_deps, factory) => {
		init = factory({ play: file => played.push(file) }, { getWeaponSound: () => '_hit_mace.wav' });
	} });
	const entity = { objecttype: 0, constructor: { TYPE_PET: 7 } };
	init.call(entity);
	entity.sound.attackFromPacket = true;
	entity.sound.playAttack(); // unarmed character without a weapon field
	entity.sound.play('atk', 5, 1); // same attack's sprite sound
	entity.sound.attackFile = '_hit_sword.wav';
	entity.sound.playAttack();
	entity.sound.playAttack(); // successive attack packets
	assert.deepEqual(played, ['_hit_mace.wav', '_hit_sword.wav', '_hit_sword.wav']);
	entity.sound.attackFromPacket = false;
	entity.sound.free();
	entity.sound.play('atk', 5, 1); // other entities still use sprite sounds
	assert.equal(played.at(-1), '_hit_sword.wav');
	const handler = fs.readFileSync(path.join(__dirname, '../../src/Engine/MapEngine/Entity.js'), 'utf8');
	assert.match(handler, /if \(srcEntity === Session\.Entity\)\s*\{\s*srcEntity\.sound\.playAttack\(\)/);
});

test('demo guide, travel, and player bots use map packets and survive round trips', () => {
	const { spawnDemoActors, botTick } = require('./server');
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	const session = { role: 'map', mapName: 'prontera.gat', mapGeneration: 0, position: [150, 150], playerHP: 45, playerSP: 8, potionCount: 7, monsters: new Map(), groundItems: new Map() };
	const actors = spawnDemoActors(session);
	assert.equal(actors.length, 7);
	assert.deepEqual(actors.slice(0, 6).map(p => p[2]), [6, 6, 0, 0, 6, 6]);
	const guide = Buffer.alloc(7);
	guide.writeUInt32LE(5_000_001, 2);
	assert.equal(packetLength('map', 0x90, guide, 0), 7);
	handlePacket(socket, session, 0x90, guide);
	assert.equal(messages[0].readUInt16LE(0), 0xb4);
	assert.equal(messages[0].readUInt16LE(messages[0].readUInt16LE(2)), 0xb6);
	for (let i = 0; i < 4; i++) botTick(socket, session);
	assert.equal(messages[1].readUInt16LE(0), 0x86);
	assert.equal(messages[1].readUInt32LE(2), 5_000_003);
	const travel = Buffer.alloc(7);
	travel.writeUInt32LE(5_000_002, 2);
	handlePacket(socket, session, 0x90, travel);
	const map = messages.at(-1);
	assert.equal(map.readUInt16LE(0), 0x91);
	assert.equal(map.subarray(2, 18).toString('ascii').replace(/\0+$/, ''), 'payon.gat');
	assert.deepEqual(session.position, [156, 191]);
	assert.equal(session.playerHP, 45);
	assert.equal(session.playerSP, 8);
	assert.equal(session.potionCount, 7);
	spawnDemoActors(session);
	handlePacket(socket, session, 0x90, travel);
	assert.equal(session.mapName, 'prontera.gat');
	assert.deepEqual(session.position, [150, 150]);
	assert.equal(packetLength('map', 0x202, Buffer.alloc(5), 0), 5);
});

test('a pending monster death cannot drop loot on the next map', async () => {
	const { spawnDemoActors } = require('./server');
	const monster = { id: 3_000_123, hp: 20, maxHP: 60, position: [151, 150] };
	const session = { role: 'map', mapName: 'prontera.gat', mapGeneration: 0, position: [150, 150], playerHP: 100, monsters: new Map([[monster.id, monster]]), groundItems: new Map() };
	const messages = [];
	const socket = { readyState: 1, send: packet => messages.push(packet) };
	spawnDemoActors(session);
	attackMonster(socket, session, monster.id);
	const travel = Buffer.alloc(7);
	travel.writeUInt32LE(5_000_002, 2);
	handlePacket(socket, session, 0x90, travel);
	await new Promise(resolve => setTimeout(resolve, 650));
	assert.equal(session.groundItems.size, 0);
	assert.equal(messages.length, 2);
});

test('stat and skill points can be spent, affect combat, and reject invalid upgrades', () => {
	const { getProgress } = require('./server');
	const character = { stats: [1, 1, 1, 1, 1, 1] };
	const progress = getProgress(character);
	progress.statusPoints = 2;
	progress.skillPoints = 1;
	const messages = [];
	const socket = { readyState: 1, send: p => messages.push(p) };
	const monster = { id: 3000099, hp: 100, maxHP: 100, position: [151, 150] };
	const session = { role: 'map', progress, position: [150, 150], playerHP: 100, playerSP: 50, monsters: new Map([[monster.id, monster]]) };
	const stat = Buffer.from([0xbb, 0, 13, 0, 1]);
	handlePacket(socket, session, 0xbb, stat);
	assert.equal(progress.stats[0], 2);
	assert.equal(progress.statusPoints, 1);
	assert.equal(messages.at(-1)[4], 1);
	attackMonster(socket, session, monster.id);
	assert.equal(monster.hp, 79);
	stat[4] = 2;
	handlePacket(socket, session, 0xbb, stat);
	assert.equal(progress.statusPoints, 1);
	handlePacket(socket, session, 0x112, Buffer.from([0x12, 1, 5, 0]));
	assert.equal(progress.skillPoints, 0);
	assert.equal(progress.bashLevel, 2);
	assert.equal(messages.at(-1).readUInt16LE(8), 0x10e);
	const skill = Buffer.alloc(10);
	skill.writeInt16LE(2, 2);
	skill.writeUInt16LE(5, 4);
	skill.writeUInt32LE(monster.id, 6);
	handlePacket(socket, session, 0x83c, skill);
	assert.equal(monster.hp, 39);
	handlePacket(socket, session, 0x112, Buffer.from([0x12, 1, 5, 0]));
	assert.equal(progress.bashLevel, 2);
	assert.equal(messages.at(-1).readUInt16LE(0), 0x110);
	assert.equal(getProgress(character).stats[0], 2);
});

test('merchant buys and sells potions atomically and rejects invalid transactions', () => {
	const { spawnDemoActors, getProgress } = require('./server');
	const messages = [];
	const socket = { readyState: 1, send: p => messages.push(p) };
	const session = { role: 'map', position: [150, 150], playerHP: 100, potionCount: 10, monsters: new Map() };
	session.progress = getProgress(session);
	spawnDemoActors(session);
	const npc = Buffer.alloc(7); npc.writeUInt32LE(5000005, 2);
	const select = Buffer.from(npc);
	const open = type => { handlePacket(socket, session, 0x90, npc); select[6] = type; handlePacket(socket, session, 0xc5, select); };
	open(0);
	assert.equal(messages.at(-1).readUInt16LE(0), 0xc6);
	const buy = Buffer.alloc(8); buy.writeInt16LE(3, 4); buy.writeUInt16LE(501, 6);
	assert.equal(packetLength('map', 0xc8, Buffer.from([0xc8,0,8,0,3,0,0xf5,1]), 0), 8);
	handlePacket(socket, session, 0xc8, buy);
	assert.equal(session.potionCount, 13); assert.equal(session.progress.zeny, 350);
	assert.equal(messages.at(-1).readUInt16LE(0), 0xa0);
	handlePacket(socket, session, 0xc8, buy); // cannot replay without opening shop
	assert.equal(session.potionCount, 13); assert.equal(session.progress.zeny, 350);
	open(1);
	assert.equal(messages.at(-1).readUInt16LE(0), 0xc7);
	const sell = Buffer.alloc(8); sell.writeUInt16LE(2, 4); sell.writeInt16LE(4, 6);
	handlePacket(socket, session, 0xc9, sell);
	assert.equal(session.potionCount, 9); assert.equal(session.progress.zeny, 450);
	assert.equal(messages.at(-1).readUInt16LE(0), 0x7fa);
	open(0);
	buy.writeInt16LE(100, 4);
	handlePacket(socket, session, 0xc8, buy);
	assert.equal(session.potionCount, 9); assert.equal(session.progress.zeny, 450);
});

test('stepping onto the warp portal changes maps after movement', async () => {
	const { spawnDemoActors } = require('./server');
	const session = { role: 'map', mapName: 'prontera.gat', mapGeneration: 0, position: [150, 150], playerHP: 100, monsters: new Map(), groundItems: new Map() };
	const messages = [];
	const socket = { readyState: 1, send: p => messages.push(p) };
	const actors = spawnDemoActors(session);
	assert.equal(actors.at(-1).readUInt16LE(0), 0x11f);
	assert.equal(actors.at(-1)[14], 0x81);
	session.position = [150, 146];
	const move = Buffer.alloc(5); packMove(move, 2, 150, 145);
	handlePacket(socket, session, 0x437, move);
	await new Promise(resolve => setTimeout(resolve, 190));
	assert.equal(session.mapName, 'payon.gat');
	assert.equal(messages.at(-1).readUInt16LE(0), 0x91);
});

test('merchant balance, inventory, and upgrades persist with the selected character', () => {
	const { spawnDemoActors } = require('./server');
	const account = createMockAccount();
	const enter = Buffer.alloc(19); enter.writeUInt32LE(account.characters[0].id, 6);
	const socket = { readyState: 1, send() {} };
	const first = { role: 'map', account, position: [150,150], monsters: new Map(), potionCount: 10 };
	handlePacket(socket, first, 0x22d, enter);
	spawnDemoActors(first);
	const npc = Buffer.alloc(7); npc.writeUInt32LE(5000005, 2);
	handlePacket(socket, first, 0x90, npc);
	handlePacket(socket, first, 0xc5, npc);
	const buy = Buffer.alloc(8); buy.writeInt16LE(2, 4); buy.writeUInt16LE(501, 6);
	handlePacket(socket, first, 0xc8, buy);
	first.progress.statusPoints = 1;
	handlePacket(socket, first, 0xbb, Buffer.from([0xbb, 0, 15, 0, 1]));
	const next = { role: 'map', account, position: [150,150], monsters: new Map(), potionCount: 10 };
	handlePacket(socket, next, 0x22d, enter);
	assert.equal(next.potionCount, 12);
	assert.equal(next.progress.zeny, 400);
	assert.equal(next.progress.stats[2], 2);
	assert.equal(next.playerHP, 102);
});

test('one-shot STR waits for every layer, but eventually renders available textures if some fail', () => {
	const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
	let StrEffect;
	const animation = { frame: 0, type: 0, srcalpha: 1, destalpha: 1, angle: 0, aniframe: 0,
		color: [1, 1, 1, 1], pos: [0, 0], uv: Array(8).fill(0), xy: Array(8).fill(0) };
	const layers = [
		{ materials: ['first'], anikeynum: 1, animations: [animation] },
		{ materials: [undefined], anikeynum: 1, animations: [animation] }
	];
	const loaded = { fps: 10, maxKey: 5, layernum: 2, layers };
	const code = fs.readFileSync(path.join(__dirname, '../../src/Renderer/Effects/StrEffect.js'), 'utf8');
	vm.runInNewContext(code, { define: (deps, factory) => { StrEffect = factory({}, { mat4: { create: () => [] } }, { loadFile: () => loaded }); } });
	const effect = new StrEffect('angel.str', [0, 0, 0], 100), drawn = [];
	effect.renderAnimation = (gl, texture) => drawn.push(texture);
	effect.render({}, 200);
	effect.render({}, 1900);
	assert.equal(drawn.length, 0);
	layers[1].materials[0] = 'second';
	effect.render({}, 2000);
	assert.equal(effect.startTick, 2000);
	assert.deepEqual(drawn, ['first', 'second']);
	layers[1].materials[0] = undefined;
	const partial = new StrEffect('partial.str', [0, 0, 0], 0), partialDrawn = [];
	partial.renderAnimation = (gl, texture) => partialDrawn.push(texture);
	partial.render({}, 2001);
	assert.deepEqual(partialDrawn, ['first']);
	assert.equal(partial.startTick, 2001);
	assert.ok(!partial.needCleanUp);
});

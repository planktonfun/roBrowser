'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
	acceptCharacterList,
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
	assert.equal(messages.length, 0);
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
	assert.equal(messages[0].readUInt16LE(7), 0xb0);
	assert.equal(messages[0].readInt32LE(11), 100);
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

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
	acceptCharacterList,
	acceptLogin,
	acceptMapEntry,
	monsterEntry,
	monsterMove,
	packetLength,
	packMove,
	packPosition,
	playerMove,
	sendRawAndPacket,
	unpackMove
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

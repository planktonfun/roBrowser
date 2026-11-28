'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createHostLink, createClientGateway } = require('./peer-bridge');

function pair(world) {
	const toHost = [], toClient = [];
	const host = createHostLink(message => toClient.push(message), world);
	const gateway = createClientGateway(message => toHost.push(message));
	function flush() {
		while (toHost.length || toClient.length) {
			while (toHost.length) host.receive(toHost.shift());
			while (toClient.length) gateway.receive(toClient.shift());
		}
	}
	return { host, gateway, flush };
}
function connect(link, port) {
	const received = [];
	const state = { received, complete: null, closed: 0 };
	state.socket = link.gateway.open(port, {
		complete: success => { state.complete = success; },
		message: data => received.push(Buffer.from(data)),
		close: () => state.closed++
	});
	link.flush();
	return state;
}
test('PeerJS bridge multiplexes login, character and map binary protocol streams', () => {
	const link = pair();
	const login = connect(link, 6900);
	assert.equal(login.complete, true);
	// ArrayBuffers from the roBrowser iframe are from a different realm.
	const request = vm.runInNewContext('new ArrayBuffer(55)');
	new DataView(request).setUint16(0, 0x64, true);
	login.socket.send(request);
	link.flush();
	assert.equal(login.received[0].readUInt16LE(0), 0x69);
	const character = connect(link, 6121);
	const enter = Buffer.alloc(17); enter.writeUInt16LE(0x65);
	character.socket.send(enter); link.flush();
	assert.equal(character.received.length, 2); // raw AID and roster stay separate
	assert.equal(character.received[0].length, 4);
	assert.equal(character.received[1].readUInt16LE(0), 0x6b);
	const map = connect(link, 5121);
	const mapEnter = Buffer.alloc(19); mapEnter.writeUInt16LE(0x22d); mapEnter.writeUInt32LE(2000002, 6);
	map.socket.send(mapEnter); link.flush();
	assert.equal(map.received[0].readUInt32LE(0), 2000001);
	assert.equal(map.received[1].readUInt16LE(0), 0x73);
	map.socket.close(); character.socket.close(); login.socket.close(); link.flush();
	link.host.close(); link.gateway.close();
});

test('PeerJS links isolate accounts, reject bad roles and close invalid streams', () => {
	const first = pair(); const second = pair();
	const a = connect(first, 6121); const b = connect(second, 6121);
	const create = Buffer.alloc(31); create.writeUInt16LE(0x970); create.write('Alice', 2); create[26] = 1; create.writeInt16LE(2, 29);
	a.socket.send(create); first.flush();
	assert.equal(a.received[0].readUInt16LE(0), 0x6d);
	const enter = Buffer.alloc(17); enter.writeUInt16LE(0x65);
	b.socket.send(enter); second.flush();
	assert.equal(b.received[1].length, 27 + 144); // no Alice in other account
	const bad = connect(first, 1234);
	assert.equal(bad.complete, null); // invalid role completion is deferred
	a.socket.send(Buffer.from([0xff, 0xff])); first.flush();
	assert.equal(a.closed, 1);
	first.host.close(); first.gateway.close(); second.host.close(); second.gateway.close();
});

test('gateway shutdown fails pending connections and closes active streams once', () => {
	const link = pair();
	const active = connect(link, 6900);
	const pending = { result: null, closed: 0 };
	link.gateway.open(6121, { complete: x => pending.result = x, message() {}, close: () => pending.closed++ });
	link.gateway.close(); link.gateway.close();
	assert.equal(active.closed, 1);
	assert.equal(pending.result, false);
	link.host.close();
});

test('iframe PeerJS socket converts parent buffers to its own realm and handles closure', () => {
	const fs = require('node:fs');
	const source = fs.readFileSync(require('node:path').join(__dirname, '../../src/Network/SocketHelpers/PeerJS.js'), 'utf8');
	let Socket, callbacks, sent, didClose = false;
	const parentBuffer = new Uint8Array([1, 2, 3]).buffer;
	const parent = { RoPeerGateway: { open: (port, cb) => {
		assert.equal(port, 6900); callbacks = cb;
		return { send: bytes => { sent = bytes; }, close: () => { didClose = true; } };
	} } };
	const context = vm.createContext({ window: { parent }, setTimeout, console, define: factory => { Socket = factory(); } });
	vm.runInContext(source, context);
	const socket = new Socket('127.0.0.1', 6900);
	let completed = false, got, closed = false;
	socket.onComplete = ok => { completed = ok; };
	socket.onMessage = data => { got = data; };
	socket.onClose = () => { closed = true; };
	callbacks.complete(true);
	assert.equal(completed, true);
	callbacks.message(parentBuffer);
	context.received = got;
	assert.equal(vm.runInContext('received instanceof ArrayBuffer', context), true);
	assert.deepEqual([...new Uint8Array(got)], [1, 2, 3]);
	socket.send(parentBuffer); assert.equal(sent, parentBuffer);
	callbacks.close(); assert.equal(closed, true);
	socket.close(); assert.equal(didClose, true);
});

test('PeerJS binary serializer accepts packets originating in another iframe realm', () => {
	const { pack, unpack } = require('peerjs-js-binarypack');
	const outbound = [];
	const gateway = createClientGateway(message => outbound.push(message));
	const channel = gateway.open(6900, { complete() {}, message() {}, close() {} });
	gateway.receive({ type: 'open', id: 1 });
	const foreign = vm.runInNewContext('new Uint8Array([9, 1, 2, 3, 8]).subarray(1, 4)');
	channel.send(foreign);
	const envelope = outbound[1];
	assert.equal(envelope.data instanceof ArrayBuffer, true);
	foreign[0] = 7;
	const decoded = unpack(pack(envelope));
	assert.deepEqual([...new Uint8Array(decoded.data)], [1, 2, 3]);
	gateway.close();
});

test('shared host synchronizes player presence, movement, chat and map transitions', () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld();
	const one = pair(world), two = pair(world), three = pair(world);
	const a = connect(one, 5121), b = connect(two, 5121), c = connect(three, 5121);
	function enter(link, player) {
		const data = Buffer.alloc(19); data.writeUInt16LE(0x22d); data.writeUInt32LE(2000002, 6);
		player.socket.send(data); link.flush();
		player.socket.send(Buffer.from([0x7d, 0])); link.flush();
	}
	enter(one, a);
	enter(two, b); one.flush();
	const spawnB = a.received.at(-1), spawnA = b.received.at(-1);
	assert.equal(spawnB.readUInt16LE(0), 0x78);
	assert.equal(spawnA.readUInt16LE(0), 0x78);
	const bId = spawnB.readUInt32LE(3), aId = spawnA.readUInt32LE(3);
	assert.notEqual(aId, bId);
	assert.deepEqual([...spawnA.subarray(47, 50)], [...require('./core').acceptMapEntry([150, 150]).subarray(6, 9)]);
	assert.notDeepEqual([...spawnB.subarray(47, 50)], [...spawnA.subarray(47, 50)]);
	const name = Buffer.alloc(6); name.writeUInt16LE(0x96a); name.writeUInt32LE(bId, 2);
	a.socket.send(name); one.flush();
	assert.equal(a.received.at(-1).readUInt16LE(0), 0x95);
	assert.match(a.received.at(-1).subarray(6).toString('ascii'), /^Novice 2/);
	const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150);
	b.socket.send(move); two.flush(); one.flush();
	assert.equal(a.received.at(-1).readUInt16LE(0), 0x86);
	assert.equal(a.received.at(-1).readUInt32LE(2), bId);
	const text = Buffer.from('Novice 2 : Hello\0');
	const chat = Buffer.alloc(4 + text.length); chat.writeUInt16LE(0xf3); chat.writeUInt16LE(chat.length, 2); text.copy(chat, 4);
	b.socket.send(chat); two.flush(); one.flush();
	assert.equal(a.received.at(-1).readUInt16LE(0), 0x8d);
	assert.equal(a.received.at(-1).readUInt32LE(4), bId);
	assert.match(a.received.at(-1).subarray(8).toString('ascii'), /Hello/);
	const sit = Buffer.alloc(7); sit.writeUInt16LE(0x369); sit[6] = 2;
	b.socket.send(sit); two.flush(); one.flush();
	assert.equal(a.received.at(-1).readUInt16LE(0), 0x8a);
	assert.equal(a.received.at(-1)[26], 2);
	// Third peer joins after movement/sit and receives the current snapshot.
	enter(three, c); one.flush(); two.flush();
	const lastSpawns = c.received.slice(-2);
	assert.deepEqual(lastSpawns.map(p => p.readUInt32LE(3)), [aId, bId]);
	assert.equal(lastSpawns[1][52], 2);
	const travel = Buffer.alloc(7); travel.writeUInt16LE(0x90); travel.writeUInt32LE(5000002, 2);
	b.socket.send(travel); two.flush(); one.flush(); three.flush();
	assert.equal(a.received.at(-1).readUInt16LE(0), 0x80);
	assert.equal(a.received.at(-1).readUInt32LE(2), bId);
	assert.equal(a.received.at(-1)[6], 2);
	b.socket.send(Buffer.from([0x7d,0])); two.flush(); one.flush();
	const before = a.received.length;
	b.socket.send(chat); two.flush(); one.flush();
	assert.equal(a.received.length, before); // other map receives no chat
	b.socket.send(travel); two.flush();
	b.socket.send(Buffer.from([0x7d,0])); two.flush(); one.flush(); three.flush();
	assert.equal(a.received.at(-1).readUInt16LE(0), 0x78);
	assert.equal(a.received.at(-1).readUInt32LE(3), bId);
	b.socket.close(); two.flush(); one.flush();
	assert.equal(a.received.at(-1).readUInt16LE(0), 0x80);
	one.host.close(); two.host.close(); three.host.close();
	one.gateway.close(); two.gateway.close(); three.gateway.close();
});

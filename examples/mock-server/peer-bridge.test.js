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

test('same-map players share monster damage, kills and loot, even if the killer leaves', async () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld();
	const one = pair(world), two = pair(world), three = pair(world);
	const a = connect(one, 5121), b = connect(two, 5121), c = connect(three, 5121);
	function enter(link, player) {
		const req = Buffer.alloc(19); req.writeUInt16LE(0x22d); req.writeUInt32LE(2000002, 6);
		player.socket.send(req); link.flush();
		player.socket.send(Buffer.from([0x7d, 0])); link.flush();
	}
	function move(link, player, x, y) {
		const req = Buffer.alloc(5); req.writeUInt16LE(0x437); packMove(req, 2, x, y);
		player.socket.send(req); link.flush();
	}
	function attack(link, player, id) {
		const req = Buffer.alloc(7); req.writeUInt16LE(0x369); req.writeUInt32LE(id, 2);
		player.socket.send(req); link.flush();
	}
	enter(one, a); enter(two, b); one.flush();
	const bufferA = a.received[2], bufferB = b.received[2];
	const marker = Buffer.from([0x78, 0, 5]);
	const offsetA = bufferA.indexOf(marker), offsetB = bufferB.indexOf(marker);
	assert.ok(offsetA >= 0 && offsetB >= 0);
	const monsterId = bufferA.readUInt32LE(offsetA + 3);
	assert.equal(bufferB.readUInt32LE(offsetB + 3), monsterId);
	move(one, a, 152, 150); move(two, b, 152, 150); one.flush(); two.flush();
	attack(one, a, monsterId); two.flush();
	let hit = b.received.at(-1);
	assert.equal(hit.readUInt16LE(0), 0x8a);
	assert.equal(hit.readUInt32LE(6), monsterId);
	assert.equal(hit.readUInt16LE(29), 0x977);
	assert.equal(hit.readUInt32LE(35), 40);
	attack(one, a, monsterId); two.flush();
	assert.equal(b.received.at(-1).readUInt32LE(35), 20);
	attack(two, b, monsterId); one.flush();
	assert.equal(a.received.at(-1).readUInt32LE(35), 0);
	const extra = a.received.length;
	attack(one, a, monsterId); two.flush();
	assert.equal(a.received.length, extra); // already dead; no second reward/drop
	// Killer travels away before death animation ends. The drop belongs to the map.
	const travel = Buffer.alloc(7); travel.writeUInt16LE(0x90); travel.writeUInt32LE(5000002, 2);
	b.socket.send(travel); two.flush(); one.flush();
	b.socket.send(Buffer.from([0x7d, 0])); two.flush();
	await new Promise(resolve => setTimeout(resolve, 650));
	one.flush(); two.flush();
	const dropPacket = a.received.find(p => p.length === 24 && p.readUInt16LE(0) === 0x80 && p.readUInt16LE(7) === 0x9e);
	assert.ok(dropPacket);
	const dropId = dropPacket.readUInt32LE(9);
	assert.equal(b.received.some(p => p.length === 24 && p.readUInt16LE(0) === 0x80 && p.readUInt16LE(7) === 0x9e && p.readUInt32LE(9) === dropId), false);
	enter(three, c); one.flush();
	const lateSnapshot = c.received[2];
	const dropMarker = Buffer.alloc(6); dropMarker.writeUInt16LE(0x9e); dropMarker.writeUInt32LE(dropId, 2);
	assert.notEqual(lateSnapshot.indexOf(dropMarker), -1);
	const pickup = Buffer.alloc(6); pickup.writeUInt16LE(0x7e4); pickup.writeUInt32LE(dropId, 2);
	a.socket.send(pickup); one.flush(); three.flush();
	const aResult = a.received.at(-1);
	assert.equal(aResult.readUInt16LE(0), 0xa0);
	assert.equal(aResult[22], 0);
	const other = c.received.at(-1);
	assert.equal(other.readUInt16LE(0), 0x8a);
	assert.equal(other.readUInt16LE(29), 0xa1);
	c.socket.send(pickup); three.flush();
	assert.equal(c.received.at(-1)[22], 1); // no duplicate inventory grant
	one.host.close(); two.host.close(); three.host.close();
	one.gateway.close(); two.gateway.close(); three.gateway.close();
});

test('shared AI chooses one nearby player and broadcasts its movement and attack', () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld(), one = pair(world), two = pair(world);
	const a = connect(one, 5121), b = connect(two, 5121);
	function enter(link, player) {
		const req = Buffer.alloc(19); req.writeUInt16LE(0x22d); req.writeUInt32LE(2000002, 6);
		player.socket.send(req); link.flush(); player.socket.send(Buffer.from([0x7d,0])); link.flush();
	}
	enter(one, a); enter(two, b); one.flush();
	const snapshot = a.received[2];
	const offset = snapshot.indexOf(Buffer.from([0x78, 0, 5]));
	const monsterId = snapshot.readUInt32LE(offset + 3);
	const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150);
	a.socket.send(move); one.flush(); two.flush();
	const countA = a.received.length, countB = b.received.length;
	world.tick('prontera.gat'); one.flush(); two.flush();
	const damageA = a.received.slice(countA).find(p => p.readUInt16LE(0) === 0x8a && p.readUInt32LE(2) === monsterId);
	const damageB = b.received.slice(countB).find(p => p.readUInt16LE(0) === 0x8a && p.readUInt32LE(2) === monsterId);
	assert.ok(damageA && damageB);
	assert.equal(damageA.readUInt32LE(6), 2000001); // target sees own account ID
	assert.equal(damageB.readUInt32LE(6), 6000000); // observer sees peer entity ID
	assert.equal(damageA.readUInt16LE(29), 0xb0);
	one.host.close(); two.host.close(); one.gateway.close(); two.gateway.close();
});

test('Bash damage and monster health are shared and included in late-join snapshots', () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld(), one = pair(world), two = pair(world), late = pair(world);
	const a = connect(one, 5121), b = connect(two, 5121), c = connect(late, 5121);
	function enter(link, player) {
		const req = Buffer.alloc(19); req.writeUInt16LE(0x22d); req.writeUInt32LE(2000002, 6);
		player.socket.send(req); link.flush(); player.socket.send(Buffer.from([0x7d,0])); link.flush();
	}
	enter(one, a); enter(two, b); one.flush();
	const snapshot = a.received[2];
	const monsterId = snapshot.readUInt32LE(snapshot.indexOf(Buffer.from([0x78, 0, 5])) + 3);
	const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150);
	a.socket.send(move); one.flush(); two.flush();
	const skill = Buffer.alloc(10); skill.writeUInt16LE(0x83c); skill.writeInt16LE(1, 2); skill.writeUInt16LE(5, 4); skill.writeUInt32LE(monsterId, 6);
	a.socket.send(skill); one.flush(); two.flush();
	const hit = b.received.at(-1);
	assert.equal(hit.readUInt16LE(0), 0x114);
	assert.equal(hit.readUInt32LE(4), 6000000);
	assert.equal(hit.readUInt32LE(8), monsterId);
	assert.equal(hit.readInt16LE(24), 30);
	assert.equal(hit.readUInt16LE(31), 0x977);
	assert.equal(hit.readUInt32LE(37), 30);
	enter(late, c);
	const lateSnapshot = c.received[2];
	const monsterMarker = Buffer.alloc(7); monsterMarker.writeUInt16LE(0x78); monsterMarker[2] = 5; monsterMarker.writeUInt32LE(monsterId, 3);
	const index = lateSnapshot.indexOf(monsterMarker);
	assert.ok(index >= 0);
	assert.equal(lateSnapshot.readUInt16LE(index + 55), 0x977);
	assert.equal(lateSnapshot.readUInt32LE(index + 61), 30);
	one.host.close(); two.host.close(); late.host.close();
	one.gateway.close(); two.gateway.close(); late.gateway.close();
});

test('shared monster respawns once for all players after the killer disconnects', async () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld(), one = pair(world), two = pair(world);
	const a = connect(one, 5121), b = connect(two, 5121);
	function enter(link, player) {
		const req = Buffer.alloc(19); req.writeUInt16LE(0x22d); req.writeUInt32LE(2000002, 6);
		player.socket.send(req); link.flush(); player.socket.send(Buffer.from([0x7d,0])); link.flush();
	}
	enter(one, a); enter(two, b); one.flush();
	const snapshot = a.received[2];
	const id = snapshot.readUInt32LE(snapshot.indexOf(Buffer.from([0x78,0,5])) + 3);
	const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150);
	a.socket.send(move); one.flush();
	const attack = Buffer.alloc(7); attack.writeUInt16LE(0x369); attack.writeUInt32LE(id, 2);
	for (let i = 0; i < 3; i++) { a.socket.send(attack); one.flush(); }
	a.socket.close(); one.flush(); two.flush();
	await new Promise(resolve => setTimeout(resolve, 5750));
	two.flush();
	const respawns = b.received.filter(p => p.length === 69 && p.readUInt16LE(0) === 0x78 && p[2] === 5 && p.readUInt32LE(3) >= 7000000);
	assert.equal(respawns.length, 1);
	assert.equal(respawns[0].readUInt16LE(55), 0x977);
	assert.equal(respawns[0].readUInt32LE(61), 60);
	one.host.close(); two.host.close(); one.gateway.close(); two.gateway.close();
});

test('gateway can pause, describe its streams, and resume on a replacement transport', () => {
	const before = [], after = [];
	const gateway = createClientGateway(message => before.push(message));
	let opens = 0, closes = 0;
	const socket = gateway.open(5121, { complete: success => { if (success) opens++; }, message() {}, close: () => closes++ });
	gateway.receive({ type: 'open', id: 1 });
	gateway.pause();
	socket.send(new Uint8Array([1, 2]));
	socket.send(new Uint8Array([3]));
	assert.deepEqual(gateway.streams(), [{ id: 1, port: 5121, connected: true }]);
	assert.equal(before.length, 1);
	gateway.resume(message => after.push(message));
	assert.deepEqual(after.map(message => [...new Uint8Array(message.data)]), [[1, 2], [3]]);
	assert.equal(opens, 1);
	assert.equal(closes, 0);
	socket.close();
	assert.equal(after.at(-1).type, 'close');
	gateway.close();
});

test('closing a paused gateway discards pending traffic and reports socket closure once', () => {
	const sent = [];
	const gateway = createClientGateway(message => sent.push(message));
	let closes = 0;
	const socket = gateway.open(5121, { complete() {}, message() {}, close: () => closes++ });
	gateway.receive({ type: 'open', id: 1 });
	gateway.pause(); socket.send(new Uint8Array([9])); gateway.close(); gateway.close();
	assert.equal(closes, 1);
	assert.equal(sent.length, 1);
	assert.throws(() => gateway.resume(() => {}), /closed/);
});

test('quiescent world and sessions can be restored behind an existing gateway', async () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld();
	const original = pair(world);
	const player = connect(original, 5121);
	const enter = Buffer.alloc(19); enter.writeUInt16LE(0x22d); enter.writeUInt32LE(2000002, 6);
	player.socket.send(enter); original.flush();
	player.socket.send(Buffer.from([0x7d, 0])); original.flush();
	const snapshot = player.received[2];
	const id = snapshot.readUInt32LE(snapshot.indexOf(Buffer.from([0x78, 0, 5])) + 3);
	const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150);
	player.socket.send(move); original.flush();
	assert.ok(original.host.checkpoint().streams[0].session.moveDue);
	await new Promise(resolve => setTimeout(resolve, 350));
	original.flush();
	const attack = Buffer.alloc(7); attack.writeUInt16LE(0x369); attack.writeUInt32LE(id, 2);
	player.socket.send(attack); original.flush();
	const worldState = world.checkpoint();
	const playerState = original.host.checkpoint();
	assert.equal(worldState.maps[0].monsters.find(monster => monster.id === id).hp, 40);
	original.gateway.pause();
	player.socket.send(attack); // buffered until the new host is attached
	original.host.close();
	const restoredWorld = createWorld(worldState);
	const host = createHostLink(message => original.gateway.receive(message), restoredWorld, playerState);
	const before = player.received.length;
	original.gateway.resume(message => host.receive(message));
	assert.equal(player.received.length, before + 1);
	const hit = player.received.at(-1);
	assert.equal(hit.readUInt16LE(0), 0x8a);
	assert.equal(hit.readUInt32LE(35), 20); // continued from prior monster HP
	assert.equal(player.closed, 0);
	assert.equal(host.checkpoint().worldId, playerState.worldId);
	host.close(); original.gateway.close();
});

test('world checkpoints restore pending deaths, drops and respawns without duplicates', async () => {
	const { createWorld } = require('./peer-world');
	const world = createWorld();
	const session = { mapName: 'prontera.gat', position: [150,150], worldId: world.allocate() };
	world.prepare(session, [150,150]);
	const monster = [...session.monsters.values()][0];
	world.monsterKilled(session, monster);
	const deathState = world.checkpoint();
	assert.equal(deathState.maps[0].tasks[0].type, 'death');
	world.dispose();
	deathState.maps[0].tasks[0].at = Date.now();
	const restored = createWorld(deathState);
	await new Promise(resolve => setTimeout(resolve, 30));
	const dropped = restored.checkpoint();
	assert.equal(dropped.maps[0].dying.length, 0);
	assert.equal(dropped.maps[0].items.length, 1);
	assert.deepEqual(dropped.maps[0].tasks.map(t => t.type).sort(), ['expiry', 'respawn']);
	restored.dispose();
	for (const task of dropped.maps[0].tasks) task.at = Date.now();
	const final = createWorld(dropped);
	await new Promise(resolve => setTimeout(resolve, 30));
	const state = final.checkpoint();
	assert.equal(state.maps[0].items.length, 0);
	assert.equal(state.maps[0].tasks.length, 0);
	assert.equal(state.maps[0].monsters.filter(m => m.id >= 7000000).length, 1);
	final.dispose();
});

test('player movement and continuous attack timers resume after a checkpoint', async () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld(), original = pair(world), player = connect(original, 5121);
	const enter = Buffer.alloc(19); enter.writeUInt16LE(0x22d); enter.writeUInt32LE(2000002, 6);
	player.socket.send(enter); original.flush(); player.socket.send(Buffer.from([0x7d, 0])); original.flush();
	const snapshot = player.received[2];
	const id = snapshot.readUInt32LE(snapshot.indexOf(Buffer.from([0x78, 0, 5])) + 3);
	const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150);
	player.socket.send(move); original.flush();
	const attack = Buffer.alloc(7); attack.writeUInt16LE(0x369); attack.writeUInt32LE(id, 2); attack[6] = 7;
	player.socket.send(attack); original.flush();
	const state = original.host.checkpoint();
	assert.ok(state.streams[0].session.moveDue);
	assert.ok(state.streams[0].session.attackDue);
	assert.equal(state.streams[0].session.attackTarget, id);
	const worldState = world.checkpoint();
	original.gateway.pause(); original.host.close(); world.dispose();
	// Resume both outstanding operations promptly in the replacement host.
	state.streams[0].session.moveDue = Date.now();
	state.streams[0].session.attackDue = Date.now();
	const replacement = createWorld(worldState);
	const host = createHostLink(msg => original.gateway.receive(msg), replacement, state);
	const count = player.received.length;
	original.gateway.resume(msg => host.receive(msg));
	await new Promise(resolve => setTimeout(resolve, 30));
	const packets = player.received.slice(count);
	assert.ok(packets.some(packet => packet.readUInt16LE(0) === 0x88));
	const hit = packets.find(packet => packet.readUInt16LE(0) === 0x8a);
	assert.ok(hit); assert.equal(hit.readUInt32LE(35), 20);
	host.close(); replacement.dispose(); original.gateway.close();
});

test('pending player death notification survives session restoration', async () => {
	const { createWorld } = require('./peer-world');
	const { packMove } = require('./core');
	const world = createWorld(), original = pair(world), player = connect(original, 5121);
	const enter = Buffer.alloc(19); enter.writeUInt16LE(0x22d); enter.writeUInt32LE(2000002, 6);
	player.socket.send(enter); original.flush(); player.socket.send(Buffer.from([0x7d, 0])); original.flush();
	const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150);
	player.socket.send(move); original.flush();
	// Tick until the first player's HP reaches zero.
	for (let i = 0; i < 30; i++) { world.tick('prontera.gat'); original.flush(); }
	const state = original.host.checkpoint();
	assert.equal(state.streams[0].session.playerHP, 0);
	assert.ok(state.streams[0].session.deathDue);
	const worldState = world.checkpoint();
	original.gateway.pause(); original.host.close(); world.dispose();
	state.streams[0].session.deathDue = Date.now();
	const replacement = createWorld(worldState);
	const host = createHostLink(msg => original.gateway.receive(msg), replacement, state);
	const count = player.received.length;
	original.gateway.resume(msg => host.receive(msg));
	await new Promise(resolve => setTimeout(resolve, 30));
	assert.ok(player.received.slice(count).some(packet => packet.readUInt16LE(0) === 0x80 && packet.readUInt32LE(2) === 2000001));
	host.close(); replacement.dispose(); original.gateway.close();
});

test('potion, resurrection and level-up effects are broadcast with the visible player ID', () => {
	const core = require('./core');
	const { createWorld } = require('./peer-world');
	const world = createWorld(), receivedA = [], receivedB = [];
	const aSocket = { readyState: 1, send: p => receivedA.push(p) };
	const bSocket = { readyState: 1, send: p => receivedB.push(p) };
	const a = { role: 'map', world, worldId: world.allocate(), mapName: 'prontera.gat',
		position: [150,150], playerHP: 50, playerSP: 20, potionCount: 2, monsters: new Map(), character: { name: 'Alice' } };
	const b = { role: 'map', world, worldId: world.allocate(), mapName: 'prontera.gat',
		position: [150,150], playerHP: 100, monsters: new Map(), character: { name: 'Bob' } };
	world.prepare(a, [150,150]); world.join(a, aSocket);
	world.prepare(b, [150,150]); world.join(b, bSocket);
	receivedA.length = 0; receivedB.length = 0;
	const potion = Buffer.alloc(8); potion.writeUInt16LE(2, 2); potion.writeUInt32LE(2000001, 4);
	core.handlePacket(aSocket, a, 0x439, potion);
	assert.equal(receivedB.at(-1).readUInt16LE(0), 0x1f3);
	assert.equal(receivedB.at(-1).readUInt32LE(2), a.worldId);
	assert.equal(receivedB.at(-1).readInt32LE(6), 78);
	a.playerHP = 0;
	core.handlePacket(aSocket, a, 0xb2, Buffer.from([0xb2,0,0]));
	assert.equal(receivedB.at(-2).readUInt16LE(0), 0x148);
	assert.equal(receivedB.at(-1).readInt32LE(6), 77);
	core.awardExperience(a); core.awardExperience(a);
	assert.equal(receivedB.at(-2).readInt32LE(6), 371);
	assert.equal(receivedB.at(-1).readInt32LE(6), 158);
	assert.equal(receivedA.some(packet => packet.readUInt16LE(0) === 0x1f3), false); // no duplicate self-broadcast
	world.leave(a); world.leave(b); world.dispose();
});

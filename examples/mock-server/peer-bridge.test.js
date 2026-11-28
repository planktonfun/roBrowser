'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createHostLink, createClientGateway } = require('./peer-bridge');

function pair() {
	const toHost = [], toClient = [];
	const host = createHostLink(message => toClient.push(message));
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

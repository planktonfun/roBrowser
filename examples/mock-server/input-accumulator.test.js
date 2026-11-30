'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClientGateway } = require('./peer-bridge');

function harness() {
	let clock = 0, update, stopped = 0;
	const sent = [];
	const gateway = createClientGateway(message => sent.push(message), { inputSampling: {
		now: () => clock,
		setInterval: (fn, interval) => { assert.equal(interval, 1000 / 60); update = fn; return 1; },
		clearInterval: () => { stopped++; }
	} });
	const socket = gateway.open(5121, { complete() {}, message() {}, close() {} });
	gateway.receive({ type: 'open', id: 1 });
	sent.length = 0;
	return { gateway, socket, sent, tick(ms) { clock += ms; update(); }, get stopped() { return stopped; } };
}
const move = n => new Uint8Array([0x37, 0x04, n, 0, 0]);
const direction = n => new Uint8Array([0x02, 0x02, n, 0, 0]);
const attack = () => new Uint8Array([0x69, 0x03, 1, 0, 0, 0, 0]);
const data = message => [...new Uint8Array(message.data)];

test('accumulates movement and direction until the 100ms tick without losing order', () => {
	const h = harness();
	h.socket.send(move(1)); h.tick(40); h.socket.send(direction(2)); h.tick(59);
	assert.equal(h.sent.length, 0);
	h.tick(1);
	assert.equal(h.sent.length, 1);
	assert.deepEqual(data(h.sent[0]), [...move(1), ...direction(2)]);
	assert.equal(h.stopped, 1);
	h.gateway.close();
});
test('flushes queued movement before an immediate attack and before socket close', () => {
	const h = harness();
	h.socket.send(move(1)); h.socket.send(attack());
	assert.equal(h.sent.length, 2);
	assert.deepEqual(data(h.sent[0]), [...move(1)]);
	assert.deepEqual(data(h.sent[1]), [...attack()]);
	h.socket.send(move(3)); h.socket.close();
	assert.deepEqual(data(h.sent[2]), [...move(3)]);
	assert.equal(h.sent[3].type, 'close');
	h.gateway.close();
});
test('queued movement survives a paused gateway and remains ordered across handoff', () => {
	const h = harness(), replacement = [];
	h.socket.send(move(1)); h.gateway.pause();
	assert.equal(h.sent.length, 0);
	h.socket.send(direction(2));
	h.gateway.resume(message => replacement.push(message));
	assert.equal(replacement.length, 2);
	assert.deepEqual(data(replacement[0]), [...move(1)]);
	assert.deepEqual(data(replacement[1]), [...direction(2)]);
	h.gateway.close();
});
test('remote closure drops queued input and gateway shutdown stops the sampler', () => {
	const h = harness();
	h.socket.send(move(1)); h.gateway.receive({ type: 'close', id: 1 });
	assert.equal(h.sent.length, 0); assert.equal(h.stopped, 1);
	h.gateway.close();
});
test('large input bursts do not exceed the host packet limit', () => {
	const h = harness();
	for (let i = 0; i < 13108; i++) h.socket.send(move(i & 255));
	h.tick(100);
	assert.ok(h.sent.length >= 2);
	assert.equal(h.sent.reduce((n, message) => n + message.data.byteLength, 0), 13108 * 5);
	assert.ok(h.sent.every(message => message.data.byteLength <= 65536));
	h.gateway.close();
});

test('batches preserve global ordering across streams and flush overdue input after a long delay', () => {
	const h = harness();
	const second = h.gateway.open(5121, { complete() {}, message() {}, close() {} });
	h.gateway.receive({ type: 'open', id: 2 }); h.sent.length = 0;
	h.socket.send(move(1)); second.send(move(2)); h.socket.send(move(3));
	h.tick(30000);
	assert.deepEqual(h.sent.map(message => message.id), [1, 2, 1]);
	assert.deepEqual(h.sent.map(data), [[...move(1)], [...move(2)], [...move(3)]]);
	h.gateway.close();
});

test('non-map packets bypass the movement accumulator even with a matching opcode', () => {
	const sent = [];
	const gateway = createClientGateway(message => sent.push(message), { inputSampling: {} });
	const socket = gateway.open(6900, { complete() {}, message() {}, close() {} });
	gateway.receive({ type: 'open', id: 1 }); sent.length = 0;
	socket.send(move(1));
	assert.equal(sent.length, 1);
	assert.deepEqual(data(sent[0]), [...move(1)]);
	gateway.close();
});

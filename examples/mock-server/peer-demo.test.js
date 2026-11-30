'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');

function demo() {
	const peers = [], timers = [], status = {}, window = {
		location: { search: '?room=test', reload() { window.reloads++; } },
		reloads: 0, addEventListener() {}
	};
	class FakePeer extends EventEmitter {
		constructor(id) { super(); this.id = id || 'client'; peers.push(this); }
		connect() { this.conn = new EventEmitter(); this.conn.open = false; return this.conn; }
		destroy() { this.destroyed = true; }
	}
	const gateway = { closeCount: 0, close() { this.closeCount++; }, receive() {} };
	const context = {
		require(name) {
			if (name === 'peerjs') return { Peer: FakePeer };
			if (name === './peer-world') return { createWorld: () => ({}) };
			if (name === './peer-bridge') return { createClientGateway: () => gateway, createHostLink: () => ({ close() {}, receive() {} }) };
			throw new Error(name);
		},
		window, document: { getElementById: () => status }, URLSearchParams,
		setTimeout(fn, delay) { const timer = { fn, delay, cancelled: false }; timers.push(timer); return timer; },
		clearTimeout(timer) { timer.cancelled = true; }, console,
		ROBrowser: class { static TYPE = {}; static APP = {}; start() {} }, Math
	};
	vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, 'peer-demo.js'), 'utf8'), context);
	return { peers, timers, status, window, gateway };
}
function joining(d) {
	d.peers[0].emit('error', { type: 'unavailable-id' });
	const client = d.peers[1]; client.emit('open');
	return client;
}
function runRecovery(d) {
	const retries = d.timers.filter(t => !t.cancelled && t.delay >= 500 && t.delay < 2000);
	assert.equal(retries.length, 1);
	retries[0].fn();
	assert.equal(d.window.reloads, 1);
}
test('host loss closes gateway and automatically reloads once for a new election', () => {
	const d = demo(), client = joining(d);
	client.conn.open = true; client.conn.emit('open');
	client.conn.emit('close'); client.conn.emit('close');
	assert.equal(d.gateway.closeCount, 1);
	assert.match(d.status.textContent, /electing a new host/);
	assert.equal(client.destroyed, true);
	runRecovery(d);
});
test('unavailable host during election retries rather than staying disconnected', () => {
	const d = demo(), client = joining(d);
	client.emit('error', { type: 'peer-unavailable' });
	client.conn.emit('close');
	runRecovery(d);
});
test('host connection timeout retries election', () => {
	const d = demo(); joining(d);
	const timeout = d.timers.find(t => t.delay === 20000);
	timeout.fn();
	runRecovery(d);
});

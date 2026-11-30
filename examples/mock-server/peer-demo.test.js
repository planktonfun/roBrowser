'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');

function demo() {
	const peers = [], timers = [], status = {}, window = {
		location: { search: '?room=test', reload() { window.reloads++; } },
		crypto: { randomUUID: () => 'my-client' }, reloads: 0, addEventListener() {}
	};
	class FakePeer extends EventEmitter {
		constructor(id) { super(); this.id = id || 'client'; peers.push(this); }
		connect() { this.conn = new EventEmitter(); this.conn.open = false; this.conn.sent = []; this.conn.send = message => this.conn.sent.push(message); this.conn.close = () => this.conn.emit('close'); return this.conn; }
		destroy() { this.destroyed = true; }
		reconnect() {}
	}
	const gateway = { closeCount: 0, pauses: 0, resumes: 0, close() { this.closeCount++; }, receive() {}, pause() { this.pauses++; }, resume() { this.resumes++; } };
	let starts = 0;
	const context = {
		require(name) {
			if (name === 'peerjs') return { Peer: FakePeer };
			if (name === './peer-voice') return { createVoice: () => ({ close() {}, update() {}, enable() {}, disable() {} }) };
			if (name === './peer-world') return { createWorld: () => ({ dispose() {}, checkpoint() { return { version: 1, maps: [] }; } }) };
			if (name === './core') return { staticPacket: () => Buffer.alloc(7) };
			if (name === './peer-bridge') return { createClientGateway: () => gateway, createHostLink: (send, world, state) => ({ close() {}, receive() {}, checkpoint() { return state || { worldId: 6, streams: [] }; } }) };
			throw new Error(name);
		}, Buffer,
		window, navigator: { mediaDevices: {} }, document: { getElementById: () => status }, URLSearchParams,
		setTimeout(fn, delay) { const timer = { fn, delay, cancelled: false }; timers.push(timer); return timer; },
		clearTimeout(timer) { if (timer) timer.cancelled = true; },
		setInterval(fn, delay) { return { fn, delay }; }, clearInterval() {}, console,
		ROBrowser: class { static TYPE = {}; static APP = {}; start() { starts++; } }, Math
	};
	vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, 'peer-demo.js'), 'utf8'), context);
	return { peers, timers, status, window, gateway, starts: () => starts };
}
function joining(d) {
	d.peers[0].emit('error', { type: 'unavailable-id' });
	const client = d.peers[1]; client.emit('open');
	return client;
}
function electAgain(d) {
	const retries = d.timers.filter(t => !t.cancelled && t.delay >= 500 && t.delay < 2000);
	assert.equal(retries.length, 1);
	retries[0].fn();
	assert.equal(d.window.reloads, 0);
}
test('host loss pauses the existing gateway and elects a host without reloading', () => {
	const d = demo(), client = joining(d);
	client.conn.open = true; client.conn.emit('open');
	assert.equal(client.conn.sent[0].type, 'attach');
	client.conn.emit('data', { type: 'attached' });
	client.conn.emit('data', { type: 'world-checkpoint', state: { version: 1, hostClientId: 'old-host', world: { version: 1, maps: [] }, links: [
		{ id: 'my-client', link: { version: 1, worldId: 6000001, streams: [] } },
		{ id: 'old-host', link: { version: 1, worldId: 6000000, streams: [] } }
	] } });
	client.conn.emit('close'); client.conn.emit('close');
	assert.equal(d.gateway.pauses, 1); assert.equal(d.gateway.closeCount, 0);
	assert.match(d.status.textContent, /electing a replacement/);
	electAgain(d);
	const replacement = d.peers[2]; replacement.emit('open');
	assert.equal(d.gateway.resumes, 1);
	assert.equal(d.starts(), 1);
	assert.equal(d.window.reloads, 0);
});
test('unavailable host during election retries without a page reload', () => {
	const d = demo(), client = joining(d);
	client.emit('error', { type: 'peer-unavailable' });
	client.conn.emit('close');
	electAgain(d);
});
test('host connection timeout retries election', () => {
	const d = demo(); joining(d);
	const timeout = d.timers.find(t => t.delay === 20000);
	timeout.fn();
	electAgain(d);
});

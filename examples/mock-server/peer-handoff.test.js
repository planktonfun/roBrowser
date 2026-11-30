'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { packMove } = require('./core');
const source = fs.readFileSync(require('node:path').join(__dirname, 'peer-demo.js'), 'utf8');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a client keeps its live map stream and monster state when the host leaves', async () => {
	const registry = new Map(); let next = 1;
	class Connection extends EventEmitter {
		constructor(peer) { super(); this.peer = peer; this.open = false; }
		send(message) { if (this.open) setTimeout(() => { if (this.other.open) this.other.emit('data', message); }, 0); }
		close() { if (!this.open) return; this.open = false; this.emit('close'); if (this.other.open) { this.other.open = false; this.other.emit('close'); } }
	}
	class Peer extends EventEmitter {
		constructor(name) {
			super(); this.id = name || 'peer-' + next++; this.conns = []; this.destroyed = false;
			setTimeout(() => {
				if (this.destroyed) return;
				if (registry.has(this.id)) this.emit('error', { type: 'unavailable-id' });
				else { registry.set(this.id, this); this.open = true; this.emit('open', this.id); }
			}, 0);
		}
		connect(id) {
			const server = registry.get(id), client = new Connection(id);
			if (!server) { setTimeout(() => this.emit('error', { type: 'peer-unavailable' }), 0); return client; }
			const remote = new Connection(this.id); client.other = remote; remote.other = client;
			this.conns.push(client); server.conns.push(remote);
			setTimeout(() => { if (this.destroyed || server.destroyed) return; server.emit('connection', remote); remote.open = client.open = true; remote.emit('open'); client.emit('open'); }, 0);
			return client;
		}
		destroy() { if (this.destroyed) return; this.destroyed = true; if (registry.get(this.id) === this) registry.delete(this.id); for (const conn of this.conns) conn.close(); }
		reconnect() {}
	}
	function browser(id) {
		const elements = new Map(), listeners = {}, window = { crypto: { randomUUID: () => id }, location: { search: '?room=handoff', reload() { throw new Error('unexpected reload'); } }, addEventListener(type, cb) { listeners[type] = cb; } };
		const context = { window, navigator: { mediaDevices: {} }, URLSearchParams, Buffer, setTimeout, clearTimeout, setInterval, clearInterval, console, Math,
			document: { getElementById(id) { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); } },
			require(name) { if (name === 'peerjs') return { Peer }; return require(name); },
			ROBrowser: class { static TYPE = {}; static APP = {}; start() {} }
		};
		vm.runInNewContext(source, context);
		return { window, listeners, elements };
	}
	async function waitFor(predicate, timeout = 5000) {
		const end = Date.now() + timeout;
		while (Date.now() < end) { if (predicate()) return; await sleep(20); }
		throw new Error('condition timed out');
	}
	const host = browser('host-client');
	await waitFor(() => host.window.RoPeerGateway);
	const client = browser('second-client');
	const observer = browser('third-client');
	try {
		await waitFor(() => client.window.RoPeerGateway && observer.window.RoPeerGateway);
		const packets = []; let opened = false, closed = 0;
		const socket = client.window.RoPeerGateway.open(5121, { complete(ok) { opened = ok; }, message(data) { packets.push(Buffer.from(data)); }, close() { closed++; } });
		await waitFor(() => opened);
		const enter = Buffer.alloc(19); enter.writeUInt16LE(0x22d); enter.writeUInt32LE(2000002, 6);
		socket.send(enter); await waitFor(() => packets.length >= 2);
		socket.send(Buffer.from([0x7d, 0])); await waitFor(() => packets.length >= 3);
		const snapshot = packets[2], offset = snapshot.indexOf(Buffer.from([0x78, 0, 5]));
		assert.ok(offset >= 0); const monsterId = snapshot.readUInt32LE(offset + 3);
		const move = Buffer.alloc(5); move.writeUInt16LE(0x437); packMove(move, 2, 152, 150); socket.send(move);
		const attack = Buffer.alloc(7); attack.writeUInt16LE(0x369); attack.writeUInt32LE(monsterId, 2); socket.send(attack);
		await waitFor(() => packets.some(packet => packet.readUInt16LE(0) === 0x8a && packet.readUInt32LE(6) === monsterId));
		// Allow the reliable checkpoint message following the combat packet to arrive.
		await sleep(100);
		host.listeners.beforeunload();
		await waitFor(() => [client, observer].some(b => String(b.elements.get('peer-status').textContent).startsWith('Hosting')) && [client, observer].some(b => String(b.elements.get('peer-status').textContent).startsWith('Connected to host')), 5000);
		const before = packets.length; socket.send(attack);
		await waitFor(() => packets.slice(before).some(packet => packet.readUInt16LE(0) === 0x8a && packet.readUInt32LE(6) === monsterId));
		const hit = packets.slice(before).find(packet => packet.readUInt16LE(0) === 0x8a && packet.readUInt32LE(6) === monsterId);
		assert.equal(hit.readUInt32LE(35), 20);
		assert.equal(closed, 0);
	} finally { host.listeners.beforeunload(); client.listeners.beforeunload(); observer.listeners.beforeunload(); }
});

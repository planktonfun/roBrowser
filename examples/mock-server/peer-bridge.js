'use strict';

// Multiplex the three RO protocol streams over one reliable PeerJS channel.
// Each link has its own account; the elected host shares player presence.
const core = require('./core');
const { createWorld } = require('./peer-world');
const ROLES = { 6900: 'login', 6121: 'character', 5121: 'map' };
const MAX_PACKET = 64 * 1024;

function bytesOf(value) {
	if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') return new Uint8Array(value);
	if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	throw new Error('Expected binary packet');
}
function arrayBuffer(value) {
	// ArrayBuffer.slice preserves the source realm. Packets from the game
	// iframe must be copied into the host page's realm: PeerJS's binary
	// serializer checks `instanceof ArrayBuffer` in that realm.
	return new Uint8Array(bytesOf(value)).buffer;
}

function createHostLink(send, world = createWorld()) {
	const account = core.createMockAccount();
	const worldId = world.allocate();
	account.characters[0].name = 'Novice ' + (worldId - 5_999_999);
	const sockets = new Map();
	let closed = false;
	function receive(message) {
		if (closed || !message || !Number.isSafeInteger(message.id) || message.id < 1) return;
		const id = message.id;
		if (message.type === 'open') {
			if (sockets.has(id) || sockets.size >= 8 || !ROLES[message.port]) {
				send({ type: 'reject', id });
				return;
			}
			const socket = {
				readyState: 1,
				send: data => { if (socket.readyState === 1) send({ type: 'data', id, data: arrayBuffer(data) }); },
				close: () => closeSocket(id, true)
			};
			sockets.set(id, socket);
			core.openSession(socket, ROLES[message.port], account, world, worldId);
			send({ type: 'open', id });
		}
		else if (message.type === 'data') {
			const socket = sockets.get(id);
			if (!socket) return;
			try {
				const bytes = bytesOf(message.data);
				if (bytes.byteLength > MAX_PACKET) throw new Error('Packet too large');
				core.handlePackets(socket, Buffer.from(bytes));
			}
			catch (error) {
				console.error('[peer mock] Invalid packet:', error.message);
				closeSocket(id, true);
			}
		}
		else if (message.type === 'close') closeSocket(id, false);
	}
	function closeSocket(id, notify) {
		const socket = sockets.get(id);
		if (!socket) return;
		socket.readyState = 3;
		core.closeSession(socket);
		sockets.delete(id);
		if (notify && !closed) send({ type: 'close', id });
	}
	return {
		receive,
		close() {
			if (closed) return;
			closed = true;
			for (const id of sockets.keys()) closeSocket(id, false);
		}
	};
}

function createClientGateway(send) {
	let nextId = 1;
	let closed = false;
	const sockets = new Map();
	return {
		open(port, callbacks) {
			if (closed || !ROLES[port]) {
				setTimeout(() => callbacks.complete(false), 0);
				return { send() {}, close() {} };
			}
			const id = nextId++;
			const state = { callbacks, connected: false };
			sockets.set(id, state);
			send({ type: 'open', id, port });
			return {
				send(data) {
					if (state.connected) send({ type: 'data', id, data: arrayBuffer(data) });
				},
				close() {
					if (sockets.delete(id)) send({ type: 'close', id });
					state.connected = false;
				}
			};
		},
		receive(message) {
			if (!message) return;
			const state = sockets.get(message.id);
			if (!state) return;
			if (message.type === 'open' && !state.connected) {
				state.connected = true;
				state.callbacks.complete(true);
			}
			else if (message.type === 'data' && state.connected) {
				try { state.callbacks.message(arrayBuffer(message.data)); }
				catch (error) { console.error('[peer mock] Invalid response:', error); }
			}
			else if (message.type === 'close' || message.type === 'reject') {
				sockets.delete(message.id);
				if (state.connected) state.callbacks.close();
				else state.callbacks.complete(false);
				state.connected = false;
			}
		},
		close() {
			if (closed) return;
			closed = true;
			for (const state of sockets.values()) {
				if (state.connected) state.callbacks.close();
				else state.callbacks.complete(false);
				state.connected = false;
			}
			sockets.clear();
		}
	};
}
module.exports = { createHostLink, createClientGateway };

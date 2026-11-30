'use strict';

// Multiplex the three RO protocol streams over one reliable PeerJS channel.
// Each link has its own account; the elected host shares player presence.
const core = require('./core');
const { createWorld } = require('./peer-world');
const { createInputAccumulator } = require('./input-accumulator');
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

function createHostLink(send, world = createWorld(), checkpoint) {
	const account = checkpoint ? JSON.parse(JSON.stringify(checkpoint.account)) : core.createMockAccount();
	const worldId = checkpoint ? checkpoint.worldId : world.allocate();
	if (!checkpoint) account.characters[0].name = 'Novice ' + (worldId - 5_999_999);
	const sockets = new Map();
	let closed = false;
	function makeSocket(id) {
		return {
			readyState: 1,
			send: data => { if (sockets.get(id)?.readyState === 1) send({ type: 'data', id, data: arrayBuffer(data) }); },
			close: () => closeSocket(id, true)
		};
	}
	if (checkpoint) {
		if (checkpoint.version !== 1 || !Array.isArray(checkpoint.streams)) throw new Error('Invalid link checkpoint');
		for (const saved of checkpoint.streams) {
			if (!Number.isSafeInteger(saved.id) || saved.id < 1 || sockets.has(saved.id)) throw new Error('Invalid restored stream');
			const socket = makeSocket(saved.id);
			sockets.set(saved.id, socket);
			core.restoreSession(socket, saved.session, account, world, worldId);
		}
	}
	function receive(message) {
		if (closed || !message || !Number.isSafeInteger(message.id) || message.id < 1) return;
		const id = message.id;
		if (message.type === 'open') {
			if (sockets.has(id) || sockets.size >= 8 || !ROLES[message.port]) {
				send({ type: 'reject', id });
				return;
			}
			const socket = makeSocket(id);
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
		checkpoint() {
			if (closed) throw new Error('Cannot checkpoint a closed link');
			return JSON.parse(JSON.stringify({ version: 1, worldId, account,
				streams: [...sockets].map(([id, socket]) => ({ id, session: core.checkpointSession(socket) })) }));
		},
		close() {
			if (closed) return;
			closed = true;
			for (const id of sockets.keys()) closeSocket(id, false);
		}
	};
}

function createClientGateway(send, options = {}) {
	let nextId = 1;
	let closed = false;
	let paused = false;
	let transmit = send;
	const queued = [];
	const sockets = new Map();
	function dispatch(message) {
		if (paused) queued.push(message);
		else transmit(message);
	}
	const input = options.inputSampling ? createInputAccumulator(dispatch, options.inputSampling) : null;
	function sendMessage(message, batchable) {
		if (input) input.send(message, batchable);
		else dispatch(message);
	}
	return {
		// Keep the iframe's socket objects alive while the host is elected.
		// The caller must restore the host-side sessions before resuming; this
		// does not itself provide exactly-once delivery for in-flight packets.
		pause() { if (!closed) { paused = true; if (input) input.flush(); } },
		streams() {
			return [...sockets.entries()].map(([id, state]) => ({ id, port: state.port, connected: state.connected }));
		},
		resume(sendNext) {
			if (closed) throw new Error('Gateway is closed');
			if (typeof sendNext !== 'function') throw new TypeError('Expected transport send function');
			transmit = sendNext;
			if (input) input.flush();
			paused = false;
			while (queued.length && !paused && !closed) transmit(queued.shift());
		},
		open(port, callbacks) {
			if (closed || !ROLES[port]) {
				setTimeout(() => callbacks.complete(false), 0);
				return { send() {}, close() {} };
			}
			const id = nextId++;
			const state = { callbacks, port, connected: false };
			sockets.set(id, state);
			sendMessage({ type: 'open', id, port }, false);
			return {
				send(data) {
					if (state.connected) {
						const buffer = arrayBuffer(data);
						const bytes = new Uint8Array(buffer);
						const opcode = bytes.length >= 2 ? bytes[0] | bytes[1] << 8 : -1;
						const batchable = port === 5121 && (opcode === 0x0437 || opcode === 0x0202);
						sendMessage({ type: 'data', id, data: buffer }, batchable);
					}
				},
				close() {
					if (sockets.delete(id)) sendMessage({ type: 'close', id }, false);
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
				if (input) input.drop(message.id);
				sockets.delete(message.id);
				if (state.connected) state.callbacks.close();
				else state.callbacks.complete(false);
				state.connected = false;
			}
		},
		close() {
			if (closed) return;
			closed = true;
			if (input) input.close();
			queued.length = 0;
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

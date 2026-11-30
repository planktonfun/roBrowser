'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createVoice } = require('./peer-voice');

class Call extends EventEmitter {
	constructor(id) { super(); this.peer = id; this.closed = false; }
	close() { if (!this.closed) { this.closed = true; this.emit('close'); } }
	answer(stream) { this.answered = stream; }
}
function setup(id) {
	const peer = new EventEmitter(); peer.id = id; peer.open = true;
	const calls = []; peer.call = remote => { const call = new Call(remote); calls.push(call); return call; };
	const track = { stopped: false, stop() { this.stopped = true; } };
	const stream = { getTracks: () => [track] }, statuses = [], changes = [], audio = [];
	const voice = createVoice({ peer, onChange: value => changes.push(value), onStatus: value => statuses.push(value),
		mediaDevices: { getUserMedia: async () => stream },
		createAudio: () => { const a = { play() { return Promise.resolve(); }, pause() {}, remove() { this.removed = true; } }; audio.push(a); return a; } });
	return { peer, voice, calls, track, stream, statuses, changes, audio };
}
test('voice requires opt-in, dials once per enabled peer and releases microphone on disable', async () => {
	const a = setup('a');
	a.voice.update(['a', 'b']);
	assert.equal(a.calls.length, 0);
	assert.equal(await a.voice.enable(), true);
	assert.equal(a.calls.length, 1);
	a.voice.update(['a', 'b']); assert.equal(a.calls.length, 1);
	a.calls[0].emit('stream', { remote: true });
	assert.equal(a.audio.length, 1);
	a.voice.disable();
	assert.equal(a.calls[0].closed, true);
	assert.equal(a.audio[0].removed, true);
	assert.equal(a.track.stopped, true);
	assert.deepEqual(a.changes, [true, false]);
});
test('voice accepts opted-in incoming calls and closes them when the peer leaves', async () => {
	const b = setup('b');
	await b.voice.enable();
	b.voice.update(['a', 'b']);
	assert.equal(b.calls.length, 0);
	const incoming = new Call('a'); b.peer.emit('call', incoming);
	assert.equal(incoming.answered, b.stream);
	b.voice.update(['b']); assert.equal(incoming.closed, true);
	const stranger = new Call('stranger'); b.peer.emit('call', stranger);
	assert.equal(stranger.closed, true);
	b.voice.close();
});
test('voice stops a microphone obtained after cancellation', async () => {
	let resolve;
	const peer = new EventEmitter(); peer.id = 'a'; peer.open = true;
	const track = { stopped: false, stop() { this.stopped = true; } };
	const voice = createVoice({ peer, onChange() {}, onStatus() {}, createAudio() {},
		mediaDevices: { getUserMedia: () => new Promise(r => { resolve = r; }) } });
	const request = voice.enable(); voice.disable();
	resolve({ getTracks: () => [track] });
	assert.equal(await request, false); assert.equal(track.stopped, true);
});

test('voice reports microphone errors without enabling or advertising', async () => {
	const peer = new EventEmitter(); peer.id = 'a'; peer.open = true;
	const changes = [], messages = [];
	const voice = createVoice({ peer, onChange: enabled => changes.push(enabled), onStatus: msg => messages.push(msg),
		createAudio() {}, mediaDevices: { getUserMedia: async () => { throw new Error('denied'); } } });
	assert.equal(await voice.enable(), false);
	assert.equal(voice.enabled, false);
	assert.deepEqual(changes, []);
	assert.match(messages.at(-1), /denied/);
});

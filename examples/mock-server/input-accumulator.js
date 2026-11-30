'use strict';

// Sample frequently, flush at a fixed input tick. Preserve every packet and
// its ordering; do not merge across streams or across an immediate action.
function createInputAccumulator(send, options = {}) {
	const stepMs = options.stepMs ?? 100;
	const sampleMs = options.sampleMs ?? (1000 / 60);
	if (!(Number.isFinite(stepMs) && stepMs > 0 && Number.isFinite(sampleMs) && sampleMs > 0)) {
		throw new RangeError('Input accumulator intervals must be positive finite numbers');
	}
	const now = options.now || (() => performance.now());
	const startInterval = options.setInterval || setInterval;
	const stopInterval = options.clearInterval || clearInterval;
	let timer = null, last = 0, elapsed = 0, bytes = 0;
	let pending = [];
	function stop() {
		if (timer !== null) stopInterval(timer);
		timer = null;
		elapsed = 0;
	}
	function flush() {
		stop();
		const list = pending;
		pending = [];
		bytes = 0;
		for (let i = 0; i < list.length;) {
			const id = list[i].id;
			let end = i, size = 0;
			while (end < list.length && list[end].id === id && size + list[end].data.byteLength <= 65536) {
				size += list[end].data.byteLength;
				end++;
			}
			// An oversized packet must still reach the host's normal validation.
			if (end === i) { send(list[i++]); continue; }
			const data = new Uint8Array(size);
			let offset = 0;
			for (; i < end; i++) {
				const part = new Uint8Array(list[i].data);
				data.set(part, offset); offset += part.byteLength;
			}
			send({ type: 'data', id, data: data.buffer });
		}
	}
	function update() {
		const current = now();
		elapsed += Math.max(0, current - last);
		last = current;
		if (elapsed >= stepMs) flush();
	}
	return {
		send(message, batchable) {
			if (!batchable) { flush(); send(message); return; }
			pending.push(message);
			bytes += message.data.byteLength;
			if (bytes >= 65536) { flush(); return; }
			if (timer === null) {
				last = now(); elapsed = 0;
				timer = startInterval(update, sampleMs);
				if (timer && typeof timer.unref === 'function') timer.unref();
			}
		},
		flush,
		drop(id) {
			pending = pending.filter(message => message.id !== id);
			bytes = pending.reduce((total, message) => total + message.data.byteLength, 0);
			if (!pending.length) stop();
		},
		close() { pending = []; bytes = 0; stop(); }
	};
}
module.exports = { createInputAccumulator };

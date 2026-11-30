'use strict';

// Optional room voice. Media never goes through the mock host; peers call each
// other directly. The host only distributes the list of opted-in peer IDs.
function createVoice({ peer, onChange, onStatus, mediaDevices, createAudio }) {
	let stream = null, enabled = false, requesting = false, generation = 0;
	let retryTimer = null;
	const available = new Set();
	const calls = new Map();
	function status(text) { onStatus(text); }
	function closeCall(id) {
		const entry = calls.get(id);
		if (!entry) return;
		calls.delete(id);
		if (entry.audio) { entry.audio.pause(); entry.audio.srcObject = null; entry.audio.remove(); }
		entry.call.close();
	}
	function attach(call) {
		const id = call.peer;
		if (!enabled || !stream || !available.has(id) || calls.has(id)) { call.close(); return false; }
		const entry = { call, audio: null };
		calls.set(id, entry);
		call.on('stream', remote => {
			if (calls.get(id) !== entry) return;
			const audio = entry.audio || (entry.audio = createAudio());
			audio.srcObject = remote;
			const playing = audio.play();
			if (playing && playing.catch) playing.catch(() => status('Voice audio blocked by the browser.'));
		});
		call.on('close', () => { if (calls.get(id) === entry) closeCall(id); });
		call.on('error', error => { console.warn('[voice] Call error:', error); if (calls.get(id) === entry) closeCall(id); });
		return true;
	}
	function reconcile() {
		for (const id of calls.keys()) if (!available.has(id) || !enabled) closeCall(id);
		if (!enabled || !stream || !peer || !peer.open || peer.destroyed) return;
		for (const id of available) {
			// One side dials, avoiding crossed duplicate calls.
			if (id === peer.id || peer.id >= id || calls.has(id)) continue;
			try { attach(peer.call(id, stream)); }
			catch (error) { console.warn('[voice] Unable to call peer:', error); }
		}
	}
	function disable() {
		generation++;
		enabled = false;
		requesting = false;
		if (retryTimer) clearInterval(retryTimer);
		retryTimer = null;
		for (const id of [...calls.keys()]) closeCall(id);
		if (stream) stream.getTracks().forEach(track => track.stop());
		stream = null;
		onChange(false);
		status('Voice off');
	}
	peer.on('call', call => {
		if (attach(call)) call.answer(stream);
	});
	return {
		async enable() {
			if (enabled || requesting) return enabled;
			requesting = true;
			const attempt = ++generation;
			if (!mediaDevices || !mediaDevices.getUserMedia) { requesting = false; status('Voice needs microphone permission and HTTPS or localhost.'); return false; }
			status('Requesting microphone…');
			try {
				const next = await mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
				if (attempt !== generation) { next.getTracks().forEach(track => track.stop()); return false; }
				stream = next; enabled = true; requesting = false; onChange(true); status('Voice on'); reconcile();
				retryTimer = setInterval(reconcile, 3000);
				if (retryTimer && typeof retryTimer.unref === 'function') retryTimer.unref();
				return true;
			} catch (error) { if (attempt === generation) { requesting = false; status('Microphone unavailable: ' + (error.message || error)); } return false; }
		},
		disable,
		update(ids) { available.clear(); for (const id of ids) if (typeof id === 'string') available.add(id); reconcile(); },
		get enabled() { return enabled; },
		close() { disable(); }
	};
}
module.exports = { createVoice };

'use strict';

const { Peer } = require('peerjs');
const { createHostLink, createClientGateway } = require('./peer-bridge');
const { createWorld } = require('./peer-world');
const { createVoice } = require('./peer-voice');
const core = require('./core');
let world = createWorld();

const status = document.getElementById('peer-status');
const voiceButton = document.getElementById('voice-toggle');
const voiceStatus = document.getElementById('voice-status');
let voice;
const voicePeers = new Map();
let hostConnection;
const roomParam = new URLSearchParams(window.location.search).get('room') || 'default';
// PeerJS IDs permit letters, numbers, underscores and hyphens.
const room = roomParam.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) || 'default';
const hostId = 'robrowser-demo-' + room;
let peer;
let gateway;
const links = new Map();
const clientId = (window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() :
	Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
let latestCheckpoint = null;
let checkpointTimer;
let gameStarted = false;
let shuttingDown = false;
let recovering = false;
let gameWindow;

function setStatus(text) { status.textContent = text; }
function publishVoiceState() {
	if (!gameWindow) return;
	gameWindow.postMessage({
		type: 'robrowser-demo-voice-state',
		available: !voiceButton.disabled,
		enabled: !!(voice && voice.enabled)
	}, window.location.origin);
}
function stop() {
	if (shuttingDown) return;
	shuttingDown = true;
	if (voice) voice.close();
	if (voiceButton) voiceButton.disabled = true;
	if (gateway) gateway.close();
	clearInterval(checkpointTimer);
	for (const entry of links.values()) { clearTimeout(entry.expiry); entry.link.close(); }
	links.clear();
	world.dispose();
	if (peer && !peer.destroyed) peer.destroy();
}
function fail(error) {
	if (shuttingDown) return;
	console.error('[PeerJS demo]', error);
	setStatus('PeerJS connection failed: ' + (error.message || error) + '. Reload to retry.');
	stop();
}
// Keep the game iframe and its logical sockets alive during election.
function recover() {
	if (shuttingDown || recovering) return;
	recovering = true;
	if (gameStarted && !latestCheckpoint) {
		setStatus('Host recovery unavailable: no replicated state was received.');
		if (gateway) gateway.pause();
		return;
	}
	setStatus('Host unavailable — electing a replacement…');
	if (gateway) gateway.pause();
	if (voice) { voice.close(); voice = null; }
	voiceButton.disabled = true;
	publishVoiceState();
	hostConnection = null;
	if (peer && !peer.destroyed) peer.destroy();
	setTimeout(() => { if (!shuttingDown) elect(); }, 500 + Math.floor(Math.random() * 1500));
}
function publishCheckpoint() {
	if (shuttingDown || !peer || peer.id !== hostId) return;
	try {
		const state = { version: 1, hostClientId: clientId, world: world.checkpoint(),
			links: [...links].map(([id, entry]) => ({ id, link: entry.link.checkpoint() })) };
		latestCheckpoint = state;
		for (const entry of links.values()) if (entry.conn && entry.conn.open) entry.conn.send({ type: 'world-checkpoint', state });
	} catch (error) { console.warn('[PeerJS demo] Could not replicate checkpoint:', error); }
}
function createEntry(id, saved) {
	const entry = { conn: null, pending: [] };
	entry.link = createHostLink(message => {
		if (id === clientId) setTimeout(() => gateway.receive(message), 0);
		else if (entry.conn && entry.conn.open) entry.conn.send(message);
		else entry.pending.push(message);
	}, world, saved);
	links.set(id, entry);
	return entry;
}
function attachRemote(conn, message) {
	if (!message || message.type !== 'attach' || typeof message.clientId !== 'string' || message.clientId.length > 100) { conn.close(); return null; }
	const id = message.clientId;
	let entry = links.get(id);
	if (entry && entry.conn && entry.conn !== conn && entry.conn.open) { conn.close(); return null; }
	if (!entry && message.resume) { conn.send({ type: 'resume-failed' }); return null; }
	if (!entry) entry = createEntry(id);
	clearTimeout(entry.expiry);
	entry.expiry = null;
	entry.conn = conn;
	conn.send({ type: 'attached' });
	for (const packet of entry.pending.splice(0)) conn.send(packet);
	publishCheckpoint();
	return { id, entry };
}

function publishVoiceDirectory() {
	const enabled = [...voicePeers].filter(([, entry]) => entry.enabled).map(([id]) => id);
	if (voice) voice.update(enabled);
	for (const entry of voicePeers.values()) {
		if (entry.conn && entry.conn.open) entry.conn.send({ type: 'voice-directory', peers: enabled });
	}
}
function setupVoice(isHost) {
	voice = createVoice({ peer,
		mediaDevices: navigator.mediaDevices,
		createAudio: () => { const audio = document.createElement('audio'); audio.autoplay = true; document.body.appendChild(audio); return audio; },
		onStatus: text => { voiceStatus.textContent = text; },
		onChange: enabled => {
			voiceButton.textContent = enabled ? 'Disable voice' : 'Enable voice';
			publishVoiceState();
			if (isHost) {
				const entry = voicePeers.get(peer.id);
				if (entry) { entry.enabled = enabled; publishVoiceDirectory(); }
			} else if (hostConnection && hostConnection.open) hostConnection.send({ type: 'voice-presence', enabled });
		}
	});
	voiceButton.disabled = false;
	publishVoiceState();
	voiceButton.onclick = () => { if (voice.enabled) voice.disable(); else void voice.enable(); };
	if (isHost) { voicePeers.set(peer.id, { enabled: false }); publishVoiceDirectory(); }
}

function startGame() {
	window.RoPeerGateway = gateway;
	setStatus((peer.id === hostId ? 'Hosting' : 'Connected to host') + ' — room ' + room + '.');
	if (gameStarted) return;
	gameStarted = true;
	const target = document.getElementById('robrowser');
	const frameHeight = (target && target.clientHeight) || window.innerHeight || 800;
	const frameWidth = (target && target.clientWidth) || (window.innerHeight > window.innerWidth ? window.innerWidth : Math.min(window.innerWidth || 450, Math.round(frameHeight * 9 / 16)));
	const screenImage = 'examples/mock-server/18c232b5-b151-40d6-88d2-030d1daef092.png';
	const RO = new ROBrowser({
		target: target,
		type: ROBrowser.TYPE.FRAME,
		application: ROBrowser.APP.ONLINE,
		remoteClient: 'https://grf.robrowser.com/',
		width: frameWidth, height: frameHeight, development: true,
		autoLogin: ['demo', 'demo'],
		introBackground: screenImage,
		loadingImage: screenImage,
		servers: [{
			display: 'PeerJS Mock', desc: 'Browser-hosted RO protocol demo',
			address: '127.0.0.1', port: 6900, version: 25, langtype: 12,
			packetver: 20131223, packetKeys: false, socketProxy: 'peerjs', adminList: [2000001]
		}],
		skipServerList: true, skipIntro: true
	});
	RO.start();
	gameWindow = RO._APP;
	publishVoiceState();
}
function acceptConnection(conn) {
	let attached;
	conn.on('open', () => {
		voicePeers.set(conn.peer, { enabled: false, conn });
		publishVoiceDirectory();
		conn.on('data', message => {
			if (message && message.type === 'voice-presence') {
				const entry = voicePeers.get(conn.peer);
				if (entry && entry.conn === conn) { entry.enabled = message.enabled === true; publishVoiceDirectory(); }
			} else if (!attached) attached = attachRemote(conn, message);
			else { attached.entry.link.receive(message); publishCheckpoint(); }
		});
	});
	conn.on('close', () => {
		if (attached && attached.entry.conn === conn) {
			attached.entry.link.close(); links.delete(attached.id); publishCheckpoint();
		}
		if (voicePeers.get(conn.peer)?.conn === conn) { voicePeers.delete(conn.peer); publishVoiceDirectory(); }
	});
	conn.on('error', error => { console.warn('[PeerJS demo] Client connection error:', error); });
}
function startHost(hostPeer) {
	peer = hostPeer;
	peer.on('connection', acceptConnection);
	peer.on('error', fail);
	peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
	if (gameStarted) {
		if (!latestCheckpoint || !latestCheckpoint.links.some(entry => entry.id === clientId)) {
			setStatus('Host recovery unavailable: no usable replicated state.');
			peer.destroy();
			return;
		}
		world.dispose();
		world = createWorld(latestCheckpoint.world);
		links.clear();
		const oldHost = latestCheckpoint.links.find(entry => entry.id === latestCheckpoint.hostClientId);
		for (const saved of latestCheckpoint.links) {
			if (saved.id === latestCheckpoint.hostClientId) continue;
			const entry = createEntry(saved.id, saved.link);
			if (saved.id !== clientId) {
				entry.expiry = setTimeout(() => {
					if (!entry.conn && links.get(saved.id) === entry) {
						entry.link.close(); links.delete(saved.id); publishCheckpoint();
					}
				}, 20000);
				if (entry.expiry && typeof entry.expiry.unref === 'function') entry.expiry.unref();
			}
		}
		// Remove the departed host's avatar from every restored game view.
		if (oldHost) {
			const payload = Buffer.alloc(5); payload.writeUInt32LE(oldHost.link.worldId); payload[4] = 2;
			const packet = core.staticPacket(0x80, payload);
			for (const entry of links.values()) for (const stream of entry.link.checkpoint().streams) {
				if (stream.session.role === 'map' && stream.session.joined) {
					const message = { type: 'data', id: stream.id, data: Uint8Array.from(packet).buffer };
					if (entry === links.get(clientId)) setTimeout(() => gateway.receive(message), 0);
					else entry.pending.push(message);
				}
			}
		}
		const local = links.get(clientId);
		gateway.resume(message => setTimeout(() => { local.link.receive(message); publishCheckpoint(); }, 0));
	} else {
		gateway = createClientGateway(message => setTimeout(() => { links.get(clientId).link.receive(message); publishCheckpoint(); }, 0), { inputSampling: {} });
		createEntry(clientId);
	}
	recovering = false;
	setupVoice(true);
	startGame();
	publishCheckpoint();
	checkpointTimer = setInterval(publishCheckpoint, 250);
}
function joinHost() {
	setStatus('Joining host for room ' + room + '...');
	peer = new Peer();
	const joiningPeer = peer;
	peer.on('error', error => {
		if (peer !== joiningPeer) return;
		if (error.type === 'peer-unavailable') { recovering = false; recover(); }
		else fail(error);
	});
	peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
	peer.on('open', () => {
		if (peer !== joiningPeer || shuttingDown) return;
		const conn = peer.connect(hostId, { reliable: true, serialization: 'binary' });
		let resumeRejected = false;
		const timeout = setTimeout(() => { if (peer === joiningPeer) { recovering = false; recover(); } }, 20000);
		conn.on('open', () => {
			hostConnection = conn;
			conn.send({ type: 'attach', clientId, resume: gameStarted });
		});
		conn.on('data', message => {
			if (peer !== joiningPeer || shuttingDown) return;
			if (message && message.type === 'attached') {
				clearTimeout(timeout);
				setupVoice(false);
				const send = packet => { if (conn.open) conn.send(packet); };
				if (gateway) gateway.resume(send);
				else gateway = createClientGateway(send, { inputSampling: {} });
				recovering = false;
				startGame();
			} else if (message && message.type === 'resume-failed') {
				clearTimeout(timeout);
				resumeRejected = true;
				setStatus('Host recovery unavailable: your session was not replicated.');
				conn.close();
			} else if (message && message.type === 'world-checkpoint' && message.state && message.state.version === 1) latestCheckpoint = message.state;
			else if (message && message.type === 'voice-directory' && Array.isArray(message.peers)) { if (voice) voice.update(message.peers); }
			else if (gateway) gateway.receive(message);
		});
		conn.on('error', error => { clearTimeout(timeout); console.warn('[PeerJS demo] Host connection error:', error); if (peer === joiningPeer && !resumeRejected) { recovering = false; recover(); } });
		conn.on('close', () => { clearTimeout(timeout); if (peer === joiningPeer && !recovering && !resumeRejected) recover(); });
	});
}

function elect() {
	setStatus('Finding a host for room ' + room + '...');
	const candidate = new Peer(hostId);
	let settled = false;
	candidate.on('open', () => {
		if (settled) return;
		settled = true;
		startHost(candidate);
	});
	candidate.on('error', error => {
		if (settled) return;
		settled = true;
		candidate.destroy();
		if (error.type === 'unavailable-id') joinHost();
		else fail(error);
	});
}
window.addEventListener('beforeunload', stop);
window.addEventListener('message', event => {
	if (event.source !== gameWindow || event.origin !== window.location.origin || !event.data) {
		return;
	}
	if (event.data.type === 'robrowser-demo-voice-state-request') publishVoiceState();
	else if (event.data.type === 'robrowser-demo-voice-toggle' && !voiceButton.disabled) voiceButton.click();
});
elect();

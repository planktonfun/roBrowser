'use strict';

const { Peer } = require('peerjs');
const { createHostLink, createClientGateway } = require('./peer-bridge');
const { createWorld } = require('./peer-world');
const world = createWorld();

const status = document.getElementById('peer-status');
const roomParam = new URLSearchParams(window.location.search).get('room') || 'default';
// PeerJS IDs permit letters, numbers, underscores and hyphens.
const room = roomParam.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) || 'default';
const hostId = 'robrowser-demo-' + room;
let peer;
let gateway;
const links = new Set();
let shuttingDown = false;

function setStatus(text) { status.textContent = text; }
function stop() {
	if (shuttingDown) return;
	shuttingDown = true;
	if (gateway) gateway.close();
	for (const link of links) link.close();
	links.clear();
	if (peer && !peer.destroyed) peer.destroy();
}
function fail(error) {
	console.error('[PeerJS demo]', error);
	setStatus('PeerJS connection failed: ' + (error.message || error) + '. Reload to retry.');
	stop();
}
function startGame() {
	window.RoPeerGateway = gateway;
	setStatus((peer.id === hostId ? 'Hosting' : 'Connected to host') + ' — room ' + room + '. Keep the host tab open.');
	const RO = new ROBrowser({
		target: document.getElementById('robrowser'),
		type: ROBrowser.TYPE.FRAME,
		application: ROBrowser.APP.ONLINE,
		remoteClient: 'https://grf.robrowser.com/',
		width: 800, height: 600, development: true,
		autoLogin: ['demo', 'demo'],
		servers: [{
			display: 'PeerJS Mock', desc: 'Browser-hosted RO protocol demo',
			address: '127.0.0.1', port: 6900, version: 25, langtype: 12,
			packetver: 20131223, packetKeys: false, socketProxy: 'peerjs', adminList: [2000001]
		}],
		skipServerList: true, skipIntro: true
	});
	RO.start();
}
function acceptConnection(conn) {
	let link;
	conn.on('open', () => {
		link = createHostLink(message => { if (conn.open) conn.send(message); }, world);
		links.add(link);
		conn.on('data', message => link.receive(message));
	});
	conn.on('close', () => { if (link) { link.close(); links.delete(link); } });
	conn.on('error', error => { console.warn('[PeerJS demo] Client connection error:', error); if (link) { link.close(); links.delete(link); } });
}
function startHost(hostPeer) {
	peer = hostPeer;
	peer.on('connection', acceptConnection);
	peer.on('error', fail);
	peer.on('disconnected', () => fail(new Error('Host disconnected from signaling')));
	// Defer both directions, just like a network channel, to avoid racing the
	// client socket's callback initialization and preserve message ordering.
	let localHost;
	gateway = createClientGateway(message => setTimeout(() => localHost.receive(message), 0));
	localHost = createHostLink(message => setTimeout(() => gateway.receive(message), 0), world);
	links.add(localHost);
	startGame();
}
function joinHost() {
	setStatus('Joining host for room ' + room + '...');
	peer = new Peer();
	peer.on('error', fail);
	peer.on('disconnected', () => fail(new Error('Disconnected from signaling')));
	peer.on('open', () => {
		const conn = peer.connect(hostId, { reliable: true, serialization: 'binary' });
		const timeout = setTimeout(() => fail(new Error('Host connection timed out')), 20000);
		conn.on('open', () => {
			clearTimeout(timeout);
			gateway = createClientGateway(message => { if (conn.open) conn.send(message); });
			conn.on('data', message => gateway.receive(message));
			startGame();
		});
		conn.on('error', error => { clearTimeout(timeout); fail(error); });
		conn.on('close', () => { clearTimeout(timeout); if (!shuttingDown) fail(new Error('Host disconnected')); });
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
elect();

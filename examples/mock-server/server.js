'use strict';

// Optional legacy WebSocket transport for existing local mock-server users.
const http = require('node:http');
const { WebSocketServer } = require('ws');
const core = require('./core');

if (require.main === module) {
	const host = process.env.HOST || '0.0.0.0';
	const port = Number(process.env.PORT || 9000);
	const account = core.createMockAccount();
	const server = http.createServer((req, res) => {
		res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
		res.end('roBrowser development mock server\n');
	});
	const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
	server.on('upgrade', (request, socket, head) => {
		const match = /^\/(?:127\.0\.0\.1|localhost):(6900|6121|5121)\/?$/.exec(new URL(request.url, 'http://localhost').pathname);
		if (!match) { socket.destroy(); return; }
		wss.handleUpgrade(request, socket, head, ws => {
			core.openSession(ws, { 6900: 'login', 6121: 'character', 5121: 'map' }[match[1]], account);
			ws.on('message', message => {
				try { core.handlePackets(ws, Buffer.from(message)); }
				catch (error) { console.error('[mock] Invalid client packet:', error.message); ws.close(1003, 'Unsupported packet'); }
			});
			ws.on('close', () => core.closeSession(ws));
		});
	});
	server.listen(port, host, () => console.log(`Legacy mock server listening on ws://${host}:${port}`));
}

module.exports = core;

/** PeerJS demo socket backed by the same-origin parent page's gateway. */
define(function()
{
	'use strict';

	function Socket(host, port)
	{
		var self = this;
		this.connected = false;
		try {
			var gateway = window.parent.RoPeerGateway;
			if (!gateway) throw new Error('PeerJS demo gateway not initialized');
			this.channel = gateway.open(port, {
				complete: function(success) {
					self.connected = success;
					self.onComplete(success);
				},
				// BinaryReader checks instanceof ArrayBuffer, so copy into this
				// iframe's realm rather than passing the parent's ArrayBuffer.
				message: function(data) {
					if (self.onMessage) self.onMessage(new Uint8Array(new Uint8Array(data)).buffer);
				},
				close: function() {
					self.connected = false;
					if (self.onClose) self.onClose();
				}
			});
		}
		catch (error) {
			console.error('[PeerJS]', error);
			setTimeout(function() { self.onComplete(false); }, 0);
		}
	}
	Socket.prototype.send = function(buffer) {
		if (this.connected) this.channel.send(buffer);
	};
	Socket.prototype.close = function() {
		if (this.channel) this.channel.close();
		this.connected = false;
	};
	return Socket;
});

/**
 * UI/Components/MobileControls/MobileControls.js
 *
 * On-screen virtual joystick and quick skill buttons for mobile & portrait mode
 *
 * This file is part of ROBrowser, Ragnarok Online in the Web Browser (http://www.robrowser.com/).
 */
define(function(require)
{
	'use strict';


	/**
	 * Dependencies
	 */
	var jQuery      = require('Utils/jquery');
	var Events      = require('Core/Events');
	var Preferences = require('Core/Preferences');
	var Session     = require('Engine/SessionStorage');
	var Network     = require('Network/NetworkManager');
	var PACKET      = require('Network/PacketStructure');
	var Renderer             = require('Renderer/Renderer');
	var Camera               = require('Renderer/Camera');
	var Altitude             = require('Renderer/Map/Altitude');
	var EntityManager        = require('Renderer/EntityManager');
	var Entity               = require('Renderer/Entity/Entity');
	var UIManager            = require('UI/UIManager');
	var UIComponent          = require('UI/UIComponent');
	var ShortCut             = require('UI/Components/ShortCut/ShortCut');
	var SkillTargetSelection = require('UI/Components/SkillTargetSelection/SkillTargetSelection');
	var htmlText    = require('text!./MobileControls.html');
	var cssText     = require('text!./MobileControls.css');


	/**
	 * Create Component
	 */
	var MobileControls = new UIComponent( 'MobileControls', htmlText, cssText );


	/**
	 * Preferences
	 */
	var _isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
	var _preferences = Preferences.get('MobileControls', {
		visible:  _isTouchDevice || (window.innerHeight > window.innerWidth),
		portrait: false,
		row:      0
	}, 1.0);


	/**
	 * Joystick & WASD state
	 */
	var _joyActive    = false;
	var _joyTouchId   = null;
	var _joyCenterX   = 0;
	var _joyCenterY   = 0;
	var _joyMaxRadius = 42;
	var _joyVecX      = 0;
	var _joyVecY      = 0;
	var _walkTimer    = -1;
	var _lastWalkTick = 0;

	var _wasdActive   = false;
	var _wasdKeys     = { w: false, a: false, s: false, d: false };

	var DEADZONE        = 0.18;
	var WALK_STEP_CELLS = 5;
	var WALK_INTERVAL   = 380;
	var GLOBAL_COOLDOWN = 300;
	var _lastSkillTick  = 0;
	var _cooldownTimer  = -1;


	/**
	 * Initialize UI
	 */
	MobileControls.init = function init()
	{
		var self = this;

		// Prevent click-through to game canvas
		this.ui.on('mousedown touchstart', '.mc-top-bar, .joystick-zone, .skill-pad', function(event) {
			event.stopPropagation();
		});

		// Toggle overlay visibility
		this.ui.find('.mc-toggle-btn').on('click', function(event) {
			event.stopPropagation();
			_preferences.visible = !_preferences.visible;
			_preferences.save();
			if (!_preferences.visible) {
				stopWASD();
				stopJoystick();
			}
			updateVisibility();
		});

		// Toggle portrait mode
		this.ui.find('.mc-portrait-btn').on('click', function(event) {
			event.stopPropagation();
			_preferences.portrait = !_preferences.portrait;
			_preferences.save();
			Renderer.setPortraitMode(_preferences.portrait);
			updateVisibility();
		});

		// Switch shortcut row (R1..R4)
		this.ui.find('.skill-row-btn').on('click', function(event) {
			event.stopPropagation();
			_preferences.row = (_preferences.row + 1) % 4;
			_preferences.save();
			refreshSkillButtons();
		});

		// Quick skill buttons (touchstart for zero-latency multi-touch, mousedown fallback for desktop)
		this.ui.find('.skill-btn[data-btn]').on('touchstart', function(event) {
			event.preventDefault();
			event.stopPropagation();
			var btn = jQuery(this);
			btn.addClass('pressed');
			triggerSkillButton( parseInt(btn.attr('data-btn'), 10) );
		}).on('touchend touchcancel', function(event) {
			event.stopPropagation();
			jQuery(this).removeClass('pressed');
		}).on('mousedown', function(event) {
			if (event.which !== 1) {
				return;
			}
			event.stopPropagation();
			triggerSkillButton( parseInt(jQuery(this).attr('data-btn'), 10) );
		});

		// Attack nearest monster button (inside quick skills grid)
		this.ui.find('.attack-btn').on('touchstart', function(event) {
			event.preventDefault();
			event.stopPropagation();
			jQuery(this).addClass('pressed');
			attackNearestMonster();
		}).on('touchend touchcancel', function(event) {
			event.stopPropagation();
			jQuery(this).removeClass('pressed');
		}).on('mousedown', function(event) {
			if (event.which !== 1) {
				return;
			}
			event.stopPropagation();
			attackNearestMonster();
		});

		// Pickup nearest item button (inside quick skills grid)
		this.ui.find('.pickup-btn').on('touchstart', function(event) {
			event.preventDefault();
			event.stopPropagation();
			jQuery(this).addClass('pressed');
			pickupNearestItem();
		}).on('touchend touchcancel', function(event) {
			event.stopPropagation();
			jQuery(this).removeClass('pressed');
		}).on('mousedown', function(event) {
			if (event.which !== 1) {
				return;
			}
			event.stopPropagation();
			pickupNearestItem();
		});

		// Virtual Joystick: Touch events
		var joyZone = this.ui.find('.joystick-zone');
		joyZone.on('touchstart', onJoyTouchStart);
		jQuery(window)
			.on('touchmove.mobilecontrols',   onJoyTouchMove)
			.on('touchend.mobilecontrols',    onJoyTouchEnd)
			.on('touchcancel.mobilecontrols', onJoyTouchEnd);

		// Virtual Joystick: Mouse fallback for desktop testing
		joyZone.on('mousedown', onJoyMouseDown);
		jQuery(window)
			.on('mousemove.mobilecontrols', onJoyMouseMove)
			.on('mouseup.mobilecontrols',   onJoyMouseUp)
			.on('keydown.mobilecontrols',   onWASDKeyDown)
			.on('keyup.mobilecontrols',     onWASDKeyUp)
			.on('blur.mobilecontrols',      stopWASD);

		// Keep skill buttons synced when ShortCut updates
		var prevOnUpdate = ShortCut.onUpdate;
		ShortCut.onUpdate = function() {
			if (prevOnUpdate) {
				prevOnUpdate();
			}
			refreshSkillButtons();
		};

		// Auto-show when switching into portrait mode if user hasn't explicitly hidden it
		jQuery(window).on('ro:resize.mobilecontrols', function(event, width, height, isPortrait) {
			if (isPortrait && !_preferences.visible && _isTouchDevice) {
				_preferences.visible = true;
				updateVisibility();
			}
		});

		updateVisibility();
		refreshSkillButtons();
	};


	/**
	 * When appended to DOM
	 */
	MobileControls.onAppend = function onAppend()
	{
		if (_preferences.portrait) {
			Renderer.setPortraitMode(true);
		}
		updateVisibility();
		refreshSkillButtons();
	};


	/**
	 * Clean up on remove
	 */
	MobileControls.onRemove = function onRemove()
	{
		stopWASD();
		stopJoystick();
	};


	/**
	 * Update visibility class
	 */
	function updateVisibility()
	{
		if (!MobileControls.ui) {
			return;
		}

		MobileControls.ui.toggleClass('mc-hidden', !_preferences.visible);
		MobileControls.ui.find('.mc-toggle-btn').text(_preferences.visible ? 'HIDE PAD' : 'PAD');
		MobileControls.ui.find('.mc-portrait-btn').toggleClass('active', !!_preferences.portrait);
	}


	/**
	 * Refresh the 6 quick skill buttons from ShortCut slots
	 */
	function refreshSkillButtons()
	{
		if (!MobileControls.ui) {
			return;
		}

		var row = _preferences.row || 0;
		MobileControls.ui.find('.skill-row-btn').text('R' + (row + 1));

		MobileControls.ui.find('.skill-btn[data-btn]').each(function() {
			var btn       = jQuery(this);
			var btnIdx    = parseInt(btn.attr('data-btn'), 10);
			var slotIndex = row * 9 + btnIdx;
			var info      = ShortCut.getSlotInfo(slotIndex);

			btn.find('.skill-hotkey').text('F' + (btnIdx + 1));

			if (info) {
				btn.addClass('has-skill');
				btn.attr('title', info.name || '');
				btn.find('.skill-icon').css('backgroundImage', info.backgroundImage || 'none');
				btn.find('.skill-count').text(info.count || '');
			}
			else {
				btn.removeClass('has-skill');
				btn.attr('title', '');
				btn.find('.skill-icon').css('backgroundImage', 'none');
				btn.find('.skill-count').text('');
			}
		});
	}


	/**
	 * Find the nearest living monster to the player
	 *
	 * @return {Entity|null}
	 */
	function findNearestMonster()
	{
		if (!Session.Entity) {
			return null;
		}

		var px = Session.Entity.position[0];
		var py = Session.Entity.position[1];
		var nearest = null;
		var minDistSq = Infinity;

		EntityManager.forEach(function(entity) {
			if (!entity || entity === Session.Entity) {
				return;
			}
			if (entity.objecttype !== Entity.TYPE_MOB) {
				return;
			}
			if (entity.action === entity.ACTION.DIE || entity.remove_tick !== 0) {
				return;
			}

			var dx = entity.position[0] - px;
			var dy = entity.position[1] - py;
			var distSq = dx * dx + dy * dy;

			if (distSq < minDistSq) {
				minDistSq = distSq;
				nearest   = entity;
			}
		});

		return nearest;
	}


	/**
	 * Lock onto and attack the nearest monster
	 */
	function attackNearestMonster()
	{
		var mob = findNearestMonster();
		if (!mob) {
			return;
		}

		var prevFocus = EntityManager.getFocusEntity();
		if (prevFocus && prevFocus !== mob) {
			prevFocus.onFocusEnd();
		}

		EntityManager.setFocusEntity(mob);
		mob.onFocus();
	}


	/**
	 * Find the nearest dropped item to the player
	 *
	 * @return {Entity|null}
	 */
	function findNearestItem()
	{
		if (!Session.Entity) {
			return null;
		}

		var px = Session.Entity.position[0];
		var py = Session.Entity.position[1];
		var nearest = null;
		var minDistSq = Infinity;

		EntityManager.forEach(function(entity) {
			if (!entity || entity.objecttype !== Entity.TYPE_ITEM || entity.remove_tick !== 0) {
				return;
			}

			var dx = entity.position[0] - px;
			var dy = entity.position[1] - py;
			var distSq = dx * dx + dy * dy;

			if (distSq < minDistSq) {
				minDistSq = distSq;
				nearest   = entity;
			}
		});

		return nearest;
	}


	/**
	 * Pick up the nearest dropped item (walking to it if out of reach)
	 */
	function pickupNearestItem()
	{
		var item = findNearestItem();
		if (!item || !Session.Entity) {
			return;
		}

		var pkt   = new PACKET.CZ.ITEM_PICKUP();
		pkt.ITAID = item.GID;

		var dx = item.position[0] - Session.Entity.position[0];
		var dy = item.position[1] - Session.Entity.position[1];

		if (Math.sqrt(dx * dx + dy * dy) > 2) {
			Session.moveAction = pkt;

			var movePkt     = new PACKET.CZ.REQUEST_MOVE();
			movePkt.dest[0] = Math.round(item.position[0]);
			movePkt.dest[1] = Math.round(item.position[1]);
			Network.sendPacket(movePkt);
			return;
		}

		Network.sendPacket(pkt);
		Session.Entity.lookTo(item.position[0], item.position[1]);
	}


	/**
	 * Execute the shortcut mapped to a quick skill button
	 * and auto-target the nearest monster if the skill requires a target
	 *
	 * @param {number} btnIdx 0..5
	 */
	function triggerSkillButton( btnIdx )
	{
		var now = Date.now();
		if (now - _lastSkillTick < GLOBAL_COOLDOWN) {
			return;
		}
		_lastSkillTick = now;

		if (MobileControls.ui) {
			var skillBtns = MobileControls.ui.find('.skill-btn[data-btn]');
			skillBtns.addClass('on-cooldown');
			if (_cooldownTimer > -1) {
				Events.clearTimeout(_cooldownTimer);
			}
			_cooldownTimer = Events.setTimeout(function() {
				_cooldownTimer = -1;
				if (MobileControls.ui) {
					MobileControls.ui.find('.skill-btn[data-btn]').removeClass('on-cooldown');
				}
			}, GLOBAL_COOLDOWN);
		}

		var row       = _preferences.row || 0;
		var slotIndex = row * 9 + btnIdx;

		ShortCut.onShortCut({ cmd: 'EXECUTE' + slotIndex });

		// If the skill opened target selection, auto-target the nearest monster (or self for buffs)
		if (SkillTargetSelection.__active) {
			var target = findNearestMonster();
			SkillTargetSelection.autoTarget(target, Session.Entity);
		}
	}


	/**
	 * Start joystick tracking at a screen point
	 */
	function startJoystick( clientX, clientY )
	{
		var base = MobileControls.ui.find('.joystick-base')[0];
		if (!base) {
			return;
		}

		var rect = base.getBoundingClientRect();
		_joyCenterX   = rect.left + rect.width  / 2;
		_joyCenterY   = rect.top  + rect.height / 2;
		_joyMaxRadius = Math.max(28, rect.width / 2 - 18);
		_joyActive    = true;

		MobileControls.ui.find('.joystick-zone').addClass('active');
		updateJoystickPosition(clientX, clientY);
		scheduleWalk(true);
	}


	/**
	 * Update joystick knob & normalized vector
	 */
	function updateJoystickPosition( clientX, clientY )
	{
		var dx   = clientX - _joyCenterX;
		var dy   = clientY - _joyCenterY;
		var dist = Math.sqrt(dx * dx + dy * dy);

		if (dist > _joyMaxRadius) {
			dx = (dx / dist) * _joyMaxRadius;
			dy = (dy / dist) * _joyMaxRadius;
		}

		_joyVecX = dx / _joyMaxRadius;
		_joyVecY = dy / _joyMaxRadius;

		MobileControls.ui.find('.joystick-knob').css(
			'transform',
			'translate3d(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px, 0)'
		);
	}


	/**
	 * Reset joystick to center and stop walking loop
	 */
	function stopJoystick()
	{
		_joyActive  = false;
		_joyTouchId = null;
		_joyVecX    = 0;
		_joyVecY    = 0;

		if (_walkTimer > -1) {
			Events.clearTimeout(_walkTimer);
			_walkTimer = -1;
		}

		if (MobileControls.ui) {
			MobileControls.ui.find('.joystick-zone').removeClass('active');
			MobileControls.ui.find('.joystick-knob').css('transform', 'translate3d(0, 0, 0)');
		}
	}


	/**
	 * Touch handlers for joystick
	 */
	function onJoyTouchStart(event)
	{
		event.preventDefault();
		event.stopPropagation();

		if (_joyActive) {
			return;
		}

		var touch = event.originalEvent.changedTouches[0];
		if (!touch) {
			return;
		}

		_joyTouchId = touch.identifier;
		startJoystick(touch.clientX, touch.clientY);
	}

	function onJoyTouchMove(event)
	{
		if (!_joyActive || _joyTouchId === null) {
			return;
		}

		var touches = event.originalEvent.changedTouches;
		for (var i = 0; i < touches.length; ++i) {
			if (touches[i].identifier === _joyTouchId) {
				event.preventDefault();
				updateJoystickPosition(touches[i].clientX, touches[i].clientY);
				break;
			}
		}
	}

	function onJoyTouchEnd(event)
	{
		if (!_joyActive || _joyTouchId === null) {
			return;
		}

		var touches = event.originalEvent.changedTouches;
		for (var i = 0; i < touches.length; ++i) {
			if (touches[i].identifier === _joyTouchId) {
				stopJoystick();
				break;
			}
		}
	}


	/**
	 * Mouse fallback handlers for joystick
	 */
	function onJoyMouseDown(event)
	{
		if (event.which !== 1) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		startJoystick(event.clientX, event.clientY);
	}

	function onJoyMouseMove(event)
	{
		if (!_joyActive || _joyTouchId !== null) {
			return;
		}
		updateJoystickPosition(event.clientX, event.clientY);
	}

	function onJoyMouseUp()
	{
		if (!_joyActive || _joyTouchId !== null) {
			return;
		}
		stopJoystick();
	}


	/**
	 * Check if user is currently typing into a text input (e.g. ChatBox)
	 */
	function isTypingTarget(event)
	{
		var el = event && event.target ? event.target : document.activeElement;
		if (!el) {
			return false;
		}
		var tag = (el.tagName || '').toLowerCase();
		return tag === 'input' || tag === 'textarea' || tag === 'select' || !!el.isContentEditable;
	}


	/**
	 * Map key code to 'w' | 'a' | 's' | 'd'
	 */
	function getWASDKey(event)
	{
		switch (event.which || event.keyCode) {
			case 87: return 'w';
			case 65: return 'a';
			case 83: return 's';
			case 68: return 'd';
		}
		return null;
	}


	/**
	 * WASD keyboard movement when PAD is enabled
	 */
	function onWASDKeyDown(event)
	{
		if (!_preferences.visible || !MobileControls.__active) {
			return;
		}
		if (event.ctrlKey || event.altKey || event.metaKey || isTypingTarget(event)) {
			return;
		}

		var key = getWASDKey(event);
		if (!key) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		if (!_wasdKeys[key]) {
			_wasdKeys[key] = true;
			updateWASDVector(true);
		}
	}

	function onWASDKeyUp(event)
	{
		var key = getWASDKey(event);
		if (!key || !_wasdKeys[key]) {
			return;
		}

		_wasdKeys[key] = false;
		updateWASDVector(false);
	}

	function updateWASDVector( triggerImmediate )
	{
		var dx = (_wasdKeys.d ? 1 : 0) - (_wasdKeys.a ? 1 : 0);
		var dy = (_wasdKeys.s ? 1 : 0) - (_wasdKeys.w ? 1 : 0);

		if (dx === 0 && dy === 0) {
			stopWASD();
			return;
		}

		var len = Math.sqrt(dx * dx + dy * dy);
		_wasdActive = true;

		if (!_joyActive) {
			_joyVecX = dx / len;
			_joyVecY = dy / len;

			if (MobileControls.ui) {
				MobileControls.ui.find('.joystick-zone').addClass('active');
				MobileControls.ui.find('.joystick-knob').css(
					'transform',
					'translate3d(' + (_joyVecX * _joyMaxRadius).toFixed(1) + 'px, ' + (_joyVecY * _joyMaxRadius).toFixed(1) + 'px, 0)'
				);
			}
		}

		scheduleWalk(triggerImmediate);
	}

	function stopWASD()
	{
		_wasdKeys.w = false;
		_wasdKeys.a = false;
		_wasdKeys.s = false;
		_wasdKeys.d = false;

		if (!_wasdActive) {
			return;
		}

		_wasdActive = false;

		if (!_joyActive) {
			_joyVecX = 0;
			_joyVecY = 0;

			if (_walkTimer > -1) {
				Events.clearTimeout(_walkTimer);
				_walkTimer = -1;
			}

			if (MobileControls.ui) {
				MobileControls.ui.find('.joystick-zone').removeClass('active');
				MobileControls.ui.find('.joystick-knob').css('transform', 'translate3d(0, 0, 0)');
			}
		}
	}


	/**
	 * Walk loop driven by joystick or WASD vector
	 */
	function scheduleWalk( immediate )
	{
		if (!_joyActive && !_wasdActive) {
			return;
		}

		if (immediate) {
			processJoystickWalk();
		}

		if (_walkTimer > -1) {
			Events.clearTimeout(_walkTimer);
		}
		_walkTimer = Events.setTimeout(function() {
			_walkTimer = -1;
			processJoystickWalk();
			if (_joyActive || _wasdActive) {
				scheduleWalk(false);
			}
		}, WALK_INTERVAL);
	}


	/**
	 * Convert joystick (dx, dy) into camera-relative RO map cell movement
	 */
	function processJoystickWalk()
	{
		if ((!_joyActive && !_wasdActive) || !Session.Entity) {
			return;
		}

		var mag = Math.sqrt(_joyVecX * _joyVecX + _joyVecY * _joyVecY);
		if (mag < DEADZONE) {
			return;
		}

		if (_lastWalkTick + 350 > Renderer.tick) {
			return;
		}

		// Normalize direction
		var nx = _joyVecX / mag;
		var ny = _joyVecY / mag;

		// Rotate screen vector by Camera yaw (Camera.angle[1]) into map cell coordinates
		// Screen Y is inverted relative to RO map +Y (north / up on screen)
		var rad = (Camera.angle[1] || 0) * Math.PI / 180;
		var cos = Math.cos(rad);
		var sin = Math.sin(rad);

		var wx = nx * cos + ny * sin;
		var wy = nx * sin - ny * cos;

		var posX = Session.Entity.position[0];
		var posY = Session.Entity.position[1];

		// If sitting, just turn to face the joystick direction
		if (Session.Entity.action === Session.Entity.ACTION.SIT) {
			Session.Entity.lookTo(posX + wx * 2, posY + wy * 2);
			var dirPkt     = new PACKET.CZ.CHANGE_DIRECTION();
			dirPkt.headDir = Session.Entity.headDir;
			dirPkt.dir     = Session.Entity.direction;
			Network.sendPacket(dirPkt);
			_lastWalkTick = +Renderer.tick;
			return;
		}

		// Find furthest walkable cell along the joystick direction (3 -> 2 -> 1 cells)
		var destX = Math.round(posX);
		var destY = Math.round(posY);
		var found = false;

		for (var step = WALK_STEP_CELLS; step >= 1; --step) {
			var tx = Math.round(posX + wx * step);
			var ty = Math.round(posY + wy * step);

			if (tx === Math.round(posX) && ty === Math.round(posY)) {
				continue;
			}

			if (Altitude.getCellType(tx, ty) & Altitude.TYPE.WALKABLE) {
				destX = tx;
				destY = ty;
				found = true;
				break;
			}
		}

		if (!found) {
			destX = Math.round(posX + wx);
			destY = Math.round(posY + wy);
		}

		if (destX !== Math.round(posX) || destY !== Math.round(posY)) {
			var pkt     = new PACKET.CZ.REQUEST_MOVE();
			pkt.dest[0] = destX;
			pkt.dest[1] = destY;
			Network.sendPacket(pkt);
			_lastWalkTick = +Renderer.tick;
		}
	}


	/**
	 * Create component and export it
	 */
	return UIManager.addComponent(MobileControls);
});

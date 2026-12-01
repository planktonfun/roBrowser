/**
 * Renderer/Renderer.js
 *
 * Rendering sprite in 2D or 3D context
 *
 * This file is part of ROBrowser, Ragnarok Online in the Web Browser (http://www.robrowser.com/).
 *
 * @author Vincent Thibault
 */
define(function( require )
{
	'use strict';


	/**
	 * Load dependencies
	 */
	var WebGL         = require('Utils/WebGL');
	var jQuery        = require('Utils/jquery');
	var glMatrix      = require('Utils/gl-matrix');
	var Configs       = require('Core/Configs');
	var Events        = require('Core/Events');
	var Background    = require('UI/Background');
	var Cursor        = require('UI/CursorManager');
	var Mouse         = require('Controls/MouseEventHandler');
	var Camera        = require('Renderer/Camera');
	var mat4          = glMatrix.mat4;
	var getModule     = require;


	/**
	 * Renderer Namespace
	 */
	var Renderer = {};


	/**
	 * @var {HTML5 canvas}
	 */
	Renderer.canvas = document.createElement('canvas');


	/**
	 * @var {WebGLContext}
	 */
	Renderer.gl     = null;


	/**
	 * @var {integer} screen width
	 */
	Renderer.width = 0;


	/**
	 * @var {integer} screen height
	 */
	Renderer.height = 0;


	/**
	 * @var {boolean} is in portrait mode (height > width or forced)
	 */
	Renderer.isPortrait = false;


	/**
	 * @var {boolean} force portrait viewport even on landscape screens
	 */
	Renderer.forcePortrait = false;


	/**
	 * Toggle forced portrait mode and resize immediately
	 *
	 * @param {boolean} enabled
	 */
	Renderer.setPortraitMode = function setPortraitMode( enabled )
	{
		this.forcePortrait = !!enabled;
		this.resize();
	};


	/**
	 * @var {integer} store the last time the windows was resize (to avoid to resize the context on each 16ms)
	 */
	Renderer.resizeTimeOut = 0;


	/**
	 * @var {integer} game tick
	 */
	Renderer.tick = 0;


	/**
	 * @var {function[]} callbacks to execute
	 */
	Renderer.renderCallbacks = [];


	/**
	 * Shime for requestAnimationFrame
	 */
	var _requestAnimationFrame =
		window.requestAnimationFrame        ||
		window.webkitRequestAnimationFrame  ||
		window.mozRequestAnimationFrame     ||
		window.oRequestAnimationFrame       ||
		window.msRequestAnimationFrame      ||
		function(callback){
			window.setTimeout( callback, 1000/60 );
		}
	;


	/**
	 * Initialize renderer
	 */
	Renderer.init = function init( param )
	{
		if (!this.gl) {
			// Ensure mobile viewport meta tag exists for proper portrait sizing
			if (document.head && !document.querySelector('meta[name="viewport"]')) {
				var meta = document.createElement('meta');
				meta.name = 'viewport';
				meta.content = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no';
				document.head.appendChild(meta);
			}

			this.canvas.style.position = 'absolute';
			this.canvas.style.top      = '0px';
			this.canvas.style.left     = '0px';
			this.canvas.style.zIndex   =  0;

			this.gl = WebGL.getContext( this.canvas, param );

			jQuery(window)
				.resize(this.onResize.bind(this))
				.on('orientationchange', this.onResize.bind(this))
				.on('contextmenu',function(){
					return false;
				});

			this.render(null);
			this.resize();
		}

		var gl = this.gl;

		gl.clearDepth( 1.0 );
		gl.enable( gl.DEPTH_TEST );
		gl.depthFunc( gl.LEQUAL );
	
		gl.enable( gl.BLEND );
		gl.blendFunc( gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA );
	};


	/**
	 * Show renderer
	 */
	Renderer.show = function show(){
		if (!this.canvas.parentNode) {
			document.body.appendChild(this.canvas);
		}
		if (document.body) {
			document.body.classList.toggle('portrait-mode', this.isPortrait);
			document.body.classList.toggle('landscape-mode', !this.isPortrait);
		}
	};


	/**
	 * Remove renderer
	 */
	Renderer.remove = function remove(){
		if (this.canvas.parentNode) {
			document.body.removeChild(this.canvas);
		}
	};


	/**
	 * Get back WebGL Context
	 */
	Renderer.getContext = function getContext()
	{
		return this.gl;
	};


	/**
	 * Ask for resizing the window, avoid flooding the function (can flood the context), wait for 500ms each time
	 */
	Renderer.onResize = function onResize()
	{
		Events.clearTimeout( this.resizeTimeOut );
		this.resizeTimeOut = Events.setTimeout( this.resize.bind(this), 500 );
	};


	/**
	 * Resizing window
	 */
	Renderer.resize = function resize()
	{
		var winWidth, winHeight, width, height, offsetLeft, quality, aspect, fov;

		winWidth  = window.innerWidth  || (document.body && document.body.offsetWidth)  || 800;
		winHeight = window.innerHeight || (document.body && document.body.offsetHeight) || 600;

		this.isPortrait = this.forcePortrait || (winHeight > winWidth);

		if (this.forcePortrait && winWidth > winHeight) {
			width      = Math.min(winWidth, Math.max(360, Math.round(winHeight * 9 / 16)));
			height     = winHeight;
			offsetLeft = Math.floor((winWidth - width) / 2);
		}
		else {
			width      = winWidth;
			height     = winHeight;
			offsetLeft = 0;
		}

		Mouse.screen.width  = this.width  = width;
		Mouse.screen.height = this.height = height;

		if (document.body) {
			document.body.classList.toggle('portrait-mode', this.isPortrait);
			document.body.classList.toggle('landscape-mode', !this.isPortrait);
		}
		if (document.documentElement) {
			var pScale = this.isPortrait ? Math.min(1, Math.max(0.45, (this.width - 12) / 600)) : 1;
			document.documentElement.style.setProperty('--portrait-scale', pScale.toFixed(4));
		}

		quality = Configs.get('quality', 100) / 100;
		width  *= quality;
		height *= quality;

		this.canvas.width         = width;
		this.canvas.height        = height;
		this.canvas.style.width   = this.width + 'px';
		this.canvas.style.height  = this.height + 'px';
		this.canvas.style.left    = offsetLeft + 'px';

		this.gl.viewport( 0, 0, width, height );

		aspect = width / height;
		fov    = aspect < 1.0 ? Math.min(26.0, 15.0 / Math.sqrt(aspect)) : 15.0;
		mat4.perspective( fov, aspect, 1, 1000, Camera.projection );

		Background.resize( this.width, this.height );

		/*
		* Note about this hack:
		 * require.js parse function and search for "require()" string.
		 * Once done, it get the files to use as dependencies for this function and
		 * load them before executing the function.
		 *
		 * As UI/UIManager was loaded as dependencies before Renderer/Renderer
		 * and in the file UI/UIManager, there were a dependencies for Renderer/Renderer,
		 * we just cause a big circular dependencies resulting as having Renderer variable as null in
		 * UI/UIManager.
		 */
		getModule('UI/UIManager').fixResizeOverflow( this.width, this.height );
		jQuery(window).trigger('ro:resize', [this.width, this.height, this.isPortrait]);
	};


	/**
	 * @var {boolean} Rendering ?
	 */
	Renderer.rendering = false;


	/**
	 * Rendering scene
	 */
	Renderer._render = function render()
	{
		_requestAnimationFrame( this._render.bind(this), this.canvas );

		// Execute events
		Events.process( this.tick );

		this.tick = Date.now();
		var i, count;

		for (i = 0, count = this.renderCallbacks.length; i < count; ++i) {
			this.renderCallbacks[i]( this.tick, this.gl );
		}

		Cursor.render( this.tick );
	};


	/**
	 * Start rendering
	 */
	Renderer.render = function renderCallback( fn )
	{
		if (fn) {
			this.renderCallbacks.push(fn);
		}

		if (!this.rendering) {
			this.rendering = true;
			this._render();
		}
	};


	/**
	 * Stop rendering
	 */
	Renderer.stop = function stop( fn )
	{
		// No callback specified, remove all
		if (!arguments.length) {
			this.renderCallbacks.length = 0;
			return;
		}

		var pos = this.renderCallbacks.indexOf(fn);
		if (pos > -1) {
			this.renderCallbacks.splice( pos, 1 );
		}
	};


	/**
	 * Export
	 */
	return Renderer;
});
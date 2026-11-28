/**
 * App/MapViewer.js
 *
 * Start a hacked map-viewer
 *
 * This file is part of ROBrowser, Ragnarok Online in the Web Browser (http://www.robrowser.com/).
 *
 * @author Vincent Thibault
 */

// Errors Handler (hack)
require.onError = function (err) {
	'use strict';

	if (require.defined('UI/Components/Error/Error')) {
		require('UI/Components/Error/Error').addTrace(err);
		return;
	}

	require(['UI/Components/Error/Error'], function( Errors ){
		Errors.addTrace(err);
	});
};


require({
	baseUrl: './src/',
	paths: {
		text:   'Vendors/text.require',
		jquery: 'Vendors/jquery-1.9.1'
	}
},
	['Utils/Queue',
	 'Core/Configs', 'Core/Client', 'Core/Thread',
	 'Audio/BGM',
	 'Engine/SessionStorage',
	 'Renderer/Renderer', 'Renderer/MapRenderer', 'Renderer/Camera', 'Renderer/Map/Altitude', 'Renderer/Entity/Entity', 'Renderer/EntityManager',
	 'Controls/MouseEventHandler', 'Controls/MapControl',
	 'UI/Components/Intro/Intro'],

function(
	Queue,
	Configs, Client, Thread,
	BGM,
	Session,
	Renderer, MapRenderer, Camera, Altitude, Entity, EntityManager,
	Mouse, MapControl,
	Intro
) {
	'use strict';


	/**
	 * MapViewer namespace
	 */
	var MapViewer = {};


	/**
	 * @var {object} Entity to target
	 */
	MapViewer.spot = Session.Entity = new Entity();

	MapViewer.monsters = [];
	MapViewer.monsterTypes = [
		{ job: 1002, name: 'Poring' },
		{ job: 1007, name: 'Fabre' },
		{ job: 1113, name: 'Drops' }
	];
	MapViewer.monsterRespawns = [];
	MapViewer.target = null;
	MapViewer.hp = 100;
	MapViewer.kills = 0;
	MapViewer.hud = null;
	MapViewer.nextAttack = 0;
	MapViewer.nextMove = 0;


	/**
	 * @var {HTMLElement} <select>
	 */
	MapViewer.dropDown = null;


	/**
	 * Initialize MapViewer
	 */
	MapViewer.init = function Init()
	{
		// Increase max intersection test (because of the max zoom)
		Altitude.MAX_INTERSECT_COUNT = 500;

		var ready     = false;
		var maptoload = '';
		var q         = new Queue();

		// Resources sharing
		if (Configs.get('API')) {
			q.add(function(){
				function onAPIMessage( event ) {
					if (typeof event.data !== 'object') {
						return;
					}

					switch (event.data.type) {
						case 'init':
							BGM.setAvailableExtensions(['mp3']);
							Thread.delegate( event.source, event.origin );
							Thread.init();
							Renderer.init();
							q._next();
							break;

						case 'load':
							MapRenderer.currentMap = '';

							if (ready) {
								MapRenderer.setMap(event.data.data.replace('data/',''));
							}
							else {
								maptoload = event.data.data.replace('data/','');
							}
							if (MapViewer.dropDown && MapViewer.dropDown.parentNode) {
								document.body.removeChild( MapViewer.dropDown );
							}
							event.stopPropagation();
							break;

						case 'stop':
							var gl = Renderer.getContext();
							MapRenderer.free();
							Renderer.stop();
							gl.clear( gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT );
							event.stopPropagation();
							break;
					}
				}

				window.addEventListener('message', onAPIMessage, false);
			});
		}

		// Normal access
		else {
			// Waiting for the Thread to be ready
			q.add(function(){
				BGM.setAvailableExtensions(['mp3']);
				Thread.hook('THREAD_READY', q.next );
				Thread.init();
			});
	
			// Initialize renderer
			q.add(function(){
				Renderer.init();
				q._next();
			});
	
			// Start Intro, wait the user to add files
			q.add(function(){
				Intro.onFilesSubmit = function( files ) {
					Client.onFilesLoaded = q.next;
					Client.init( files );
				};
				Intro.append();
			});
		}


		// Start the MapViewer instance
		q.add(function(){
			Intro.remove();

			MapRenderer.onLoad = MapViewer.onLoad;
			MapControl.init();
			MapControl.onRequestWalk = MapViewer.onMouseDown;

			// Direct access from API
			if (Configs.get('API')) {
				ready     = true;
				maptoload = maptoload || location.hash.substr(1).replace('data/','');
				MapRenderer.setMap( maptoload );
				return;
			}

			MapRenderer.setMap('guild_vs4.rsw');

			// Initialize dropdown
			Client.search(/data\\([^\0]+\.rsw)/gi, function( mapList ) {
				var i, count;

				mapList.sort();

				MapViewer.dropDown = document.createElement('select');
				MapViewer.dropDown.style.zIndex   = 50;
				MapViewer.dropDown.style.position = 'relative';

				for (i = 0, count = mapList.length; i < count; ++i) {
					mapList[i] = mapList[i].substr(5); // Remove 'data\\' part
					MapViewer.dropDown.add( new Option( mapList[i], mapList[i]), null );
				}

				MapViewer.dropDown.onchange = function OnChange() {
					MapRenderer.setMap( this.value );
					document.body.removeChild( MapViewer.dropDown );
				};
			});
		});

		// Start queue system
		q.run();
	};


	/**
	 * Once map is ready to render
	 */
	MapViewer.onLoad = function()
	{
		BGM.stop();

		if (!Configs.get('API')) {
			document.body.appendChild( MapViewer.dropDown );
		}

		MapViewer.spot.set({
			sex:  0,
			job:  0,
			head: 2,
			name: 'Map Viewer'
		});
		MapViewer.spot.position[0] = Altitude.width  >> 1;
		MapViewer.spot.position[1] = Altitude.height >> 1;
		MapViewer.spot.position[2] = Altitude.getCellHeight( MapViewer.spot.position[0], MapViewer.spot.position[1] );
		MapViewer.spot.display.load = MapViewer.spot.display.TYPE.COMPLETE;
		EntityManager.add( MapViewer.spot );
		MapViewer.hp = 100;
		MapViewer.kills = 0;
		MapViewer.target = null;
		MapViewer.nextAttack = 0;
		MapViewer.nextMove = 0;
		MapViewer.ensureHud();
		MapViewer.addMonsters();

		Camera.setTarget( MapViewer.spot );
		Camera.init();

		Camera.altitudeTo = -200;
		Camera.zoomFinal  =  200;

		Renderer.stop( MapViewer.updateGameplay );
		Renderer.render( MapViewer.updateGameplay );
	};

	MapViewer.addMonsters = function addMonsters()
	{
		var offsets = [
			[ 1,  0],
			[ 0,  1],
			[-1,  0],
			[ 0, -1]
		];
		var i, j, position;

		MapViewer.monsters.length = 0;
		MapViewer.monsterRespawns.length = 0;

		for (i = 0; i < MapViewer.monsterTypes.length; ++i) {
			for (j = 0; j < offsets.length; ++j) {
				position = findWalkableCell(
					MapViewer.spot.position[0] + offsets[j][0],
					MapViewer.spot.position[1] + offsets[j][1]
				);

				if (position) {
					break;
				}
			}

			if (!position) {
				continue;
			}

			MapViewer.monsters[i] = createMonster(i, position);
			MapViewer.monsterRespawns[i] = 0;
		}
	};

	MapViewer.ensureHud = function ensureHud()
	{
		if (!MapViewer.hud) {
			MapViewer.hud = document.createElement('div');
			MapViewer.hud.style.position = 'fixed';
			MapViewer.hud.style.top = '12px';
			MapViewer.hud.style.right = '12px';
			MapViewer.hud.style.zIndex = 100;
			MapViewer.hud.style.padding = '10px 12px';
			MapViewer.hud.style.background = 'rgba(0, 0, 0, 0.75)';
			MapViewer.hud.style.color = 'white';
			MapViewer.hud.style.font = '14px Arial, sans-serif';
			MapViewer.hud.style.pointerEvents = 'none';
			document.body.appendChild(MapViewer.hud);
		}

		MapViewer.updateHud();
	};

	MapViewer.updateHud = function updateHud()
	{
		var target = MapViewer.target;
		MapViewer.hud.textContent = 'HP ' + MapViewer.hp + '/100  |  Defeated ' + MapViewer.kills +
			(target ? '  |  ' + target.display.name + ' ' + target.hp + '/' + target.maxHP + ' HP' : '') +
			' - Click a monster to attack; click the ground to move.';
	};

	MapViewer.updateGameplay = function updateGameplay(tick)
	{
		var i, monster, distance, position;

		for (i = 0; i < MapViewer.monsterTypes.length; ++i) {
			monster = MapViewer.monsters[i];

			if (!monster) {
				if (MapViewer.monsterRespawns[i] && tick >= MapViewer.monsterRespawns[i]) {
					position = findWalkableCell(
						MapViewer.spot.position[0],
						MapViewer.spot.position[1]
					);

					if (position) {
						MapViewer.monsters[i] = createMonster(i, position);
						MapViewer.monsterRespawns[i] = 0;
					}
				}
				continue;
			}

			distance = getDistance(monster.position, MapViewer.spot.position);
			if (MapViewer.hp > 0 && distance <= 1.5 && tick >= monster.nextAttack) {
				MapViewer.hp = Math.max(0, MapViewer.hp - 8);
				monster.nextAttack = tick + 1200;
			}

			if (MapViewer.hp > 0 && distance <= 8 && distance > 1.5 &&
			    monster.action !== monster.ACTION.WALK && tick >= monster.nextMove) {
				monster.walkTo(
					monster.position[0],
					monster.position[1],
					MapViewer.spot.position[0],
					MapViewer.spot.position[1]
				);
				monster.nextMove = tick + 1000;
			}

			if (MapViewer.target === monster && MapViewer.hp > 0) {
				if (distance <= 1.5 && tick >= MapViewer.nextAttack) {
					monster.hp = Math.max(0, monster.hp - 20);
					monster.life.hp = monster.hp;
					monster.life.update();
					MapViewer.nextAttack = tick + 700;

					if (!monster.hp) {
						EntityManager.remove(monster.GID);
						MapViewer.monsters[i] = null;
						MapViewer.monsterRespawns[i] = tick + 4000;
						MapViewer.target = null;
						MapViewer.kills++;
					}
				}
				else if (distance > 1.5 && MapViewer.spot.action !== MapViewer.spot.ACTION.WALK &&
				         tick >= MapViewer.nextMove) {
					MapViewer.spot.walkTo(
						MapViewer.spot.position[0],
						MapViewer.spot.position[1],
						monster.position[0],
						monster.position[1]
					);
					MapViewer.nextMove = tick + 1000;
				}
			}
		}

		MapViewer.updateHud();
	};


	function findWalkableCell( x, y )
	{
		var radius, dx, dy, cellX, cellY, i;

		for (radius = 0; radius <= 3; ++radius) {
			for (dy = -radius; dy <= radius; ++dy) {
				for (dx = -radius; dx <= radius; ++dx) {
					if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) {
						continue;
					}

					cellX = Math.floor(x) + dx;
					cellY = Math.floor(y) + dy;

					if (cellX < 0 || cellX >= Altitude.width ||
					    cellY < 0 || cellY >= Altitude.height ||
					    !(Altitude.getCellType(cellX, cellY) & Altitude.TYPE.WALKABLE)) {
						continue;
					}

					if (cellX === Math.round(MapViewer.spot.position[0]) &&
					    cellY === Math.round(MapViewer.spot.position[1])) {
						continue;
					}

					for (i = 0; i < MapViewer.monsters.length; ++i) {
						if (MapViewer.monsters[i] &&
						    cellX === Math.round(MapViewer.monsters[i].position[0]) &&
						    cellY === Math.round(MapViewer.monsters[i].position[1])) {
							break;
						}
					}

					if (i === MapViewer.monsters.length) {
						return [cellX, cellY];
					}
				}
			}
		}

		return null;
	}

	function createMonster( index, position )
	{
		var type = MapViewer.monsterTypes[index];
		var entity = new Entity();
		entity.set({
			GID:    9000000 + index,
			sex:    0,
			job:    type.job,
			name:   type.name,
			PosDir: [position[0], position[1], 0]
		});
		entity.display.load = entity.display.TYPE.COMPLETE;
		entity.hp = 60;
		entity.maxHP = 60;
		entity.nextAttack = Renderer.tick + 2000;
		entity.nextMove = Renderer.tick;
		entity.life.hp = entity.hp;
		entity.life.hp_max = entity.maxHP;
		entity.life.update();
		entity.onMouseDown = function onMouseDown(){
			MapViewer.target = this;
			MapViewer.nextAttack = Renderer.tick;
			MapViewer.nextMove = Renderer.tick;
			return true;
		};
		entity.onFocus = function onFocus(){ return true; };
		entity.onFocusEnd = function onFocusEnd(){
			this.display.display = false;
			this.display.remove();
		};

		EntityManager.add(entity);
		return entity;
	}

	function getDistance( a, b )
	{
		var x = a[0] - b[0];
		var y = a[1] - b[1];
		return Math.sqrt(x*x + y*y);
	}


	/**
	 * Overwrite Map Engine mouse down
	 */
	MapViewer.onMouseDown = function OnMouseDown()
	{
		if (Mouse.world.x > -1 && Mouse.world.y > -1) {
			MapViewer.target = null;
			if (!MapViewer.hp) {
				MapViewer.hp = 100;
			}
			MapViewer.spot.walkTo(
				MapViewer.spot.position[0],
				MapViewer.spot.position[1],
				Mouse.world.x,
				Mouse.world.y
			);
		}
	};


	/**
	 * Starting map-viewer
	 */
	MapViewer.init();
});
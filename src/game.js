// ═══════════════════════════════════════════════════════════════
// Game: modes, waves, scoring, player control, targeting, cameras
// ═══════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { AIRCRAFT, ENEMY_POOL, ENEMY_EARLY, ALLY_POOL, DIFFICULTY, WEAPONS, hasEjectionSeat } from './config.js';
import { Aircraft } from './aircraft.js';
import { Pilot, steerToward } from './ai.js';
import { Weapons } from './weapons.js';
import { CLASSES, CLASS, storeFor, armAircraft, carries, canEngage, brevity, seekerLabel } from './stores.js';
import { emitterOf } from './ew.js';
import { GroundForces } from './ground.js';
import { Wreckage } from './damage.js';
import { Naval } from './naval.js';
import { PilotOnFoot, spawnFallingBody, isEnemySeat, hitEnemySeat, shredEnemyCanopy, seatCanopyUp, seatCanopyCenter } from './pilot.js';
import { Autopilot, CamHold, runwayApproach, GLIDE_SLOPE } from './autopilot.js';
import { refSpeeds } from './aircraft.js';
import { MISSIONS } from './missions.js';
import { RingCourse } from './rings.js';
import { GroundStart } from './groundstart.js';
import { HEIST_JET } from './heist.js';
import { updateCharacters } from './character.js';
import { AIR_TARGETS, AIR } from './softtargets.js';
import { Infantry, GARRISONS } from './infantry.js';
import { Ordnance } from './ordnance.js';
import { readStick, rampAxis, expo, STICK_EXPO } from './input.js';
import { clamp, damp, lerp, rand, pick, formatTime, G } from './util.js';
import { BASES, RUNWAY, terrainHeight, isOnRunway, baseToWorld } from './world.js';
import { craterAdj } from './craters.js';
import { War } from './war.js';
import { SYSTEMS } from './systems.js';
import { WATER, waterHeight } from './water.js';
import { spawnWater, findSeaplaneBase, buildJetty } from './seaplane.js';

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const NO_MOUSE = Object.freeze({ dx: 0, dy: 0, wheel: 0 }); // (the extra steps of a fast sandbox clock: the mouse moved once)
const _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const AIM_LEAD = 0.2; // mouse-aim: s of flight-path turn to lead the aim point by when a pitch/roll key is released

class Events {
    constructor() { this.map = {}; }
    on(k, fn) { (this.map[k] = this.map[k] || []).push(fn); }
    emit(k, a, b) { (this.map[k] || []).forEach(fn => fn(a, b || {})); }
}

const CAMERA_MODES = ['chase', 'cockpit', 'far', 'cinematic'];
// The weapon slots (stores.js classes): X steps through the ones the jet carries — its type's own weapons on the
// chosen loadout (an F-16's AIM-9X / AIM-120C / Maverick / GBU-12, a Growler's HARMs, an F-14's Phoenixes)
export const SLOTS = CLASSES;
// does this type carry the slot on any loadout (the bunker busters and MOABs: the X-100 only)?
export const slotFits = (spec, slot) => carries(spec, slot.key);
// can this jet use the slot now: it has some, or its loadout has the class (and it's run out)
export const slotAvail = (ac, slot) => !!ac && (ac[slot.ammo] > 0 || !!(ac.stores && ac.stores[slot.key]));
// a slot's weapon on this aircraft ("AIM-9X SIDEWINDER", the X-100's "MK-84X MEGA BOMB")
export const slotName = (x, slot) => (storeFor(x, slot.key) || slot).name;
// the sandbox keeps at least this many of a store (or the loadout's count, if fewer)
const SANDBOX_KEEP = { rkt: 8, bomb: 4, gbu: 2, buster: 1, moab: 2 };
const LOADOUTS = {
    balanced: { label: 'BALANCED' },
    air: { label: 'AIR SUPERIORITY' },
    strike: { label: 'STRIKE' },
};
export const LOADOUT_KEYS = Object.keys(LOADOUTS);
export const LOADOUT_LABELS = LOADOUTS;
// score lost for civilian damage in the combat modes and missions (Free Flight / Sandbox: anything goes)
const COLLATERAL = { building: 50, aircraft: 300 };
const CALLSIGNS = ['VIPER', 'MAVERICK', 'JESTER', 'ICEMAN', 'GHOST', 'REAPER', 'HAWK', 'NOMAD'];
const WINGMEN = ['BOLT', 'SABRE'];

export class Game {
    constructor({ scene, camera, world, effects, audio, input, hud, cockpit, settings }) {
        Object.assign(this, { scene, camera, world, effects, audio, input, hud, cockpit, settings });
        if (effects) effects.game = this; // (splash.js reaches the wake map, the ocean and the audio through it)
        this.events = new Events();
        this.weapons = new Weapons(this);
        this.wreckage = new Wreckage(this);
        this.ground = new GroundForces(this);
        this.naval = new Naval(this);
        this.autopilot = new Autopilot(this);
        this.camHold = new CamHold(); // (flies the jet while a missile camera is up)
        // the war layer and its plug-ins (war.js, systems.js, docs/WAR.md)
        this.war = new War(this);
        this.systems = SYSTEMS.map(([name, S]) => (this[name] = new S(this)));
        this.infantry = new Infantry(this);   // soldiers (infantry.js)
        this.ordnance = new Ordnance(this);   // on-foot weapons in the world: rockets, grenades, dropped weapons (ordnance.js)
        this.pilotMode = null;
        this.lives = 0;
        this.slot = 0;
        this._surf = { h: 0, ship: null, water: false, runway: null, hull: false };
        this.aircraft = [];
        this.player = null;
        this.state = 'menu';
        this.time = 0;
        this.wind = new THREE.Vector3(3, 0, -2);
        this.feed = [];
        this.banner = null;
        this.cameraMode = 'chase';
        this.camQuat = new THREE.Quaternion();
        this.camPos = new THREE.Vector3();
        this.aimDir = new THREE.Vector3(0, 0, -1);
        this.freeLook = { yaw: 0, pitch: 0, t: 0 };
        this.shake = 0;
        this.timeScale = 1;
        this.slowmoT = 0;
        this.seeker = { x: 0, y: 0, visible: false };
        this.basesInfo = BASES.map(b => ({ x: b.x, z: b.z, friendly: b.friendly }));
        this.stick = { pitch: 0, roll: 0, yaw: 0 };
        this.aimPrevVel = new THREE.Vector3();
        this.bindEvents();
        input.on((a) => this.onAction(a));
    }

    // A jet that went into the ground leaves a gouge: longer the shallower it hit, bigger the bigger and faster it was
    crashCrater(ac) {
        const p = ac.pos, s = this.surfaceAt(p.x, p.z, p.y + 5);
        if (s.water || s.ship || s.runway || s.bridge || p.y - s.h > 12) return; // (in the sea, on a deck, into a building...)
        const v = ac.vel, speed = v.length(), hs = Math.hypot(v.x, v.z);
        const steep = speed > 1 ? Math.min(1, Math.abs(v.y) / speed) : 1;
        const k = clamp(speed / 160, 0.45, 1.25), L = ac.spec.length || 15;
        const rb = clamp(L * 0.26, 3.5, 13) * k, ra = rb * (1 + 1.4 * (1 - steep));
        const K = { r: ra, rb, depth: clamp(L * 0.15, 2, 5) * k * (0.7 + 0.3 * steep), rim: 0.75 * k, scorch: 1, reach: 2.8, clods: 12 };
        const at = _v.set(p.x, s.h, p.z);
        if (hs > 1) { at.x += v.x / hs * ra * 0.35; at.z += v.z / hs * ra * 0.35; } // it ploughs on a little
        this.weapons.addCrater(at, K, v);
    }

    // Surface under a point: moving carrier decks, runways, terrain or sea
    surfaceAt(x, z, y = 1e9) {
        const d = this.naval && this.naval.ships.length ? this.naval.deckAt(x, z, y) : null;
        if (d) return d;
        // piers, pontoons and gangways (boats.js): walkable surfaces over the water
        if (this.platforms && this.platforms.length) for (const pl of this.platforms) { const s = pl.at(x, z, y); if (s) return s; }
        // inside an underground complex's tunnels the ground is the tunnel's floor (underground.js)
        const ug = this.underground && this.underground.surfaceAt(x, z, y);
        if (ug) return ug;
        const th = terrainHeight(x, z);
        const r = this._surf;
        const bh = this.world.towns ? this.world.towns.bridgeAt(x, z, y) : null;
        if (bh != null) {
            r.runway = null; r.h = bh; r.water = false; r.ship = null; r.hull = false; r.bridge = true;
            return r;
        }
        r.bridge = false;
        r.runway = isOnRunway(x, z);
        // inside a town the ground is drawn on its graded (smoothed) hillside: stand, drive and land on that
        const towns = this.world.towns;
        // and dug out where something blew a crater in it (craters.js)
        r.h = Math.max(towns && towns.townBase ? towns.townBase(x, z, th) : th, 0) + craterAdj(x, z);
        r.water = th < -0.5 && !r.runway;
        // the sea and lakes: the waves as drawn (water.js), for anything near the surface
        if (r.water && y < WATER.maxCrest + 2) r.h = waterHeight(x, z);
        r.ship = null; r.hull = false;
        return r;
    }

    // (multiplayer: the same rules for everyone, whatever each has in his menu)
    get difficulty() { return (this.mode !== 'multiplayer' && DIFFICULTY[this.settings.difficulty]) || DIFFICULTY.veteran; }
    clockText() { return formatTime(this.missionTime || 0); }

    // ═════════════ Setup ═════════════
    start(opts) {
        AIR.game = this;
        this.cleanup();
        this.lastEjectPress = -9;
        this.autopilot.warnT = -9; this.autopilot.override = 0;
        this.mission = opts.mission ? MISSIONS[opts.mission] : null;
        this.missionId = opts.mission || null;
        this.isDaily = !!opts.daily;
        this.mstate = null;
        this.mode = this.mission ? (this.mission.base === 'custom' ? 'mission' : this.mission.base) : opts.mode;
        this.aircraftId = opts.aircraft;
        this.state = 'playing';
        this.time = 0;
        this.missionTime = 0;
        this.score = 0; this.kills = 0; this.wave = 0; this.combo = 1; this.comboT = 0;
        this.shots = 0; this.hits = 0; this.missilesFired = 0; this.missileHits = 0; this.groundKills = 0;
        this.gloc = 0; this.damageFlash = 0; this.whiteout = 0; this.redout = false;
        this.hitmarkerT = -10; this.killmarkerT = -10;
        this.collateral = 0; this._collateralCall = false; this.bellyT = 0; this.lastDeath = null;
        // nothing carries over from the last sortie: stick ramps, head look, slow-mo, callouts, rearm timers
        this.stick.pitch = this.stick.roll = this.stick.yaw = 0;
        this.freeLook.yaw = this.freeLook.pitch = this.freeLook.t = 0;
        this.timeScale = 1; this.slowmoT = 0; this.shake = 0; this.shocks = []; this.firing = false;
        this._bingo = false; this.rearmT = 0; this._rearmMsg = false; this._rearmDone = false;
        this.missileCamHold = 0; this.prevE = false; this.mouseStick = null;
        this.feed = [];
        this.banner = null;
        this.waveBreak = 0;
        this.deathT = 0;
        this.lockTarget = null; this.lockProgress = 0;
        this.objective = '';
        this.radarRange = 8000;
        this.cameraMode = this.settings.defaultCockpit ? 'cockpit' : 'chase';

        this.callsign = pick(CALLSIGNS);
        this.slot = 0;
        this._navalWon = false; this.navalWinT = 0; this._practiceDone = false; this.spawnT = 3;
        this.gloc = 0; this.whiteout = 0; this.missileCam = null; this.pullUp = false; this.outOfBounds = false;
        this.photo = null; this.hideHud = false;
        if (this.nvg) { this.nvg = false; this.onNvg && this.onNvg(false); }
        if (this.rings) { this.rings.remove(); this.rings = null; }
        this.navTarget = null;
        this.lives = this.mission ? (this.mission.lives ?? 0) : ['freeflight', 'sandbox', 'practice', 'rings', 'war', 'multiplayer'].includes(this.mode) ? Infinity : 2;
        if (this.mode === 'rings') this.rings = new RingCourse(this, 7);
        this.input.consumeMouse();
        this.input.spoilersOn = false;
        this.autopilot.disengage();
        this.pilotMode = null;
        this.world.setWeather(opts.weather || this.settings.weather || 'clear'); // (opts.weather: a multiplayer room's)
        const storm = this.world.weather === 'storm', rain = this.world.weather === 'rain';
        this.wind.set(storm ? 14 : rain ? 7 : 3, 0, storm ? -10 : rain ? -5 : -2);
        // (not in multiplayer: the carrier steams on each client's own dice, so it would be somewhere else for everyone)
        if (this.mode !== 'multiplayer') this.naval.spawnHomeCarrier();
        if (this.world.towns) {
            this.ground.addBridges(this.world.towns.bridges);
            for (const b of this.world.towns.bridges) b.game = this;
            this.world.towns.traffic.reset();
            if (this.world.towns.buildings) this.world.towns.buildings.reset(); // rebuilt town for every sortie
            this.hookBuildings();
        }
        const liveBase = this.mode === 'strike' || this.mode === 'sandbox' || this.mode === 'war';
        if (liveBase) this.ground.spawnEnemyBase();
        this.spawnGarrisons();
        // enemy parked jets are real targets when the enemy base is live, decoration otherwise
        if (this.world.airbases) this.world.airbases.setEnemyParkedVisible(!liveBase);
        if (this.mode === 'naval' || this.mode === 'sandbox' || this.mode === 'war') this.naval.spawnEnemyGroup();
        else if (this.mode === 'freeflight') this.naval.spawnEnemyGroup(true); // unarmed target ships to shoot at for fun
        if (this.mode === 'practice' || this.mode === 'sandbox') this.spawnPractice(this.mode === 'practice' ? 16 : 10);
        const p = this.spawnPlayer();

        const enemy = BASES[1];
        if (this.mode === 'freeflight') {
            this.objective = 'FREE FLIGHT — EXPLORE';
            this.showBanner('FREE FLIGHT', p.onGround ? 'Z or 1–0: throttle · S: rotate at takeoff speed · G: gear · F: flaps' : 'Fly anywhere. The carrier and airbase are open for landing.', 6);
        } else if (this.mode === 'strike') {
            this.spawnEnemies(2, enemy);
            this.strikeCapT = 60;
            this.showBanner('OPERATION IRON HAMMER', 'Destroy the enemy airbase to the north. Beware SAMs and AAA.', 6);
            this.audio.say('Iron Hammer, you are cleared hot. Target airbase is to your front.');
        } else if (this.mode === 'naval') {
            const c = this.naval.enemyCarrier;
            const cap = this.spawnEnemies(3, { x: c.pos.x, z: c.pos.z });
            cap.forEach(e => { e.pilot.home = c.pos; e.pilot.leash = 14000; });
            this.navalLaunchT = 50;
            this.showBanner('OPERATION TRIDENT', 'Sink the enemy carrier. Its CIWS will shoot down missiles — use rockets, bombs and guns too.', 7);
            this.audio.say('Trident flight, enemy carrier group located. Weapons free.');
        } else if (this.mode === 'practice') {
            this.showBanner('TARGET PRACTICE', 'Destroy every target board and drone as fast as you can.', 5);
        } else if (this.mode === 'sandbox') {
            this.showBanner('SANDBOX', 'Unlimited everything. ` opens the map: spawn anything, give orders, watch it (⌫). N spawns a bandit.', 6);
            this.slot = 3;
        } else if (this.mode === 'mission') {
            // custom missions set themselves up below
        } else if (this.mode === 'war') {
            // the Living War: the war plug-ins (director.js, front.js, tasks.js…) set it up in their start()
        } else if (this.mode === 'multiplayer') {
            // the other players, the spawn point and the briefing: multiplayer.js start()
        } else if (this.mode === 'rings') {
            this.placeAtRing();
            this.showBanner('RING RACE', this.rings.rings.length + ' rings through the valleys. Crashing respawns you at your last ring (+5 s).', 5);
        } else {
            this.waveBreak = 3;
            this.showBanner(this.mode === 'survival' ? 'SURVIVAL' : 'DOGFIGHT', this.mode === 'survival' ? 'Endless hostiles. No repairs. Good luck.' : 'Hostile fighters inbound. Weapons free.', 4);
        }
        // wingmen
        if (this.mission) {
            this.mission.setup && this.mission.setup(this);
            this.showBanner((this.isDaily ? 'DAILY: ' : 'MISSION: ') + this.mission.title, this.mission.desc, 6, '#ffc23f');
        }
        if (this.settings.wingmen > 0 && !this.mission && !['freeflight', 'practice', 'sandbox', 'rings', 'multiplayer'].includes(this.mode)) {
            for (let i = 0; i < this.settings.wingmen; i++) {
                const id = pick(ALLY_POOL);
                const w = new Aircraft(this, id, { team: 'blue', name: WINGMEN[i] });
                const off = new THREE.Vector3(i ? -70 : 70, -8, 60 + i * 30);
                if (p.onGround) w.spawnAir(new THREE.Vector3(p.pos.x + (i ? -400 : 400), 1200, p.pos.z), 0, 0.55);
                else {
                    w.spawnAir(off.clone().applyQuaternion(p.qv).add(p.pos), 0, 0.6);
                    w.qv.copy(p.qv); w.vel.copy(p.vel); w.syncBody();
                }
                const pilot = new Pilot(this, w, clamp(this.difficulty.skill + 0.1, 0.4, 0.9));
                pilot.formation = { leader: p, offset: off };
                this.aircraft.push(w);
            }
        }
        this.tip = this.makeTip();
        this.world.updateTerrain(p.pos, true);
        this.war.start(this.mode);
        for (const s of this.systems) if (s.start) s.start(this.mode, opts);
        this.input.lock();
    }

    // First seconds of a sortie: a one-line reminder of the essential keys (drawn by the HUD, fading out)
    makeTip() {
        const p = this.player, m = this.settings.controlMode;
        if (this.groundStart || !p) return null; // the Ready Room / heist HUD has its own key line
        const fly = m === 'mouseaim' ? 'MOUSE: FLY' : m === 'mousestick' ? 'MOUSE: STICK' : 'W/S/A/D: FLY';
        const help = 'F1: ALL CONTROLS';
        let text;
        if (p.onGround) text = 'Z OR 1–0: THROTTLE · A/D: STEER · S: ROTATE · U: AUTO-TAKEOFF · ' + help;
        else if (this.mode === 'rings') text = fly + ' · Z / SHIFT: THROTTLE · FLY THROUGH THE RINGS IN ORDER · ' + help;
        else if (!p.spec.gun && !p.spec.missiles) text = fly + ' · Z / SHIFT: THROTTLE · G: GEAR · F: FLAPS · Y: AUTO-LAND · ' + help;
        else text = fly + ' · ' + (m === 'keyboard' ? 'SPACE' : 'LMB') + ': GUNS · ' + (m === 'keyboard' ? 'M' : 'RMB') + ': FIRE WEAPON · X: SWITCH · T: TARGET · R: FLARES · ' + help;
        return { text, t: this.time, dur: 14 };
    }

    // the player's side: 'blue', or 'red' when the sandbox swaps it (war.setSide, sandbox.js)
    get side() { return this.war ? this.war.side : 'blue'; }

    // Free Flight / Sandbox: blowing things up is the point. Everywhere else the towns are civilian.
    get collateralFree() { return this.mode === 'freeflight' || this.mode === 'sandbox'; }

    // Town buildings (buildings.js) score for the player when destroyed; the game takes that over so it can depend
    // on the mode: points in Free Flight / Sandbox and in an enemy-held town, a collateral penalty elsewhere
    hookBuildings() {
        const bl = this.world.towns && this.world.towns.buildings;
        if (!bl || bl._gameHook) return;
        bl._gameHook = true;
        const destroy = bl.destroy.bind(bl);
        bl.destroy = (b, game, source) => {
            const mine = !!game && !!source && (source === game.player || source === game.pilotMode);
            destroy(b, game, mine || b.target ? null : source); // its own scoring only ever covers the player
            if (game === this) this.buildingDestroyed(b, source, mine);
        };
    }

    buildingDestroyed(b, source, mine) {
        if (b.target) { b.target.fell(source); return; } // a mission's marked building: scored as a ground target
        if (!mine) return;
        const pts = b.kind === 'tower' ? 150 : b.kind === 'apt' ? 80 : 40;
        const what = b.kind === 'tower' ? 'TOWER BLOCK' : b.kind === 'apt' ? 'APARTMENT BLOCK' : 'BUILDING';
        if (b.enemy || this.collateralFree) {
            this.score += pts;
            this.addFeed((b.enemy ? 'ENEMY-HELD ' : '') + what + ' DESTROYED  +' + pts, '#ffc23f');
        } else this.collateralHit('CIVILIAN ' + what + ' DESTROYED', COLLATERAL.building);
        this.events.emit('buildingKilled', b);
    }

    collateralHit(what, penalty) {
        if (this.state !== 'playing') return;
        this.collateral++;
        this.score = Math.max(0, this.score - penalty);
        this.addFeed('COLLATERAL: ' + what + '  −' + penalty, '#ff9f5a');
        if (!this._collateralCall) { this._collateralCall = true; this.audio.say('Check your fire! Those are civilians down there.', true); }
    }

    // Soldiers (infantry.js): the enemy base's garrison where it's a live target (and in Free Flight, to land and
    // fight on foot), friendly guards at home
    spawnGarrisons() {
        const inf = this.infantry;
        if (!inf) return;
        if (['strike', 'sandbox', 'freeflight', 'war'].includes(this.mode)) inf.garrison(BASES.find(b => b.id === 'enemy'), 'red', baseToWorld, GARRISONS.enemy);
        if (!['rings', 'naval', 'multiplayer'].includes(this.mode)) inf.garrison(BASES.find(b => b.id === 'home'), 'blue', baseToWorld, GARRISONS.home);
    }

    // Where the player starts: air, runway, apron (taxi) or carrier catapult
    startPoint() {
        let w = this.mission ? this.mission.start : this.settings.start || 'auto';
        if (w === 'auto') w = this.mode === 'freeflight' || this.mode === 'sandbox' || this.mode === 'war' || this.mode === 'multiplayer' ? (AIRCRAFT[this.aircraftId]?.seaplane ? 'water' : 'runway') : this.mode === 'naval' ? 'carrier' : 'air';
        // multiplayer: the air, the runway or the apron (no carrier there, and nobody would see the Ready Room's driver)
        if (this.mode === 'multiplayer' && !['air', 'runway', 'apron'].includes(w)) w = 'runway';
        return w;
    }

    // base: which friendly airfield a runway / apron start uses (the home base by default)
    spawnPlayer(where = this.startPoint(), base = null) {
        const p = this.player = new Aircraft(this, this.aircraftId, { team: this.side, isPlayer: true, name: this.callsign });
        this.aircraft.push(p);
        this.rearm(p);
        this.applyLivery && this.applyLivery(p);
        const home = base || (this.side === 'blue' ? BASES[0] : BASES.find(b => !b.friendly && !b.civil) || BASES[0]);
        const carrier = this.naval.homeCarrier;
        if (where === 'carrier' && carrier && carrier.alive) { // (on the port bow catapult: naval.js catSpot)
            p.spawnDeck(carrier);
            this.addFeed('FULL POWER (9 OR 0) ON DECK TO LAUNCH', '#5dffa0');
        } else if (where === 'water' && p.spec.seaplane && this.spawnOnWater(p)) {
            // a seaplane afloat by a jetty on sheltered water near a town (seaplane.js)
        } else if (where === 'runway') {
            p.spawnRunway(home);
        } else if (where === 'heist') {
            // the jet you'll steal: cold on the Miramar flight line
            const mb = BASES.find(x => x.id === 'miramar');
            p.spawnRunway(mb);
            const w = baseToWorld(mb, HEIST_JET.lx, HEIST_JET.lz), ahead = baseToWorld(mb, HEIST_JET.lx - 10, HEIST_JET.lz);
            p.pos.set(w.x, mb.h + p.gearOffset, w.z);
            p.qv.setFromAxisAngle(_v.set(0, 1, 0), Math.atan2(-(ahead.x - w.x), -(ahead.z - w.z)));
            p.flaps = 0; p.throttle = p.controls.throttle = 0;
            p.syncBody();
        } else if (where === 'apron' || where === 'barracks') {
            // parked by the hangars: taxi out to the runway
            p.spawnRunway(home);
            p.pos.set(home.x + 290, home.h + p.gearOffset, home.z + 60);
            p.qv.setFromAxisAngle(_v.set(0, 1, 0), Math.PI / 2); // facing west toward the taxiway
            p.syncBody();
            if (where === 'barracks') {
                // Ready Room: the jet waits, cold, on the apron; you start at the barracks in a Humvee
                p.throttle = p.controls.throttle = 0;
                if (this.groundStartObj) this.groundStartObj.dispose();
                this.groundStart = this.groundStartObj = new GroundStart(this, p);
            } else this.addFeed('TAXI: FOLLOW THE TAXIWAY TO THE RUNWAY (A/D STEER)', '#5dffa0');
        } else {
            let pos, heading = 0;
            if (this.mode === 'strike') {
                const e = BASES[1];
                const dir = _v.set(e.x - home.x, 0, e.z - home.z).normalize();
                heading = Math.atan2(-dir.x, -dir.z);
                pos = new THREE.Vector3(home.x, 1600, home.z).addScaledVector(dir, 2500);
            } else if (this.mode === 'naval' && this.naval.enemyCarrier) {
                const e = this.naval.enemyCarrier.pos;
                const dir = _v.set(e.x, 0, e.z).normalize();
                heading = Math.atan2(-dir.x, -dir.z);
                pos = new THREE.Vector3(0, 1800, 0).addScaledVector(dir, 3000);
            } else pos = new THREE.Vector3(0, 1800, 2500);
            p.spawnAir(pos, heading, 0.62);
        }
        this.aimDir.copy(p.vel.lengthSq() > 1 && !p.onGround ? p.vel : _v.set(0, 0, -1).applyQuaternion(p.quat)).normalize();
        this.camQuat.copy(p.quat);
        this.camPos.copy(p.pos).add(_v.set(0, 6, 30).applyQuaternion(p.quat));
        this.deckCamLift = p.deck ? 5 : 0;
        this.rotateSpeed = refSpeeds(p.spec).takeoff;
        this.lockTarget = null; this.lockProgress = 0;
        this._lowHpCall = false;
        return p;
    }

    // Seaplane start: the base (sheltered water near a town, found once) and its jetty; false if there's none
    spawnOnWater(p) {
        if (this.seaBase === undefined) this.seaBase = findSeaplaneBase(this.world.towns ? this.world.towns.towns : [], BASES[0], this.wind);
        const b = this.seaBase;
        if (!b) return false;
        if (!this.jetty) { this.jetty = buildJetty(b); this.scene.add(this.jetty.mesh); }
        const j = this.jetty;
        spawnWater(p, j.end.x, j.end.z, b.heading);
        this.addFeed('AFLOAT BY THE JETTY — FLAPS 1 (F), FULL POWER, PULL AT 80 KT · A/D: WATER RUDDER · SPACE: REVERSE', '#5dffa0');
        return true;
    }

    respawnPlayer() {
        if (this.lives <= 0) { this.gameOver(false); return; }
        if (this.lives !== Infinity) this.lives--;
        if (this.pilotMode) { this.removeSeat(this.pilotMode.seat); this.pilotMode = null; }
        if (this.player) {
            const old = this.player;
            old.isPlayer = false; old.abandoned = true;
            // an unmanned jet left circling forever would clutter the sky: let it go
            if (old.alive) { old.alive = false; old.explode(false); }
        }
        let w = this.startPoint(), base = null;
        // a plug-in may pick where the new jet starts (the Living War: the friendly field nearest the last one)
        for (const s of this.systems) { const r = s.respawnPoint && s.respawnPoint(); if (r) { w = r.where; base = r.base || null; } }
        this.spawnPlayer(w === 'air' ? 'air' : w, base);
        if (this.mode === 'rings') { this.placeAtRing(); this.missionTime += 5; this.addFeed('+5 s PENALTY', '#ffc23f'); }
        this.state = 'playing';
        this.deathT = 0;
        this.autopilot.disengage();
        this.input.spoilersOn = false;
        this.gloc = 0; this.whiteout = 0; this.damageFlash = 0;
        this.cameraMode = this.settings.defaultCockpit ? 'cockpit' : 'chase';
        this.showBanner('NEW AIRFRAME', this.lives === Infinity ? '' : this.lives + ' SPARE JET' + (this.lives === 1 ? '' : 'S') + ' LEFT', 3);
        this.input.lock();
    }

    placeAtRing() {
        const pose = this.rings.spawnPose();
        const p = this.player;
        p.spawnAir(pose.pos, pose.heading, 0.55);
        this.aimDir.copy(p.vel).normalize();
        this.camQuat.copy(p.quat);
        this.ringPrev = p.pos.clone();
    }

    // ── Mission helpers ──
    spawnFriendly(id, pos, waypoint, name) {
        const a = new Aircraft(this, id, { team: 'blue', name });
        const d = _v.subVectors(waypoint, pos).setY(0).normalize();
        a.spawnAir(pos, Math.atan2(-d.x, -d.z), 0.55);
        const pl = new Pilot(this, a, 0.5);
        pl.passive = true; pl.waypoint = waypoint.clone(); pl.cruise = 0.7;
        this.aircraft.push(a);
        return a;
    }

    spawnHostile(id, pos, waypoint, name) {
        const a = new Aircraft(this, id, { team: 'red', name });
        const d = _v.subVectors(waypoint, pos).setY(0).normalize();
        a.spawnAir(pos, Math.atan2(-d.x, -d.z), 0.5);
        const pl = new Pilot(this, a, 0.5);
        pl.passive = true; pl.waypoint = waypoint.clone(); pl.cruise = 0.36;
        a.flares = 6;
        this.aircraft.push(a);
        return a;
    }

    runwayApproachInfo() { return runwayApproach(BASES.find(b => b.friendly)); }

    // ── Quick positions (Free Flight / Sandbox): jump to a landing approach or a takeoff spot ──
    get quickPositionsAllowed() { return this.mode === 'freeflight' || this.mode === 'sandbox'; }

    quickPosition(kind) {
        if (!this.quickPositionsAllowed) return;
        const cv = this.naval.homeCarrier && this.naval.homeCarrier.alive ? this.naval.homeCarrier : null;
        if (kind.startsWith('cv') && !cv) { this.addFeed('NO CARRIER AVAILABLE', '#ffc23f'); return; }
        if (this.pilotMode) { this.removeSeat(this.pilotMode.seat); this.pilotMode = null; }
        this.photo = null; this.hideHud = false; this.missileCam = null;
        const old = this.player;
        if (old) { old.remove(); const i = this.aircraft.indexOf(old); if (i >= 0) this.aircraft.splice(i, 1); }
        this.autopilot.disengage();
        this.input.spoilersOn = false;
        if (this.groundStartObj) { this.groundStartObj.dispose(); this.groundStartObj = null; this.groundStart = null; }
        if (kind === 'rwy_takeoff') this.spawnPlayer('runway');
        else if (kind === 'barracks' || kind === 'apron') this.spawnPlayer(kind);
        else if (kind === 'cv_takeoff') this.spawnPlayer('carrier');
        else {
            this.spawnPlayer('air');
            this.placeApproach(kind);
        }
        this.world.updateTerrain(this.player.pos, true);
        if (this.state === 'paused') this.pause(false);
        this.state = 'playing';
    }

    placeApproach(kind, distance = null) {
        const cv = this.naval.homeCarrier;
        {
            const p = this.player;
            const app = refSpeeds(p.spec).approach;
            let fwd, touch, shipVel = new THREE.Vector3(), dist;
            if (kind === 'cv_approach') {
                // on the angled deck's centreline at the 3-wire (deckops.js), where the autopilot and the LSO expect you
                const deck = this.navalops && this.navalops.deckOf && this.navalops.deckOf(cv);
                if (deck && deck.ok) { fwd = deck.landingDir(new THREE.Vector3()); touch = deck.touchPoint(new THREE.Vector3()); }
                else { fwd = new THREE.Vector3(-Math.sin(cv.heading), 0, -Math.cos(cv.heading)); touch = cv.toWorld(-4, cv.deckY, cv.def.L * 0.3); }
                shipVel.copy(cv.vel);
                dist = distance || 3000;
            } else {
                const ra = runwayApproach(BASES.find(b => b.friendly));
                fwd = ra.fwd; touch = ra.touch;
                dist = clamp(ra.clearDist - 300, 2500, 5000);
            }
            const pos = touch.clone().addScaledVector(fwd, -dist);
            pos.y = touch.y + dist * Math.tan(GLIDE_SLOPE) + p.gearOffset;
            // never start inside a hill: stay clear of the highest ground under the rest of the approach
            if (kind === 'cv_approach') {
                // the carrier can steam near a coast: start short of any land under the glide path
                for (let d = 200; d <= dist; d += 100) {
                    const gy = touch.y + d * Math.tan(GLIDE_SLOPE);
                    if (terrainHeight(touch.x - fwd.x * d, touch.z - fwd.z * d) > gy - 40) { dist = Math.max(1200, d - 300); break; }
                }
                pos.copy(touch).addScaledVector(fwd, -dist);
                pos.y = touch.y + dist * Math.tan(GLIDE_SLOPE) + p.gearOffset;
            }
            let hi = 0;
            for (let d = 0; d <= dist; d += 100) hi = Math.max(hi, terrainHeight(touch.x - fwd.x * d, touch.z - fwd.z * d));
            pos.y = Math.max(pos.y, hi + 60);
            p.spawnAir(pos, Math.atan2(-fwd.x, -fwd.z), 0.3);
            // already configured: gear and full flaps down, on speed, on the glide slope
            p.gear = true; p.gearAnim = 1; p.flaps = 2; p.flapAnim = 1; p._lastFlaps = 2; p.balloon = 0;
            if (kind === 'cv_approach') { p.hook = true; p.hookAnim = 1; }
            p.vel.copy(fwd).multiplyScalar(app).add(shipVel);
            p.vel.y = -app * Math.tan(GLIDE_SLOPE);
            p.throttle = p.controls.throttle = 0.45;
            p.syncBody();
            this.aimDir.copy(p.vel).sub(shipVel).normalize();
            this.camQuat.copy(p.quat);
            this.addFeed(kind === 'cv_approach' ? 'CARRIER APPROACH — CATCH A WIRE' : 'RUNWAY APPROACH — ' + Math.round(app * 1.944) + ' KT ON THE GLIDE SLOPE', '#5dffa0');
        }
    }

    removeSeat(seat) {
        if (!seat) return;
        if (this.pilotMode && this.pilotMode.seat === seat) this.pilotMode.dispose();
        this.scene.remove(seat.root);
        if (seat.chute && seat.chute.parent === this.scene) this.scene.remove(seat.chute);
        const i = this.wreckage.seats.indexOf(seat);
        if (i >= 0) this.wreckage.seats.splice(i, 1);
    }

    // ── Ejection & hijacking ──
    ejectPlayer() {
        const p = this.player;
        if (!p || !p.alive || this.pilotMode || !hasEjectionSeat(p.spec)) return;
        this.wreckage.eject(p); // emits 'eject' → enters pilot mode
        p.abandoned = true;
        p.controls.pitch = p.controls.roll = p.controls.yaw = 0;
    }

    enterPilotMode(ac, seat) {
        ac.isPlayer = false;
        ac.abandoned = true;
        this.autopilot.disengage();
        if (this.cameraMode === 'cockpit' && !seat.walkedOut) this.prevCam = 'cockpit';
        this.cameraMode = 'chase'; // third person: see your canopy (V switches to first person with the AK)
        this.pilotMode = new PilotOnFoot(this, seat, ac);
        this.state = 'playing';
        this.missileCam = null;
        this.lockTarget = null; this.lockProgress = 0; this.seeker.visible = false; // no missiles on foot
        if (seat.walkedOut) this.showBanner('CLIMBED OUT', 'WASD walk · SHIFT sprint · LMB fire · RMB aim · R reload · 1–7 / wheel: weapons · E: board a jet · ENTER: new jet', 6, '#5dffa0');
        else this.showBanner('EJECTED', 'A/D steer the canopy · W dive / S brake · SPACE flare near the ground · V: first person · LMB fire · 1–7: weapons', 6, '#ffc23f');
        this.input.lock();
    }

    killPilot(a) {
        a.pilotDead = true;
        if (a.pilot) { a.pilotAI = a.pilot; a.pilot = null; }
        a.controls.pitch = 0.05; a.controls.roll = 0; a.controls.yaw = 0;
        this.score += 200;
        this.killmarkerT = this.time;
        this.slowmoT = 0.4;
        this.addFeed('PILOT KILLED — PRESS E TO HIJACK  +200', '#ffc23f');
        this.events.emit('riflePilot', a);
        this.audio.say(pick(['Pilot is down!', 'Got him through the canopy!']));
    }

    completeHijack(a, pm) {
        if (!a || !a.alive || a.exploded) return;
        this.prevE = true; // don't let the boarding E press climb straight back out
        const own = !!pm && a === pm.from; // climbing back into your own jet isn't a hijack
        if (a.pilotDead) {
            spawnFallingBody(this, a);
            this.addFeed('SHOVED THE PILOT OUT', '#ffc23f');
            this.audio.say('Get out of my plane!', true);
        } else if (a.pilot && !a.abandoned) {
            this.wreckage.eject(a);
            this.addFeed(a.callsign + ' BAILED OUT FOR YOU', '#5ab8ff');
        }
        if (pm) this.removeSeat(pm.seat);
        this.autopilot.disengage();
        this.input.spoilersOn = false;
        if (this.player && this.player !== a) this.player.isPlayer = false;
        for (const m of a.incoming) m.target = null; // friendly missiles chasing the stolen jet go dumb
        a.incoming.length = 0;
        if (a.lockedBy) a.lockedBy.clear();
        a.pilot = null; a.pilotAI = null; a.pilotDead = false; a.abandoned = false;
        a.ejected = false; a.ejectT = -1; a.ejectSeat = null;
        a.team = this.side; a.isPlayer = true; a.callsign = this.callsign;
        for (const c of CLASSES) a[c.ammo] = a[c.ammo] ?? 0;
        if (!own) {
            a.fuel = Math.max(a.fuel ?? 1, 0.6); a.flameout = false;
            if (this.mission && this.mission.loadout) this.mission.loadout(a); // mission weapon rules still apply
        }
        this.player = a;
        this.fixSlot(); // (the bunker busters were selected in the X-100)
        this.pilotMode = null;
        this.state = 'playing';
        this.aimDir.copy(a.vel.lengthSq() > 1 && !a.onGround ? a.vel : a.getForward(_v)).normalize();
        this.rotateSpeed = refSpeeds(a.spec).takeoff;
        this.camQuat.copy(a.quat);
        this.lockTarget = null;
        if (own) { this.addFeed('BACK IN THE COCKPIT', '#5dffa0'); return; }
        this.score += 500;
        this.showBanner('HIJACKED!', a.spec.name.toUpperCase() + ' IS YOURS  +500', 3.5, '#ffc23f');
        this.events.emit('hijack', a);
    }

    // the ejected / walking player was killed (pilot.js takeHit): the usual death flow takes it from here —
    // a new jet if there are spares, otherwise the sortie (or the mission) is over
    pilotKilled(cause) {
        this.addFeed('PILOT KIA', '#ff4a3d');
        this.showBanner('KILLED IN ACTION', cause || '', 4, '#ff4a3d');
        this.lastDeath = 'killed in action';
        this.state = 'dead';
        this.deathT = 0;
        this.missileCam = null;
        this.events.emit('pilotKilled', this.pilotMode, { cause });
        this.audio.say('Pilot down.', true);
    }

    // Ejection seats against the world: an enemy pilot slamming into a building or the ground (a shredded canopy,
    // a low ejection) is killed; a jet flying through a canopy takes the man with it. The player's own landings
    // are judged in pilot.js.
    updateSeats() {
        const bl = this.world.towns && this.world.towns.buildings;
        const pm = this.pilotMode;
        for (const s of this.wreckage.seats) {
            if (s.dead) continue;
            const r = s.root.position, mine = !!pm && pm.seat === s;
            if (!s.landed) {
                s._vy = -s.vel.y;
                const b = bl && r.y < bl.maxTop + 1 ? bl.at(r.x, r.y + 1, r.z) : null;
                if (b && s._bld !== b) {
                    s._bld = b;
                    const v = s.vel.length();
                    if (mine) { if (pm.alive) pm.takeHit(v > 15 ? 200 : 35, 'SLAMMED INTO A BUILDING'); }
                    else if (isEnemySeat(s)) hitEnemySeat(this, s, v > 15 ? 999 : 60, s.doomedBy || null);
                }
                if (!mine && isEnemySeat(s)) {
                    for (const a of this.aircraft) {
                        if (!a.alive || a.team !== this.side) continue;
                        const who = a === this.player ? this.player : a;
                        if (a.pos.distanceToSquared(r) < (a.hitRadius * 0.6) ** 2) { hitEnemySeat(this, s, 999, who); break; }
                        if (seatCanopyUp(s) && a.pos.distanceToSquared(seatCanopyCenter(s, _v3)) < (a.hitRadius * 0.6 + 6) ** 2) shredEnemyCanopy(this, s, 999, who);
                    }
                }
            } else if (s._vy != null) {
                if (!mine && isEnemySeat(s) && s._vy > 12) hitEnemySeat(this, s, 999, s.doomedBy || null);
                s._vy = null;
            }
        }
    }

    // ── Target practice: boards on the hills + drones ──
    spawnPractice(n) {
        let placed = 0;
        for (let t = 0; t < 600 && placed < n; t++) {
            const a = Math.random() * Math.PI * 2, d = rand(2500, 9000);
            const x = Math.cos(a) * d, z = 2000 + Math.sin(a) * d;
            const h = terrainHeight(x, z);
            if (h < 60) continue;
            this.ground.addTarget(Math.random() < 0.7 ? 'board' : 'tank', x, z, Math.random() * 6.28, 'red');
            placed++;
        }
        if (this.mode !== 'practice') return;
        for (let i = 0; i < 4; i++) {
            const d = new Aircraft(this, pick(['f5', 'mig21', 'mirage']), { team: 'red', name: 'DRONE ' + (i + 1) });
            const a = (i / 4) * Math.PI * 2;
            d.spawnAir(new THREE.Vector3(Math.cos(a) * 5000, 1300 + i * 250, 2000 + Math.sin(a) * 5000), a, 0.5);
            const pl = new Pilot(this, d, 0.3);
            pl.passive = true;
            pl.home = new THREE.Vector3(Math.cos(a) * 3000, 1300 + i * 250, 2000 + Math.sin(a) * 3000);
            d.flares = 0;
            this.aircraft.push(d);
        }
    }

    cleanup() {
        if (this.mstate && this.mstate.op && this.mstate.op.dispose) this.mstate.op.dispose();
        if (this.pilotMode) this.pilotMode.dispose();
        if (this.groundStartObj) { this.groundStartObj.dispose(); this.groundStartObj = null; }
        this.groundStart = null;
        this.aircraft.forEach(a => a.remove());
        this.aircraft = [];
        this.player = null;
        this.pilotMode = null;
        this.missileCam = null;
        this.weapons.clear();
        this.wreckage.clear();
        this.effects.clear();
        for (const s of this.systems) if (s.clear) s.clear();
        this.war.clear();
        this.ground.clear();
        this.infantry.clear();
        this.ordnance.clear();
        this.naval.clear();
        if (this.jetty) { this.scene.remove(this.jetty.mesh); this.jetty.mesh.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } }); this.jetty = null; }
        if (this.rings) { this.rings.remove(); this.rings = null; }
        this.navTarget = null;
    }

    // ═════════════ Spawning ═════════════
    spawnEnemies(n, near = null, ids = null) {
        const p = this.player;
        const center = near ? _v.set(near.x, 0, near.z) : p.pos;
        const baseAngle = Math.random() * Math.PI * 2;
        const sk = this.difficulty.skill;
        const spawned = [];
        for (let i = 0; i < n; i++) {
            const pool = this.wave <= 2 && !near ? ENEMY_EARLY : ENEMY_POOL;
            const id = ids ? ids[i % ids.length] : pick(pool);
            const e = new Aircraft(this, id, { team: 'red' });
            const a = baseAngle + (i - n / 2) * 0.15;
            const dist = near ? rand(800, 2500) : rand(5500, 7500);
            const pos = new THREE.Vector3(center.x + Math.cos(a) * dist, 0, center.z + Math.sin(a) * dist);
            pos.y = Math.max(terrainHeight(pos.x, pos.z), 0) + (near ? rand(900, 1800) : clamp(p.pos.y + rand(-300, 600), 900, 4500));
            const toP = _v2.subVectors(p.pos, pos).setY(0).normalize();
            e.spawnAir(pos, Math.atan2(-toP.x, -toP.z), 0.65);
            const skill = clamp(sk + rand(-0.1, 0.1) + (this.wave || 0) * 0.02, 0.15, 1);
            new Pilot(this, e, skill);
            this.aircraft.push(e);
            spawned.push(e);
        }
        return spawned;
    }

    spawnAce() {
        const [e] = this.spawnEnemies(1);
        const names = ['KOSCHEI', 'SPECTRE', 'WRAITH', 'VORTEX', 'ZERO-ONE', 'BASILISK', 'HALCYON'];
        const id = pick(['su57', 'su47', 'su35', 'j20']);
        // swap airframe for a top-tier one
        e.remove();
        this.aircraft.splice(this.aircraft.indexOf(e), 1);
        const ace = new Aircraft(this, id, { team: 'red', name: pick(names) });
        ace.spawnAir(e.pos.clone(), Math.atan2(-(this.player.pos.x - e.pos.x), -(this.player.pos.z - e.pos.z)), 0.7);
        ace.isAce = true;
        ace.maxHealth = ace.health = ace.maxHealth * 1.5;
        ace.flares += 20;
        new Pilot(this, ace, 1);
        this.aircraft.push(ace);
        this.showBanner('ACE INBOUND: ' + ace.callsign, ace.spec.name.toUpperCase() + ' — HIGHLY DANGEROUS', 4.5, '#ffc23f');
        this.audio.say('Warning! Enemy ace ' + ace.callsign + ' has entered the area!', true);
        return ace;
    }

    nextWave() {
        this.wave++;
        const d = this.difficulty;
        const n = Math.min(Math.round((1 + this.wave * 0.8) * d.waveScale), 7);
        this.spawnEnemies(n);
        if (this.wave % 4 === 0) { this.spawnAce(); return; }
        this.showBanner('WAVE ' + this.wave, n + ' HOSTILE' + (n > 1 ? 'S' : '') + ' INBOUND', 3.5, '#ff9f5a');
        this.audio.say(pick(['Heads up, ', 'Warning, ', 'Contact, ']) + n + ' bandits inbound.');
    }

    // ═════════════ Events ═════════════
    bindEvents() {
        const ev = this.events;
        ev.on('hit', (ac, { source, amount, kind }) => {
            if (ac.isPlayer) {
                this.damageFlash = Math.min(1, this.damageFlash + amount / 40);
                this.shake = Math.min(1.5, this.shake + amount / 25);
                this.audio.thud(0.5);
                if (ac.health / ac.maxHealth < 0.35 && !this._lowHpCall) { this._lowHpCall = true; this.audio.say("I'm hit! I'm hit!", true); }
            }
            if (source === this.player) {
                if (kind === 'gun') this.hits++;
                this.hitmarkerT = this.time;
                if (kind === 'gun') this.audio.tick(2600, 0.1, 0.025);
            }
        });
        ev.on('bulletHit', () => {});
        ev.on('killed', (ac, { source, kind }) => {
            if (this.state === 'over') return;
            if (ac.isPlayer) {
                this.state = 'dead';
                this.deathT = 0;
                const crashed = kind === 'crash' && (!source || this.time - ac.lastHitTime > 5);
                this.lastDeath = crashed ? 'crashed' : 'shot down';
                if (crashed) {
                    this.showBanner('CRASHED', ac.onGround || ac.pos.y < 300 ? 'Too fast, too hard, or not level — check the approach speed on the HUD' : '', 4, '#ff4a3d');
                    this.audio.say(pick(['That was not a landing.', 'Ouch.', 'Well, that was a mess.']), true);
                } else {
                    this.showBanner('SHOT DOWN', source && source.spec ? 'by ' + source.spec.name : '', 4, '#ff4a3d');
                    // (airliners, AWACS and tankers have no ejection seat; a drone just loses its link)
                    this.audio.say(ac.spec.category === 'drone' ? 'Link lost. The aircraft is down.' : !hasEjectionSeat(ac.spec) ? 'Mayday, mayday! We are going down!' : 'Mayday, mayday! Ejecting!', true);
                }
                return;
            }
            if (ac.abandoned) return;
            // a plug-in that keeps its own score and kill lines (multiplayer.js: "VIPER SHOT DOWN MAVERICK")
            for (const s of this.systems) if (s.onKilled && s.onKilled(ac, source, kind)) return;
            const byPlayer = !!source && (source === this.player || source === this.pilotMode); // rifle kills count too
            const name = ac.spec.name;
            if (ac.team !== this.side && ac.team !== 'neutral') {
                if (byPlayer) {
                    this.kills++;
                    if (this.time - this.comboT < 12) this.combo = Math.min(this.combo + 1, 8); else this.combo = 1;
                    this.comboT = this.time;
                    const base = 100 + Math.round(ac.pilot ? ac.pilot.skill * 100 : 50);
                    const bonus = kind === 'gun' ? 50 : 0;
                    const pts = (base + bonus + (ac.isAce ? 1500 : 0)) * this.combo;
                    if (ac.isAce) { this.showBanner('ACE ' + ac.callsign + ' SHOT DOWN', '+' + pts, 4, '#ffc23f'); this.audio.say('You got the ace! Outstanding!', true); }
                    this.score += pts;
                    this.killmarkerT = this.time; this.hitmarkerT = this.time;
                    this.addFeed('SPLASH ' + name.toUpperCase() + (kind === 'gun' ? ' [GUNS]' : '') + '  +' + pts, '#5dffa0');
                    this.audio.say(pick(['Splash one!', 'Good kill, good kill!', 'Bandit down!', 'Target destroyed!', 'Splash!']));
                    if (this.mode === 'survival') { this.player.health = Math.min(this.player.maxHealth, this.player.health + 6); const p = this.player; p.missiles = Math.max(p.missiles, Math.min(p.maxMissiles ?? p.spec.missiles, p.missiles + 1)); }
                    this.slowmoT = 0.35;
                } else {
                    this.addFeed((source && source.callsign ? source.callsign : 'ALLY') + ' SPLASHED ' + name.toUpperCase(), '#5ab8ff');
                    this.score += 25;
                }
            } else {
                this.addFeed(ac.callsign + ' IS DOWN', '#ff4a3d');
                this.audio.say(ac.callsign + ' is down!', true);
            }
        });
        ev.on('exploded', (ac, { ground, water } = {}) => {
            const d = this.camera.position.distanceTo(ac.pos);
            this.audio.boom(d, 1.2);
            if (d < 500) this.shockShake(d, (500 - d) / 400);
            this.weapons.blastPeople(ac.pos, 45, 110, null); // a jet going up next to a parachute
            if (ground && !water) this.crashCrater(ac);
        });
        ev.on('groundKilled', (t, { source }) => {
            const d = this.camera.position.distanceTo(t.pos);
            this.audio.boom(d, 1.4);
            if (source === this.player || (source && source.team === this.side)) {
                const pts = t.def.score * (source === this.player ? this.combo : 1);
                this.score += pts;
                this.groundKills++;
                this.addFeed(t.name + ' DESTROYED  +' + pts, '#ffc23f');
                if (source === this.player) { this.killmarkerT = this.time; this.hitmarkerT = this.time; }
                if (t.type === 'sam') this.audio.say('SAM site destroyed.');
                else if (t.type === 'radar') this.audio.say('Radar is down, SAMs are blind.');
                else if (t.type === 'bunker') this.audio.say('Command bunker destroyed!');
            }
        });
        ev.on('missileLaunch', (ac, { target, missile }) => {
            const W = missile && missile.W;
            if (ac === this.player) {
                if (missile && missile.kind === 'rkt') return; // rockets aren't missiles: no count, no "Fox two"
                this.missilesFired++;
                this.audio.whoosh(missile && missile.kind === 'arm' ? 0.6 : 0.5);
                // the brevity call for its seeker: FOX ONE (semi-active), TWO (IR), THREE (active), MAGNUM (HARM),
                // RIFLE (air-to-ground), BRUISER (anti-ship) — the EW page's HARM makes its own MAGNUM call
                if (!(missile && missile.kind === 'arm' && missile.viaEW)) this.audio.say(brevity(W));
            } else {
                const d = this.camera.position.distanceTo(ac.pos);
                if (d < 1500) this.audio.whoosh(0.4 * (1 - d / 1500));
                if (target === this.player) {
                    // what it is and how it sees you (flares for the heat seekers; beam it and chaff for the radars)
                    const what = W && W.short ? ' — ' + W.short + ' (' + seekerLabel(W) + ')' : '';
                    this.addFeed((ac.kind === 'sam' || ac.isGround ? 'SAM LAUNCH' : 'MISSILE LAUNCH') + what, '#ff4a3d');
                    this.audio.say(ac.isGround ? 'SAM launch! SAM launch!' : 'Missile, missile! Break!', true);
                }
            }
        });
        ev.on('notched', (owner, { victim }) => {
            if (victim === this.player) { this.addFeed('MISSILE TRASHED — NOTCHED', '#5dffa0'); this.audio.say('Missile trashed!'); }
            if (owner === this.player) this.addFeed('MISSILE LOST — HE NOTCHED IT', '#ffc23f');
        });
        ev.on('missileTrashed', (owner, { missile, why }) => {
            if (owner === this.player) this.addFeed((missile.W.short || 'MISSILE') + ' LOST — ' + (why === 'laser' ? 'NO LASER SPOT' : 'NO RADAR SUPPORT'), '#ffc23f');
        });
        ev.on('missileHit', (owner, { target, missile }) => { if (owner === this.player && !target.isFlare && !(missile && missile.kind === 'rkt')) this.missileHits++; });
        ev.on('decoyed', (owner, { victim, chaff }) => {
            if (victim === this.player) { this.addFeed(chaff ? 'MISSILE DEFEATED — CHAFF' : 'MISSILE DEFEATED', '#5dffa0'); this.audio.say('Missile defeated!'); }
            if (owner === this.player) this.addFeed(chaff ? 'MISSILE DECOYED — CHAFF' : 'MISSILE DECOYED', '#ffc23f');
        });
        ev.on('eject', (ac, { seat }) => {
            // (multiplayer: the parachute comes down for everyone to see, no walking about after, a new jet: multiplayer.js)
            if (ac.isPlayer && this.mp && this.mp.ejected(ac, seat)) return;
            if (ac.isPlayer) { this.addFeed('EJECTED', '#ffc23f'); this.enterPilotMode(ac, seat); return; }
            if (ac.puppet) return; // (another player's: multiplayer.js says who)
            const d = this.player ? ac.pos.distanceTo(this.player.pos) : 1e9;
            const foe = ac.team !== this.side;
            this.addFeed((foe ? 'ENEMY' : ac.callsign) + ' PILOT EJECTED', foe ? '#9fb2c4' : '#5ab8ff');
            if (d < 3000 && foe) this.audio.say(pick(['Good chute!', 'Pilot ejected.', 'I see a chute.']));
        });
        ev.on('partLost', (ac) => {
            if (ac.isPlayer) { this.addFeed('WING DAMAGED', '#ff4a3d'); this.audio.say('Lost part of my wing!', true); this.shake = 1.5; }
            else if (this.player && ac.lastHitBy === this.player) this.addFeed('WING SHOT OFF', '#ffc23f');
        });
        ev.on('flares', (ac) => { if (ac.isPlayer) this.audio.flares(); });
        ev.on('touchdown', (ac, { vs, onRunway, onDeck, trap, late, onWater, hard }) => {
            if (!ac.isPlayer) return;
            const fpm = Math.round(-vs * 196.85);
            if (hard >= 1) { this.shake = Math.max(this.shake, 0.6 + hard / 40); this.addFeed('HARD LANDING — HULL −' + Math.round(hard) + '%', '#ff9f5a'); }
            if (onWater) { this.addFeed('ON THE WATER ' + fpm + ' FPM', fpm < 400 ? '#5dffa0' : '#ffc23f'); return; } // a seaplane (seaplane.js)
            if (onDeck) {
                this.addFeed(late ? 'TRAP! (LATE WIRE)' : (trap ? 'TRAP! ' : 'DECK LANDING — NO WIRE ') + fpm + ' FPM', trap ? '#5dffa0' : '#ffc23f');
                if (trap) { this.score += 400; this.showBanner('TRAP!', 'Caught the wire +400', 2.5); this.audio.say('Nice trap!'); this.shake = 0.8; }
                return;
            }
            this.addFeed('TOUCHDOWN ' + fpm + ' FPM' + (onRunway ? '' : ' (OFF-RUNWAY)'), fpm < 300 ? '#5dffa0' : '#ffc23f');
            if (fpm < 200 && onRunway) { this.score += 200; this.showBanner('BUTTER!', 'Perfect landing +200', 2.5); }
        });
        ev.on('bellyLanded', (ac, { water, collapsed, dmg }) => {
            if (!ac.isPlayer) return;
            this.shake = 1.5;
            this.showBanner(water ? 'DITCHED!' : collapsed ? 'GEAR COLLAPSED!' : 'BELLY LANDING!', 'Hull -' + Math.round(dmg) + '%', 3.5, '#ffc23f');
            this.audio.say(water ? 'Ditching, ditching!' : 'Brace, brace, brace!', true);
            this.audio.boom(0, 0.6);
        });
        ev.on('bellyStopped', (ac, { water }) => {
            if (!ac.isPlayer) return;
            const pts = this.mode === 'freeflight' || this.mode === 'sandbox' ? 150 : 0;
            this.score += pts;
            const last = this.lives <= 0;
            this.showBanner(water ? 'DITCHED — YOU SURVIVED' : 'CRASH LANDED — YOU SURVIVED',
                last && this.mission ? 'The jet is a write-off — and it was your only one.' : 'E: climb out · ENTER: ' + (last ? 'end the sortie' : 'new jet') + (pts ? '  +' + pts : ''), 6, '#5dffa0');
            this.audio.say(pick(['We walked away from that one.', 'Any landing you can walk away from!', 'Well, that happened.']));
        });
        ev.on('flameout', (ac) => {
            if (!ac.isPlayer) return;
            this.showBanner('FLAMEOUT', 'Out of fuel — glide to a runway or carrier!', 5, '#ff4a3d');
            this.audio.say('Flameout! Flameout! We are out of gas!', true);
        });
        ev.on('shipSecondary', (ship, { stage }) => {
            if (ship.team !== this.side) this.addFeed(ship.name + (stage === 3 ? ' IS BURNING OUT OF CONTROL' : ' — SECONDARY EXPLOSION'), '#ffc23f');
            else this.addFeed(ship.name + ' IS TAKING DAMAGE', '#ff4a3d');
        });
        ev.on('flapsBlown', (ac) => { if (ac.isPlayer) this.addFeed('FLAPS AUTO-RETRACTED — OVER 340 KT', '#ffc23f'); });
        ev.on('ciwsKill', (ship, { missile }) => {
            if (missile.owner === this.player) this.addFeed('MISSILE SHOT DOWN BY CIWS', '#ffc23f');
        });
        ev.on('bomb', (ac) => { if (ac.isPlayer) this.audio.say(pick(['Bombs away!', 'Pickle, pickle.', 'Bomb released.'])); });
        // soldiers (infantry.js) and cars (traffic.js) brought down by the player (on foot or from the air)
        ev.on('soldierKilled', (s, { source, headshot }) => {
            const mine = !!source && (source === this.player || source === this.pilotMode);
            if (!mine || this.state !== 'playing') return;
            if (s.team !== this.side) {
                const pts = 100 + (headshot ? 50 : 0);
                this.score += pts; this.groundKills++;
                this.killmarkerT = this.time; this.hitmarkerT = this.time;
                if (this.pilotMode) this.pilotMode.kills++;
                this.addFeed((headshot ? 'HEADSHOT — ' : '') + 'ENEMY SOLDIER KILLED  +' + pts, '#ffc23f');
            } else {
                this.score = Math.max(0, this.score - 200);
                this.addFeed('FRIENDLY FIRE — SOLDIER KILLED  −200', '#ff4a3d');
            }
        });
        ev.on('carDestroyed', (c, { source }) => {
            if (source && (source === this.player || source === this.pilotMode) && this.state === 'playing') this.addFeed(c.parked ? 'PARKED CAR DESTROYED' : 'CAR DESTROYED', '#ff9f5a');
        });
        // a helicopter or airliner brought down by our weapons (weapons.js hitAir)
        ev.on('airKilled', (t, { source }) => {
            if (!source || (source !== this.player && source !== this.pilotMode) || this.collateralFree) return;
            this.collateralHit('NEUTRAL AIRCRAFT DOWN', COLLATERAL.aircraft);
        });
    }

    // the type's own stores on the chosen loadout (stores.js LOADOUTS), the gun, the flares, the fuel
    rearm(p) {
        armAircraft(p, LOADOUTS[this.settings.loadout] ? this.settings.loadout : 'balanced');
        p.flares = p.spec.flares;
        if (p.spec.gun) p.ammo = p.spec.gun.ammo;
        p.refuel(1);
        if (this.mission && this.mission.loadout) this.mission.loadout(p);
        p.maxMissiles = Math.max(p.missiles, p.loadCounts.srm || 0); // survival's kill reward tops up to this
        if (p === this.player) this.fixSlot();
    }

    cycleLoadout() {
        const k = LOADOUT_KEYS[(LOADOUT_KEYS.indexOf(this.settings.loadout || 'balanced') + 1) % LOADOUT_KEYS.length];
        this.settings.loadout = k;
        this.onSettingsChange && this.onSettingsChange();
        this.rearm(this.player);
        this.showBanner('LOADOUT: ' + LOADOUTS[k].label, 'Reloaded on the ground', 2.5);
    }

    get slotDef() { return SLOTS[this.slot || 0]; }
    // the selected slot's weapon on this jet (stores.js)
    get slotW() {
        const k = this.slotDef.key;
        return storeFor(this.player, k) || (k === 'lrm' ? WEAPONS.lrm : k === 'rkt' ? WEAPONS.rkt : k === 'bomb' || k === 'gbu' ? WEAPONS.bomb : k === 'buster' ? WEAPONS.buster : k === 'moab' ? WEAPONS.moab : WEAPONS.missile);
    }
    // the slot index the step from i lands on: i, or the next one round this jet can use
    nextSlot(i) {
        const n = SLOTS.length;
        let k = ((i % n) + n) % n;
        for (let t = 0; t < n && !slotAvail(this.player, SLOTS[k]); t++) k = (k + 1) % n;
        return k;
    }
    // the n-th slot this jet can use
    selectNth(n) {
        const own = SLOTS.map((c, i) => i).filter(i => slotAvail(this.player, SLOTS[i]));
        if (own.length) this.selectSlot(own[Math.min(n, own.length - 1)]);
    }
    // after a rearm or a change of jet: keep the slot if it's still there, else the first one that is
    fixSlot() { if (!slotAvail(this.player, this.slotDef)) this.slot = this.nextSlot(0); }

    // i: the slot wanted; one this jet doesn't carry is skipped for the next one round
    selectSlot(i) {
        this.slot = this.nextSlot(i);
        this.lockProgress = 0;
        if (this.lockAuto) this.lockTarget = null; // (an auto-picked target: pick again for this weapon)
        this.addFeed(this.slotDef.label + ' — ' + slotName(this.player, this.slotDef) + ' (' + this.player[this.slotDef.ammo] + ')', '#5dffa0');
        this.audio.tick(900, 0.1, 0.05);
    }

    addFeed(text, color) {
        this.feed.unshift({ text, color, t: this.time });
        if (this.feed.length > 6) this.feed.pop();
    }

    // A blast `dist` m from the camera shakes it by `amount` (up to `cap`) when its shock gets here, at the speed of
    // sound: a far one's flash first, then the jolt, as its boom (audio.js) arrives
    shockShake(dist, amount, cap = 1.5) {
        if (!(amount > 0)) return;
        if (!this.shocks) this.shocks = [];
        if (this.shocks.length > 24) this.shocks.shift();
        this.shocks.push({ t: this.time + dist / 343, a: amount, cap });
    }

    showBanner(text, sub = '', dur = 3, color) { this.banner = { text, sub, t: this.time, dur, color }; }

    // ═════════════ Actions ═════════════
    togglePhoto() {
        if (this.photo) {
            this.photo = null; this.hideHud = false; this.addFeed('PHOTO MODE OFF', '#5dffa0');
            if (this.settings.controlMode === 'mousestick' && !this.pilotMode) this.input.unlock();
            return;
        }
        const target = this.pilotMode ? this.pilotMode.pos : this.player.pos;
        const off = _v.subVectors(this.camera.position, target);
        this.photo = { yaw: Math.atan2(off.x, off.z), pitch: Math.asin(clamp(off.y / Math.max(off.length(), 1), -0.95, 0.95)), dist: clamp(off.length(), 8, 400), target: target.clone() };
        this.hideHud = true;
        this.world.clearFlash();
        this.input.lock();
    }

    onAction(a) {
        // the war plug-ins see actions first (the command menu takes the digits while it's open, the map Esc…)
        if (this.state === 'playing' && !this.photo) for (const s of this.systems) if (s.onAction && s.onAction(a)) return;
        if (a === 'photo' && (this.state === 'playing' || this.photo)) { this.togglePhoto(); return; }
        if (this.photo && a !== 'pause' && a !== 'lockLost') return; // frozen: no flying while taking pictures
        if (a === 'lockLost') {
            if (this.state === 'playing' && (this.settings.controlMode !== 'mousestick' || this.pilotMode)) this.pause(true);
            return;
        }
        if (a === 'pause') {
            if (document.querySelector('.modal.show') && this.state === 'paused') { document.querySelectorAll('.modal.show').forEach(m => m.classList.remove('show')); return; }
            if (this.state === 'playing') this.pause(true);
            else if (this.state === 'paused') this.pause(false);
            return;
        }
        if (a === 'click' && (this.state === 'playing') && (this.settings.controlMode !== 'mousestick' || this.pilotMode)) this.input.lock();
        if (this.state !== 'playing') return;
        if (this.pilotMode) {
            if (a === 'camera') this.cameraMode = this.cameraMode === 'cockpit' ? 'chase' : 'cockpit';
            return;
        }
        if (this.groundStart) return; // driving / walking: keys are read directly
        if (!this.player || !this.player.alive) return;
        const p = this.player;
        switch (a) {
            case 'camera': {
                const i = CAMERA_MODES.indexOf(this.cameraMode);
                this.cameraMode = CAMERA_MODES[(i + 1) % CAMERA_MODES.length];
                this.cineT = 0;
                break;
            }
            case 'target': this.cycleTarget(); break;
            case 'weapon': this.selectSlot(this.slot + 1); break;
            // (the jet's 1st … 4th weapon, whatever its loadout makes them)
            case 'slot1': this.selectNth(0); break;
            case 'slot2': this.selectNth(1); break;
            case 'slot3': this.selectNth(2); break;
            case 'slot4': this.selectNth(3); break;
            case 'thr1': case 'thr2': case 'thr3': case 'thr4': case 'thr5':
            case 'thr6': case 'thr7': case 'thr8': case 'thr9': case 'thr10': {
                // 1 = idle … 9 = full military power, 0 (10) = afterburner
                const n = parseInt(a.slice(3), 10);
                p.controls.throttle = n >= 10 ? 1 : ((n - 1) / 8) * 0.9;
                this.throttleStep = n;
                this.throttleStepT = this.time;
                this.audio.tick(500 + n * 60, 0.06, 0.04);
                break;
            }
            case 'nvg':
                this.nvg = !this.nvg;
                this.onNvg && this.onNvg(this.nvg);
                this.addFeed(this.nvg ? 'NIGHT VISION ON' : 'NIGHT VISION OFF', '#5dffa0');
                this.audio.tick(1400, 0.08, 0.06);
                break;
            case 'autoland':
                if (this.autopilot.active === 'land') this.autopilot.disengage('AUTOPILOT OFF');
                else this.autopilot.land();
                break;
            case 'autotakeoff':
                if (this.autopilot.active === 'takeoff') this.autopilot.disengage('AUTOPILOT OFF');
                else this.autopilot.takeoff();
                break;
            case 'spoilers':
                this.input.spoilersOn = !this.input.spoilersOn;
                this.addFeed(this.input.spoilersOn ? 'SPOILERS OUT' : 'SPOILERS IN', '#5dffa0');
                this.audio.tick(250, 0.12, 0.25);
                break;
            case 'flaps':
                p.flaps = (p.flaps + 1) % 3;
                this.addFeed('FLAPS ' + ['UP', 'HALF', 'FULL'][p.flaps], '#5dffa0');
                this.audio.tick(300, 0.12, 0.3);
                break;
            case 'eject':
                if (p.spec.category === 'drone') this.addFeed('UNMANNED — NOBODY ON BOARD TO EJECT', '#ff9f5a');
                else if (!hasEjectionSeat(p.spec)) this.addFeed('NO EJECTION SEAT IN A ' + p.spec.name.toUpperCase() + ' — LAND, STOP, THEN E TO CLIMB OUT', '#ff9f5a');
                else if (this.time - (this.lastEjectPress || -9) < 0.6) this.ejectPlayer();
                else { this.lastEjectPress = this.time; this.addFeed('PRESS J AGAIN TO EJECT', '#ff4a3d'); }
                break;
            case 'spawn':
                if (this.mode === 'sandbox' || this.mode === 'freeflight') { this.spawnEnemies(1); this.addFeed('BANDIT SPAWNED', '#ff9f5a'); }
                break;
            case 'loadout':
                if (p.onGround && p.speed < 3 && this.atFriendlyPad(p)) this.cycleLoadout();
                break;
            case 'confirm':
                if (p.bellied && p.speed < 2) this.respawnPlayer();
                break;
            case 'missile':
                if (p.bellied) break;
                if (this.camHold.on) { this.leaveMissileCam(); break; } // (watching a missile: back to the jet first)
                this.firePlayerMissile(); break;
            case 'flares': this.weapons.dropFlares(p, this.time); break;
            case 'gear':
                if (p.bellied) break;
                if (p.fixedGear) { this.addFeed('FIXED GEAR', '#ffc23f'); break; }
                p.gear = !p.gear;
                this.addFeed(p.gear ? 'GEAR DOWN' : 'GEAR UP', '#5dffa0');
                this.audio.tick(400, 0.15, 0.2);
                break;
            case 'hook':
                if (!p.hookMesh) { this.addFeed('NO TAILHOOK ON THIS AIRCRAFT', '#ffc23f'); break; }
                p.hook = !p.hook;
                this.addFeed(p.hook ? 'HOOK DOWN' : 'HOOK UP', '#5dffa0');
                this.audio.tick(300, 0.15, 0.2);
                break;
            case 'help': this.onHelp && this.onHelp(); break;
            case 'missilecam': {
                const mine = this.weapons.missiles.filter(m => m.owner === p && m.kind !== 'rkt');
                this.missileCam = this.missileCam ? null : mine[mine.length - 1] || null;
                if (!this.missileCam && !mine.length) this.addFeed('NO MISSILE IN FLIGHT', '#9fb2c4');
                break;
            }
        }
    }

    // back from a missile camera (K's or a strike's) to the jet
    leaveMissileCam(msg = null) {
        this.missileCam = null; this.missileCamHold = 0;
        if (this.strikes) this.strikes.cam = null;
        if (msg) this.addFeed(msg, '#ffc23f');
    }

    pause(on) {
        if (this.mp && this.mp.active) return this.mp.menu(on); // multiplayer: the menu comes up, the world goes on
        this.state = on ? 'paused' : 'playing';
        this.onPause && this.onPause(on);
        this.input.consumeMouse();
        if (on) {
            this.world.clearFlash();
            this.input.freeMouse = false;
            this.input.unlock();
            try { window.speechSynthesis && speechSynthesis.cancel(); } catch (e) { /* ignore */ }
        } else {
            document.querySelectorAll('.modal.show').forEach(m => m.classList.remove('show'));
            if (this.settings.controlMode !== 'mousestick' || this.pilotMode) this.input.lock();
        }
    }

    firePlayerMissile() {
        const p = this.player;
        const slot = this.slotDef, W = this.slotW;
        if (!(p[slot.ammo] > 0)) { this.audio.tick(200, 0.1, 0.1); this.addFeed('NO ' + slot.label + ' LEFT — X TO SWITCH', '#ffc23f'); return; }
        const locked = this.lockProgress >= 1 && this.lockTarget && this.engageable(this.lockTarget) ? this.lockTarget : null;
        if (slot.drop) {
            if (this.time - p.lastMissile < (slot.key === 'buster' ? 0.6 : slot.key === 'moab' ? 0.4 : 0.25) || p.onGround) return;
            p.lastMissile = this.time;
            // a guided bomb takes the lock: the laser's spot, or the GPS point
            this.weapons.dropBomb(p, slot.key, slot.key === 'gbu' ? locked : null);
            if (this.mode !== 'sandbox') p[slot.ammo]--;
            if (slot.key === 'gbu' && !locked) this.addFeed(W.short + ' — NO TARGET: FALLING FREE', '#ffc23f');
            return;
        }
        if (slot.key === 'rkt') {
            if (this.time - p.lastMissile < 0.35) return;
            p.lastMissile = this.time;
            const n = Math.min(W.salvo || 4, p.rockets);
            for (let i = 0; i < n; i++) this.weapons.fireMissile(p, null, 'rkt');
            p.rockets -= n;
            this.audio.whoosh(0.35);
            this.shake = Math.max(this.shake, 0.3);
            return;
        }
        if (this.time - p.lastMissile < 0.6) return;
        p.lastMissile = this.time;
        this.weapons.fireMissile(p, locked, slot.kind);
        p[slot.ammo]--;
        // (an anti-ship missile or a HARM without a lock looks for its own target ahead of it)
        if (!locked) this.addFeed(slot.vs === 'ship' || slot.vs === 'emitter' ? W.short + ' — NO LOCK: SEARCHING AHEAD' : 'NO LOCK — UNGUIDED', '#ffc23f');
        else if (W.seeker === 'sarh') this.addFeed(W.short + ' — SEMI-ACTIVE: KEEP HIM IN FRONT', '#9fd4ff');
        else if (W.seeker === 'laser') this.addFeed(W.short + ' — LASING: KEEP IT IN SIGHT', '#9fd4ff');
        if (p[slot.ammo] === 0) this.addFeed(slot.label + ' EMPTY — PRESS X', '#ffc23f');
    }

    // can the selected weapon lock t (an AAM: aircraft; a Maverick or a bomb: the ground; a Harpoon: ships; a HARM:
    // a radar that's on)?
    engageable(t, key = this.slotDef.key) {
        const war = this.war;
        return canEngage(key, t, war && war.rec && t.isGround ? emitterOf(t, war.rec(t)) : null);
    }

    atFriendlyPad(p) {
        const rw = isOnRunway(p.pos.x, p.pos.z);
        return (rw && !p.deck && (this.side === 'blue' ? rw.friendly : !rw.friendly && !rw.civil)) || (p.deck && p.deck.team === this.side);
    }

    // Hostiles: enemy aircraft and ground targets. Auto-select and the T cycle take these first.
    candidates() {
        const out = [];
        const side = this.side;
        for (const a of this.aircraft) if (a.alive && a.team !== side && !a.onGround) out.push(a);
        if (this.ground) for (const t of this.ground.targets) if (t.alive && !t.hidden && t.team !== side && (!t.isBridge || t.objective)) out.push(t); // (hidden: not found yet)
        // enemy cruise missiles our side has seen (the AWACS: airsupport.js) can be locked and shot down
        if (this.strikes) for (const m of this.strikes.missiles) if (m.alive && m.team !== side && m.detected && m.kind === 'cruise') out.push(m);
        return out;
    }

    // the ground under a camera: the terrain, or a tunnel's floor when the camera is inside one (underground.js)
    camGround(x, z, y) {
        const f = this.underground ? this.underground.floorAt(x, z, y) : null;
        return f ?? terrainHeight(x, z);
    }

    // Neutral air traffic (softtargets.js: the airbase helicopters, airliners, transports): lockable with T after
    // every hostile, never auto-selected. Only airborne ones — not the jets taxiing or parked at the airports.
    neutralCandidates(maxD = 10000) {
        const p = this.player, out = [];
        if (!p) return out;
        for (const t of AIR_TARGETS) {
            if (!t.alive || t.done || t.pos.distanceToSquared(p.pos) > maxD * maxD) continue;
            if (t.pos.y - Math.max(terrainHeight(t.pos.x, t.pos.z), 0) < 15) continue;
            out.push(t);
        }
        return out;
    }

    isNeutral(t) { return !!t && AIR_TARGETS.includes(t); }

    // T: the next target — the ones the selected weapon can take first (out to its range: a Harpoon's ships 28 km
    // off), then the other hostiles, then neutral air traffic
    cycleTarget() {
        const p = this.player;
        const fwd = p.getForward(_v);
        const rank = (arr, maxD) => arr
            .map(t => ({ t, d: t.pos.distanceTo(p.pos), dot: _v2.subVectors(t.pos, p.pos).normalize().dot(fwd) }))
            .filter(o => o.d < maxD)
            .sort((a, b) => b.dot - a.dot);
        const all = this.candidates(), slot = this.slotDef, reach = Math.max(15000, this.slotW.range || 0);
        const fit = slot.vs ? all.filter(t => this.engageable(t)) : all;
        const list = [...rank(fit, reach), ...(slot.vs ? rank(all.filter(t => !fit.includes(t)), 15000) : []), ...rank(this.neutralCandidates(), 10000)];
        if (!list.length) { this.lockTarget = null; this.addFeed('NO TARGETS IN RANGE', '#9fb2c4'); return; }
        const i = list.findIndex(o => o.t === this.lockTarget);
        const t = this.lockTarget = list[(i + 1) % list.length].t;
        this.lockAuto = false;
        this.lockProgress = 0;
        this.audio.tick(1200, 0.08, 0.04);
        if (this.isNeutral(t)) this.addFeed('TARGET: ' + t.name.toUpperCase() + ' — NEUTRAL', '#cfd8e0');
    }

    updateTargeting(dt) {
        const p = this.player;
        const fwd = p.getForward(_v);
        const slot = this.slotDef, W = this.slotW, wr = W.range || 0;
        let t = this.lockTarget;
        if (t && (!t.alive || t.done || t.exploded || t.pos.distanceTo(p.pos) > Math.max(16000, wr * 1.1))) { t = this.lockTarget = null; this.lockProgress = 0; }
        // a target picked for us that this weapon can't take (a SAM site with the AIM-9 selected): pick again
        if (t && this.lockAuto && slot.vs && !this.engageable(t)) { t = this.lockTarget = null; this.lockProgress = 0; }
        if (!t) {
            // auto-select the target nearest the nose — one the selected weapon can lock, out to its range; for the
            // gun, rockets and bombs anything (rockets and bombs: the ground first)
            let best = null, bestS = -Infinity;
            const reach = slot.vs ? Math.max(12000, wr) : 12000, scale = Math.max(8000, slot.vs ? wr * 0.8 : 0);
            const groundFirst = slot.key === 'rkt' || slot.key === 'bomb';
            for (const c of this.candidates()) {
                const d = c.pos.distanceTo(p.pos);
                if (d > reach) continue;
                if (slot.vs && !this.engageable(c)) continue;
                const dot = _v2.subVectors(c.pos, p.pos).normalize().dot(fwd);
                const s = dot * 2 - d / scale + (slot.vs ? 0 : c.isGround ? (groundFirst ? 0.3 : -0.4) : 0);
                if (s > bestS) { bestS = s; best = c; }
            }
            t = this.lockTarget = best;
            this.lockAuto = true;
        }
        this.seeker.visible = false;
        if (!t) { this.lockProgress = 0; this.dropCue = null; return; }
        const rel = _v2.subVectors(t.pos, p.pos);
        const dist = rel.length();
        const dot = rel.divideScalar(dist).dot(fwd);
        const ammoOk = p[slot.ammo] > 0 && !W.unguided && !!slot.vs && this.engageable(t);
        // (a heat seeker or a TV / laser seeker can't lock through cloud or fog: weathersys.js checks its line of
        // sight; a bomb's target must be below the jet; a cruise missile takes one in any direction)
        const inCone = ammoOk && (W.lockCone < -0.99 || dot > W.lockCone) && dist < wr && !this.irBlocked && (!slot.drop || t.pos.y < p.pos.y - 50);
        // a guided bomb's cue: can it get there from here (weapons.js reach), 4 times a second
        if (slot.key === 'gbu' && ammoOk) {
            this.dropCueT = (this.dropCueT || 0) - dt;
            if (this.dropCueT <= 0 || !this.dropCue || this.dropCue.t !== t) { this.dropCueT = 0.25; this.dropCue = { t, ...this.weapons.bombReach(p, W, t.pos) }; }
        } else this.dropCue = null;
        if (inCone) this.lockProgress = Math.min(1, this.lockProgress + dt / W.lockTime);
        else this.lockProgress = Math.max(0, this.lockProgress - dt * 2);
        if (inCone || this.lockProgress > 0) {
            // seeker circle drifts from boresight toward the target
            const bs = this.hud.projectDir(fwd, this.camera, {});
            const tp = this.hud.project(t.pos, this.camera, {});
            if (bs.front && tp.front) {
                const k = Math.min(1, this.lockProgress * 1.2);
                this.seeker.x = lerp(bs.x, tp.x, k); this.seeker.y = lerp(bs.y, tp.y, k);
                this.seeker.visible = true;
            }
        }
    }

    // Flying into a town building or a helicopter / airliner: the aircraft is lost and so, mostly, is what it hit
    worldCollisions() {
        const bl = this.world.towns && this.world.towns.buildings;
        for (const a of this.aircraft) {
            if (!a.alive || a.falling || a.onGround || a.puppet) continue; // (a puppet's crash is its owner's to call: multiplayer.js)
            const r = a.hitRadius * 0.45;
            if (bl && a.pos.y < bl.maxTop + r) {
                const b = bl.at(a.pos.x, a.pos.y, a.pos.z, r);
                if (b) {
                    // flying into a house isn't "destroying" it: no points, no collateral penalty on top of the crash
                    bl.damage(b, 2000 + a.speed * 4, this, null);
                    if (a === this.player) this.addFeed('FLEW INTO A BUILDING', '#ff4a3d');
                    a.crash();
                    if (a.alive && b.alive) a.pos.y = Math.max(a.pos.y, b.top + 10); // sandbox bounce: out of the rubble
                    continue;
                }
            }
            for (const t of AIR_TARGETS) {
                if (!t.alive || t.pos.distanceToSquared(a.pos) > (t.radius * 0.8 + r) ** 2) continue;
                t.hit(1e4, this, a === this.player ? this.player : null);
                if (a === this.player) this.addFeed('MID-AIR COLLISION', '#ff4a3d');
                a.crash();
                break;
            }
        }
    }

    // ═════════════ Player control ═════════════
    // Stopped on the ground (after a crash landing, or just parked): climb out and walk
    // (on a carrier's deck too: the man on foot rides the deck, pilot.js)
    canClimbOut(p) { return !this.cockpitOnly && p.onGround && (p.deck ? p.relSpeed : p.speed) < 0.8 && p.controls.throttle < 0.06 && !p.catapult; } // (cockpitOnly: multiplayer)
    climbOut() {
        const p = this.player;
        const seat = this.wreckage.groundSeat(p);
        p.controls.throttle = 0; p.throttle = 0;
        this.addFeed('CLIMBED OUT', '#5dffa0');
        this.audio.tick(300, 0.12, 0.2);
        this.enterPilotMode(p, seat);
    }

    updatePlayer(dt, mouse) {
        const p = this.player;
        const eDown = this.input.down('KeyE');
        if (eDown && !this.prevE && this.canClimbOut(p)) { this.prevE = eDown; this.climbOut(); return; }
        this.prevE = eDown;
        const s = readStick(this.input, this.settings);
        const c = p.controls;
        const mode = this.settings.controlMode;
        // keyboard: a ramped virtual stick (tap = small precise input, hold = smooth build to full);
        // an analog pad / touch stick is used as-is. Both go through an expo curve for fine control near centre.
        const st = this.stick;
        for (const ax of ['pitch', 'roll', 'yaw']) st[ax] = s.analog ? s[ax] : rampAxis(st[ax], Math.sign(s[ax]), ax, dt, this.settings.stickResponse || 1);
        const k = { pitch: expo(st.pitch, STICK_EXPO.pitch), roll: expo(st.roll, STICK_EXPO.roll), yaw: expo(st.yaw, STICK_EXPO.yaw) };
        // pull travel spans the G available at this speed (see Aircraft.pitchAuthority): full stick = max AoA/G
        const auth = p.onGround ? 1 : p.pitchAuthority ?? 1;
        if (k.pitch > 0) k.pitch *= auth;

        this.input.freeMouse = mode === 'mouseaim' && !this.input.locked;
        if (mode === 'mouseaim' && !this.input.locked && this.input.mouse.seen && document.hasFocus()) {
            // no pointer lock: keep turning while the cursor rests near a screen edge
            const ex = this.input.mouse.x / window.innerWidth - 0.5, ey = this.input.mouse.y / window.innerHeight - 0.5;
            if (Math.abs(ex) > 0.4) mouse.dx += Math.sign(ex) * (Math.abs(ex) - 0.4) * 4000 * dt;
            if (Math.abs(ey) > 0.4) mouse.dy += Math.sign(ey) * (Math.abs(ey) - 0.4) * 4000 * dt;
        }
        if (mode === 'mouseaim') {
            // mouse rotates the aim direction; the autopilot flies toward it
            const sens = 0.0022 * this.settings.sensitivity;
            const up = _v.set(0, 1, 0);
            _q.setFromAxisAngle(up, -mouse.dx * sens);
            this.aimDir.applyQuaternion(_q);
            const right = _v2.crossVectors(this.aimDir, up).normalize();
            const pitchDelta = -mouse.dy * sens * (this.settings.invertPitch ? -1 : 1);
            const newDir = this.aimDir.clone().applyAxisAngle(right, pitchDelta);
            if (Math.abs(newDir.y) < 0.985) this.aimDir.copy(newDir);
            this.aimDir.normalize();
            if (p.onGround) {
                c.pitch = k.pitch; c.roll = k.roll; c.yaw = k.yaw;
                // on the runway, holding the mouse up rotates
                const fwd = p.getForward(_v3);
                if (this.aimDir.y > fwd.y + 0.08) c.pitch = Math.max(c.pitch, 1);
            } else {
                steerToward(p, this.aimDir, c, 1, true);
                if (s.manual) {
                    c.pitch = clamp(c.pitch * 0.2 + k.pitch, -1, 1);
                    c.roll = clamp(c.roll * 0.2 + k.roll, -1, 1);
                    // keyboard input carries the aim point along the flight path (what steerToward flies), led by
                    // how far the path still turns while the jet unloads — so on release it holds where you let go,
                    // instead of chasing a point up at the nose (AoA above the path) or bobbing back to a lagging one
                    const vd = _v3.copy(p.vel).normalize();
                    this.aimDir.copy(vd);
                    if (vd.dot(this.aimPrevVel) > 0.99) this.aimDir.addScaledVector(_v2.subVectors(vd, this.aimPrevVel), AIM_LEAD / Math.max(dt, 1e-3)).normalize();
                }
                c.yaw = clamp(c.yaw + k.yaw, -1, 1);
            }
        } else if (mode === 'mousestick') {
            // GeoFS-style: mouse position relative to screen centre is the stick
            const w = window.innerWidth, h = window.innerHeight;
            const mx = clamp((this.input.mouse.x - w / 2) / (w * 0.3), -1, 1);
            const my = clamp((this.input.mouse.y - h / 2) / (h * 0.3), -1, 1);
            const curve = (v) => Math.sign(v) * Math.pow(Math.abs(v), 1.6);
            this.mouseStick = { x: mx, y: my };
            c.roll = clamp(curve(mx) + k.roll, -1, 1);
            const my2 = curve(my) * (this.settings.invertPitch ? -1 : 1);
            c.pitch = clamp((my2 > 0 ? my2 * auth : my2) + k.pitch, -1, 1);
            c.yaw = k.yaw;
        } else {
            c.pitch = k.pitch; c.roll = k.roll; c.yaw = k.yaw;
            // mouse free-look in keyboard mode
            const fs = 0.004 * this.settings.sensitivity;
            this.freeLook.yaw = clamp(this.freeLook.yaw - mouse.dx * fs, -2.6, 2.6);
            this.freeLook.pitch = clamp(this.freeLook.pitch - mouse.dy * fs, -1.2, 1.4);
            if (mouse.dx || mouse.dy) this.freeLook.t = 1.2;
            this.freeLook.t -= dt;
            if (this.freeLook.t < 0) { this.freeLook.yaw = damp(this.freeLook.yaw, 0, 3, dt); this.freeLook.pitch = damp(this.freeLook.pitch, 0, 3, dt); }
        }
        this.aimPrevVel.copy(p.vel).normalize();
        // throttle
        c.throttle = clamp(c.throttle + s.throttleDelta * dt * 0.6 - mouse.wheel * 0.05, 0, 1);
        const tc = this.input.touch;
        if (tc && tc.throttle != null) { c.throttle = tc.throttle; tc.throttle = null; }
        if (tc && tc.active && mode !== 'keyboard') { c.pitch = k.pitch; c.roll = k.roll; } // touch flies like a stick
        if (p.onGround) {
            // Space = wheel brakes on the ground (guns still on LMB); B = spoilers
            p.airbrake = s.airbrake;
            p.wheelBrake = this.input.down('Space');
            s.fire = this.input.mouse.left;
            if (p.deck && c.throttle >= 0.89 && p.relSpeed < 5 && p.startCatapult()) {
                this.addFeed('CATAPULT!', '#5dffa0');
                this.shake = 1.2;
                this.audio.whoosh(0.8);
            }
        } else { p.airbrake = s.airbrake; p.wheelBrake = false; }
        // a plug-in flying for the pilot (the targeting pod's autopilot, sensors.js) has the last word on the controls
        for (const sy of this.systems) if (sy.flyJet) sy.flyJet(dt, p, s, mouse);
        // autopilot flies until the pilot touches the stick
        if (this.autopilot.active) {
            // accidental bumps only warn; sustained input takes control
            const ap = this.autopilot;
            const nudge = (mode !== 'keyboard' ? Math.abs(mouse.dx) + Math.abs(mouse.dy) : 0) + (s.manual ? 900 * dt : 0);
            ap.override = Math.max(0, (ap.override || 0) + nudge - 250 * dt);
            if (nudge > 0) ap.warnT = this.time;
            if (ap.override > 450) { ap.override = 0; ap.disengage('AUTOPILOT OFF — YOU HAVE CONTROL'); }
            else ap.update(dt, p);
        }
        // watching a missile (K, or a strike's camera): the jet holds itself and the stick waits; a fresh stick or
        // trigger press, or a new warning, brings the view back to the jet (autopilot.js CamHold)
        const watching = !!(this.missileCam || (this.strikes && this.strikes.cam)), ch = this.camHold;
        if (watching || ch.on || ch.blend > 0) {
            const r = ch.update(dt, p, c, { watching, press: s.manual || s.yaw !== 0 || s.fire, approach: !!this.autopilot.active || (p.gear && !p.fixedGear), pullUp: this.pullUp, now: this.time });
            if (r === 'hold') { st.pitch = st.roll = st.yaw = 0; if (p.speed > 1) this.aimDir.copy(p.vel).normalize(); s.fire = false; }
            else if (r) { this.leaveMissileCam(r === 'approach' ? (p.gear ? 'GEAR DOWN: NO MISSILE CAMERA ON APPROACH' : 'AUTOPILOT FLYING: NO MISSILE CAMERA') : null); this.holdFire = s.fire; }
        }
        if (this.holdFire) { if (s.fire) s.fire = false; else this.holdFire = false; } // (the trigger that brought the view back doesn't fire)
        if (this.mode === 'sandbox') {
            // (the sandbox never runs dry: every store the jet carries stays topped up a little)
            if (p.spec.gun) p.ammo = p.spec.gun.ammo; p.fuel = 1; p.flameout = false; p.health = p.maxHealth; p.flares = Math.max(p.flares, 5);
            for (const k in p.stores) { const c = CLASS[k]; p[c.ammo] = Math.max(p[c.ammo] | 0, Math.min((p.loadCounts && p.loadCounts[k]) || 1, SANDBOX_KEEP[k] ?? 2)); }
        }
        this.firing = s.fire;
        if (s.fire && p.spec.gun && p.ammo > 0) {
            this.shots += this.weapons.fireGun(p, this.time);
            this.shake = Math.max(this.shake, 0.12);
        }

        // G effects
        const g = p.gLoad;
        if (g > 7.2) this.gloc = Math.min(1, this.gloc + (g - 7.2) * 0.09 * dt);
        else if (g < -2.5) { this.gloc = Math.min(1, this.gloc + (-2.5 - g) * 0.15 * dt); this.redout = true; }
        else { this.gloc = Math.max(0, this.gloc - (g < 5 ? 0.45 : 0.1) * dt); if (this.gloc < 0.05) this.redout = false; }
        if (!this.settings.gEffects) this.gloc = 0;

        // ground proximity warning
        let pull = false;
        if (!p.onGround && p.gearAnim < 0.5) {
            for (const t of [2, 4]) {
                _v.copy(p.pos).addScaledVector(p.vel, t);
                if (_v.y < Math.max(terrainHeight(_v.x, _v.z), 0) + 30) pull = true;
            }
        }
        this.pullUp = pull;

        // cloud whiteout
        this.whiteout = damp(this.whiteout, this.world.cloudDensityAt(this.camera.position) * 0.9, 4, dt);

        // repair / rearm / refuel on a friendly runway or carrier deck
        if (p.onGround && p.speed < 3 && !p.bellied && this.atFriendlyPad(p)) {
            this.rearmT = (this.rearmT || 0) + dt;
            if (this.rearmT > 1) {
                if (this.mode !== 'survival') p.health = Math.min(p.maxHealth, p.health + 30 * dt); // survival: no repairs
                p.refuel(dt * 0.15);
                if (this.rearmT > 4 && !this._rearmDone) { this._rearmDone = true; this.rearm(p); this.addFeed('REARMED & REFUELLED — L: CHANGE LOADOUT', '#5ab8ff'); this.audio.say('You are rearmed and refuelled.'); }
                if (!this._rearmMsg) { this._rearmMsg = true; this.addFeed(this.mode === 'survival' ? 'REFUELLING & REARMING (NO REPAIRS)…' : 'REPAIRING, REFUELLING & REARMING…', '#5ab8ff'); }
            }
        } else { this.rearmT = 0; this._rearmMsg = false; this._rearmDone = false; }
        // fuel callouts
        if (p.fuel < 0.2 && !this._bingo && !p.flameout && this.settings.fuel !== false && this.mode !== 'sandbox') { this._bingo = true; this.addFeed('BINGO FUEL — RETURN TO BASE', '#ffc23f'); this.audio.say('Bingo fuel. Return to base.'); }
        if (p.fuel > 0.3) this._bingo = false;
    }

    // ═════════════ Main update ═════════════
    // One step of the world: the player, the AI, weapons, the ground, the ships, the war and its plug-ins. update() runs
    // it once a frame (the sandbox's clock: none while paused, several at ×2 / ×4)
    simStep(dt, mouse) {
        this.time += dt;
        if (this.state === 'playing') this.missionTime += dt;
        const p = this.player;
        const pm = this.pilotMode;
        if (this.groundStart && this.state === 'playing') {
            this.groundStart.update(dt, mouse);
            this.firing = false;
        } else if (pm && this.state === 'playing') {
            // a room, a boat's helm or a vehicle's cab has the controls while you're in it (interiors.js)
            if (this.takeover) this.takeover.control(dt, mouse);
            else if (pm.alive) pm.update(dt, mouse);
            this.firing = false;
        } else if (this.state === 'playing' && p.alive) {
            // (held: the sandbox parks the jet where it is while you watch: sandbox.js)
            if (!p.held) { this.updatePlayer(dt, mouse); this.updateTargeting(dt); } else this.firing = false;
        } else if (p && p.isPlayer) {
            p.controls.throttle = 0;
            this.firing = false;
        }
        for (const a of this.aircraft) if (a.lockedBy) a.lockedBy.clear(); // lockers re-register each frame
        for (const a of this.aircraft) if (a.pilot && a.alive && !a.pilotDead) a.pilot.update(dt);
        for (const a of this.aircraft) if (!a.held) a.update(dt);
        this.worldCollisions();
        this.weapons.update(dt);
        this.ordnance.update(dt);
        this.infantry.update(dt);
        this.wreckage.update(dt);
        this.updateSeats();
        this.ground.update(dt);
        this.naval.update(dt);
        this.war.update(dt);
        for (const s of this.systems) if (s.update) s.update(dt);
        if (this.world.towns) { this.world.towns.update(dt, this.camera.position); this.world.towns.traffic.update(dt, this); }
        if (this.world.airbases) this.world.airbases.update(dt, this.world.towns && this.world.towns.traffic, this.wind, this.camera.position);
        if (this.world.airTraffic) this.world.airTraffic.update(dt);
        updateCharacters(dt);
        // the home carrier holds its course while someone is on approach with the gear down
        const cv = this.naval.homeCarrier, pl = this.player;
        if (cv && pl && pl.alive && !pl.onGround && pl.gear && cv.mesh.position.distanceToSquared(pl.pos) < 9000 * 9000) cv.straight = 4;
        this.updateMode(dt);

        // purge dead AI that finished exploding
        for (let i = this.aircraft.length - 1; i >= 0; i--) {
            const a = this.aircraft[i];
            if (a.exploded && a !== this.player) {
                a.remove();
                this.aircraft.splice(i, 1);
            }
        }
        for (const a of this.aircraft) if (a.lockedBy) for (const l of a.lockedBy) if (!l.alive) a.lockedBy.delete(l);
    }

    update(rawDt) {
        if (this.state === 'paused' || this.state === 'menu') return;
        if (this.photo) {
            // frozen world, free orbit camera: mouse orbits, wheel zooms
            const m = this.input.consumeMouse(), ph = this.photo, cam = this.camera;
            ph.yaw -= m.dx * 0.005; ph.pitch = clamp(ph.pitch + m.dy * 0.004, -1.4, 1.4);
            ph.dist = clamp(ph.dist * (1 + m.wheel * 0.08), this.pilotMode && this.pilotMode.walker ? 1.5 : 5, 1500); // (close in on a man on foot)
            cam.position.set(Math.sin(ph.yaw) * Math.cos(ph.pitch), Math.sin(ph.pitch), Math.cos(ph.yaw) * Math.cos(ph.pitch)).multiplyScalar(ph.dist).add(ph.target);
            cam.up.set(0, 1, 0); cam.lookAt(ph.target);
            cam.fov = damp(cam.fov, 50, 4, rawDt); cam.updateProjectionMatrix();
            this.cockpit.enabled = false;
            if (this.player) this.player.root.visible = !this.player.exploded;
            this.world.update(0, cam, ph.target, this.wind);
            this.audio.update(rawDt, null, { playing: false });
            return;
        }
        // brief slow-motion on kills
        if (this.slowmoT > 0) { this.slowmoT -= rawDt; this.timeScale = damp(this.timeScale, 0.3, 20, rawDt); }
        else this.timeScale = damp(this.timeScale, 1, 6, rawDt);
        const dt = rawDt * this.timeScale;
        const mouse = this.input.consumeMouse();
        // the sandbox's clock (sandbox.js): 0 holds the world still (the camera, the HUD and the map go on); 2 or 4 run it
        // in whole extra steps of the same size, so the flight models never see a bigger one
        const steps = this.simSpeed ?? 1;
        for (let i = 0; i < steps; i++) { this.subStep = i < steps - 1; this.simStep(dt, i ? NO_MOUSE : mouse); }
        this.subStep = false;
        if (!steps && this.tacmap) this.tacmap.update(0); // (the map draws in its update)
        const vdt = dt * steps; // how far the view's own effects move on
        const p = this.player;
        const pm = this.pilotMode;

        this.damageFlash = Math.max(0, this.damageFlash - vdt * 1.5);
        if (pm || !p || !p.alive || this.state !== 'playing') {
            this.gloc = Math.max(0, this.gloc - rawDt * 0.8);
            this.whiteout = Math.max(0, this.whiteout - rawDt * 2);
            this.pullUp = false;
        }
        this.shake = Math.max(0, this.shake - rawDt * 2.2);
        // blast waves arriving (shockShake): the jolt comes with the shock, after the flash
        for (let i = this.shocks.length - 1; i >= 0; i--) {
            const k = this.shocks[i];
            if (this.time < k.t) continue;
            this.shake = Math.min(Math.max(k.cap, this.shake), this.shake + k.a);
            this.shocks.splice(i, 1);
        }
        // buffet in a stall (the deeper past max AoA, the harder it shakes)
        const sd = this.player && this.player.alive && !this.pilotMode ? this.player.stallDepth || 0 : 0;
        if (sd > 0) this.shake = Math.max(this.shake, Math.min(0.6, 0.15 + sd * 0.5));
        if (this.state === 'dead') {
            this.deathT += rawDt;
            if (this.deathT > 4.5) {
                if (this.lives > 0) this.respawnPlayer();
                else this.gameOver(false);
            }
        }
        this.updateCamera(rawDt, mouse);
        // terrain detail follows you: on foot / in the Ready Room car too, not the parked jet
        this.world.update(vdt, this.camera, this.spectating ? this.camera.position : pm ? pm.pos : this.groundStart ? this.groundStart.focus : p ? p.pos : this.camera.position, this.wind);
        this.world.updateWeather(rawDt, this.camera, this);
        this.effects.update(vdt, this.camera, this.scene.fog, this.fxGround || (this.fxGround = (x, z) => Math.max(terrainHeight(x, z), 0) + craterAdj(x, z)));
        if (this.cockpit && this.cockpit.enabled && pm) this.cockpit.updateRifle(rawDt, this, this.camera, this.world, pm);
        else if (this.cockpit && this.cockpit.enabled && p && p.alive) this.cockpit.update(rawDt, this, this.camera, this.world);
        this.audio.update(rawDt, pm ? null : p, {
            playing: this.state === 'playing' || this.state === 'dead',
            cockpit: this.cameraMode === 'cockpit' || !!(this.indoors && this.indoors.sealed), // (walls muffle the world)
            firing: this.firing,
            seeking: this.lockTarget && this.lockProgress > 0 && this.lockProgress < 1,
            locked: this.lockProgress >= 1,
            missileIncoming: p && p.incoming.length > 0,
            spiked: p && p.lockedBy && p.lockedBy.size > 0,
            pullUp: this.pullUp,
            stall: p && p.stalling,
            scrape: p && p.bellied && p.alive ? Math.min(1, p.speed / 60) : 0,
        });
    }

    updateMode(dt) {
        if (this.state !== 'playing') return;
        // still on the ground in the Ready Room: the sortie hasn't started (missions that play out on foot still tick)
        if (this.groundStart && !(this.mission && this.mission.onFoot)) { this.outOfBounds = false; return; }
        const p = this.pilotMode ? { pos: this.pilotMode.pos, vel: this.pilotMode.seat.vel } : this.player;
        const enemiesAlive = this.aircraft.filter(a => a.team === 'red' && a.alive && !a.pilotDead).length;
        if (this.mode === 'dogfight') {
            if (enemiesAlive === 0) {
                if (this.waveBreak <= 0 && this.wave > 0) {
                    this.waveBreak = 6;
                    const bonus = 250 * this.wave;
                    this.score += bonus;
                    this.showBanner('WAVE ' + this.wave + ' CLEAR', 'Resupplied. Bonus +' + bonus, 3.5);
                    this.audio.say('Area clear. Rearming.');
                    if (this.player.alive && !this.pilotMode) {
                        this.rearm(this.player);
                        this.player.health = Math.min(this.player.maxHealth, this.player.health + this.player.maxHealth * 0.4);
                    }
                    this._lowHpCall = false;
                }
                this.waveBreak -= dt;
                if (this.waveBreak <= 0) this.nextWave();
            }
            this.objective = 'WAVE ' + this.wave + ' — HOSTILES: ' + enemiesAlive;
        } else if (this.mode === 'survival') {
            const want = Math.min(1 + Math.floor(this.missionTime / 35), 8);
            this.wave = want;
            this.spawnT = (this.spawnT ?? 3) - dt;
            if (enemiesAlive < want && this.spawnT <= 0) {
                this.spawnEnemies(1);
                this.spawnT = 4;
            }
            this.objective = 'SURVIVE — THREAT LEVEL ' + want;
            this.score += dt * 2; // fractional; the HUD and results round it
        } else if (this.mode === 'strike') {
            const rem = this.ground.remaining;
            this.objective = 'TARGETS REMAINING: ' + rem + ' / ' + this.ground.total;
            this.strikeCapT -= dt;
            if (this.strikeCapT <= 0 && enemiesAlive < 3) {
                this.strikeCapT = rand(50, 80);
                this.spawnEnemies(this.difficulty.skill > 0.7 ? 2 : 1, BASES[1]);
                this.addFeed('ENEMY FIGHTERS SCRAMBLING', '#ff9f5a');
            }
            if (rem === 0) {
                this.score += 2000;
                this.gameOver(true);
            }
        } else if (this.mode === 'naval') {
            const c = this.naval.enemyCarrier;
            const escorts = this.naval.ships.filter(x => x.team === 'red' && ['destroyer', 'cruiser', 'slava'].includes(x.type) && x.alive).length; // (the Slava too: it's the group's main SAM ship)
            this.objective = c && c.alive ? 'SINK THE CARRIER — HULL ' + Math.round(c.health / c.maxHealth * 100) + '% · ESCORTS ' + escorts : 'CARRIER SUNK';
            this.navalLaunchT -= dt;
            if (c && c.alive && this.navalLaunchT <= 0 && enemiesAlive < 4) {
                this.navalLaunchT = rand(55, 85);
                // deck launch: off a catapult when the naval plug-in runs the deck (navalops.js), else straight off
                // the bow at flying speed
                const e = new Aircraft(this, pick(['su35', 'su57', 'mig29', 'j20']), { team: 'red' });
                const pl = new Pilot(this, e, clamp(this.difficulty.skill + rand(-0.1, 0.1), 0.2, 1));
                pl.home = c.pos; pl.leash = 14000;
                this.aircraft.push(e);
                if (!(this.navalops && this.navalops.catapultLaunch(c, e))) {
                    const bow = c.toWorld(10, c.deckY + 12, -c.def.L * 0.55);
                    e.spawnAir(bow, c.heading, 0.35);
                    this.effects.smoke.emit(bow, _v.set(0, 5, 0), 3, 10, 30, [1, 1, 1], [0.9, 0.9, 0.9], 0.6, 0, 1, 2);
                }
                this.addFeed('ENEMY CARRIER LAUNCHING FIGHTERS', '#ff9f5a');
            }
            if (c && !c.alive && !this._navalWon) {
                this._navalWon = true;
                this.navalWinT = 6;
                this.score += 5000;
                this.showBanner('CARRIER SUNK', '+5000', 5, '#5dffa0');
            }
            if (this._navalWon) { this.navalWinT -= dt; if (this.navalWinT <= 0) this.gameOver(true); }
        } else if (this.mode === 'practice') {
            const tg = this.ground.targets.filter(t => !t.isShip && t.team === 'red');
            const left = tg.filter(t => t.alive).length + this.aircraft.filter(a => a.team === 'red' && a.alive).length;
            const total = tg.length + 4;
            this.objective = 'TARGETS ' + (total - left) + ' / ' + total + ' · ' + this.clockText();
            if (left === 0 && !this._practiceDone) {
                this._practiceDone = true;
                this.score += Math.max(500, Math.round(10000 - this.missionTime * 25));
                this.gameOver(true);
            }
        } else if (this.mode === 'freeflight') {
            this.objective = 'FREE FLIGHT — EXPLORE'; // (the Ready Room swaps in its own while you drive)
        } else if (this.mode === 'sandbox') {
            this.objective = 'SANDBOX — ` MAP: SPAWN · ORDERS · SCENARIOS — ⌫ WATCH — N: BANDIT';
        } else if (this.mode === 'rings' && this.rings && this.player.alive && !this.pilotMode) {
            const rc = this.rings;
            rc.update(dt);
            if (this.ringPrev && rc.check(this.ringPrev, p.pos)) {
                this.audio.uiConfirm();
                this.score += 100;
                if (rc.done) {
                    this.score += Math.max(500, Math.round(20000 - this.missionTime * 90));
                    this.showBanner('FINISH!', this.clockText(), 4, '#5dffa0');
                    this.gameOver(true);
                    return;
                }
                this.addFeed('RING ' + rc.next + ' / ' + rc.rings.length + ' · ' + this.clockText(), '#5dffa0');
            }
            this.ringPrev = (this.ringPrev || new THREE.Vector3()).copy(p.pos);
            const t = rc.target;
            this.navTarget = t ? { pos: t.pos, label: 'RING ' + (rc.next + 1) } : null;
            this.objective = 'RING ' + (rc.next + 1) + ' / ' + rc.rings.length + ' · ' + this.clockText();
        }
        if (this.mission) {
            this.mission.update && this.mission.update(this);
            if (this.mission.objective) this.objective = this.mission.objective(this, this.objective);
            let r = this.mission.check ? this.mission.check(this) : null;
            if (!r && this.lives <= 0) r = this.lastJetCheck(dt);
            if (r && this.state === 'playing') {
                this.gameOver(r === 'win');
                return;
            }
        }
        // soft combat boundary
        // (the heist's escape target, 22 km from Miramar, is outside the 30 km box on purpose)
        this.outOfBounds = !['freeflight', 'sandbox', 'naval', 'war', 'multiplayer'].includes(this.mode) && !(this.mission && this.mission.start === 'heist') && Math.hypot(p.pos.x, p.pos.z - (this.mode === 'strike' ? -8000 : 0)) > 30000;
        if (p.pos.y > 14000 && p.vel) p.vel.y -= 10 * dt;
    }

    // Missions on their last jet (one-life missions from the start): bailing out ends it, and so does losing the
    // airframe any other way — a belly landing writes it off, and walking away from it only works if you come back
    // to it (pilot.js won't let you board a different one)
    lastJetCheck(dt) {
        const pm = this.pilotMode, p = this.player;
        if (pm && !pm.seat.walkedOut) return 'lose';
        const jet = pm ? pm.from : p;
        if (!jet) return null;
        if (!jet.alive && pm) { this.showBanner('AIRFRAME LOST', 'Your jet was destroyed while you were out of it.', 5, '#ff4a3d'); return 'lose'; }
        if (jet.bellied && jet.speed < 2) {
            this.bellyT += dt;
            if (this.bellyT > 3.5) { this.showBanner('AIRFRAME WRITTEN OFF', 'One jet, one life — that was it.', 5, '#ff4a3d'); return 'lose'; }
        } else this.bellyT = 0;
        return null;
    }

    gameOver(victory) {
        if (victory && this.mission) this.score += 1500 + (this.lives > 0 ? 500 * this.lives : 0);
        this.state = 'over';
        this.input.unlock();
        const acc = this.shots ? Math.round((this.hits / this.shots) * 100) : 0;
        this.onGameOver && this.onGameOver({
            victory, score: Math.round(this.score), kills: this.kills, wave: this.wave, time: this.clockText(),
            accuracy: acc, missiles: this.missilesFired, missileHits: this.missileHits, groundKills: this.groundKills, collateral: this.collateral,
            mode: this.mission ? 'missions' : this.mode, aircraft: this.aircraftId,
            mission: this.mission ? this.mission.title : null, missionId: this.missionId, daily: this.isDaily, seconds: this.missionTime,
            reason: victory ? 'victory' : this.lastDeath || 'ended', // for the results title: 'shot down' | 'crashed' | 'killed in action' | 'ended'
        });
        if (victory) this.audio.say(this.mission ? 'Mission accomplished. Outstanding work.' : this.mode === 'war' ? 'Sortie complete. Good work out there.' : 'Mission complete. All targets destroyed. Return to base.', true);
        else if (this.mission) this.audio.say('Mission failed.', true);
    }

    // ═════════════ Camera ═════════════
    updateCamera(dt, mouse) {
        const cam = this.camera, p = this.player;
        if (!p) return;
        for (const s of this.systems) if (s.updateCamera && s.updateCamera(cam, dt, mouse)) return;
        const pm = this.pilotMode;
        if (this.groundStart) {
            p.root.visible = true;
            if (this.cockpit) this.cockpit.enabled = false;
            this.groundStart.updateCamera(cam, dt);
            return;
        }
        if (pm && pm.thirdPerson && !(pm.hijackT > 0)) {
            // third person: behind and above you (the canopy fills the top of the frame), aim at the crosshair
            p.root.visible = !p.exploded;
            this.cockpit.enabled = false;
            const under = !pm.walker;
            // on foot: over the right shoulder (so the crosshair isn't on your own head), closer when aiming
            const ads = pm.adsK || 0, k = ads * ads * (3 - 2 * ads);
            const target = _v.copy(pm.pos).add(_v2.set(0, under ? 3.5 : 1.6 + k * 0.05, 0));
            if (!under) target.add(_v2.set(Math.cos(pm.yaw), 0, -Math.sin(pm.yaw)).multiplyScalar(0.55 + k * 0.1));
            const dist = under ? 17 : 4.6 - k * 2.4;
            const dir = pm.viewDir(_v2);
            const want = _v3.copy(target).addScaledVector(dir, -dist).add(new THREE.Vector3(0, under ? 1.5 : 0.5 - k * 0.25, 0));
            if (this.underground) this.underground.clampCamera(want, target);
            const gy = Math.max(this.camGround(want.x, want.z, want.y), 0) + 0.5;
            if (want.y < gy) want.y = gy;
            // don't back the camera into a wall
            const bl = this.world.towns && this.world.towns.buildings;
            if (!under && bl && bl.at(want.x, want.y, want.z, 0.3)) {
                for (let s = 0.85; s > 0.1; s -= 0.15) { const q = _v2.lerpVectors(target, want, s); if (!bl.at(q.x, q.y, q.z, 0.3)) { want.copy(q); break; } }
            }
            if (!this._tpInit) cam.position.copy(want); else cam.position.lerp(want, Math.min(1, dt * 12));
            this._tpInit = true;
            cam.quaternion.setFromEuler(new THREE.Euler(pm.pitch + pm.recoil, pm.yaw, 0, 'YXZ'));
            cam.fov = damp(cam.fov, pm.fov ?? 66, 8, dt);
            cam.updateProjectionMatrix();
            return;
        }
        this._tpInit = false;
        if (pm) {
            p.root.visible = !p.exploded;
            this.cockpit.enabled = true;
            const head = pm.headPos(_v);
            if (pm.hijackT > 0 && pm.hijackTarget) {
                const k = 1 - pm.hijackT / 0.7;
                const tgt = _v2.copy(pm.hijackTarget.rig.cockpit).applyMatrix4(pm.hijackTarget.model.matrixWorld);
                head.lerp(tgt, k * k);
            }
            cam.position.copy(head);
            cam.quaternion.setFromEuler(new THREE.Euler(pm.pitch + pm.recoil, pm.yaw, 0, 'YXZ'));
            cam.fov = damp(cam.fov, pm.fov ?? 72, 10, dt);
            cam.updateProjectionMatrix();
            return;
        }
        const L = Math.max(p.spec.length, 12);
        let fov = 60;
        let mode = this.state === 'dead' || this.state === 'over' ? 'death' : this.cameraMode;
        if (this.missileCam) {
            const m = this.missileCam;
            if (this.weapons.missiles.includes(m)) { this.lastMissileCamPos = m.pos.clone(); mode = 'missile'; this.missileCamHold = 1.2; }
            else if (this.missileCamHold > 0) { this.missileCamHold -= dt; mode = 'missile'; }
            else this.missileCam = null;
        }
        if (mode === 'missile') {
            p.root.visible = !p.exploded;
            if (this.cockpit) this.cockpit.enabled = false;
            const m = this.missileCam;
            const alive = this.weapons.missiles.includes(m);
            const dir = alive ? _v3.copy(m.vel).normalize() : _v3.set(0, 0, -1).applyQuaternion(cam.quaternion);
            const tgt = m.target && m.target.pos ? m.target.pos : null;
            if (alive) cam.position.copy(m.pos).addScaledVector(dir, -14).add(_v.set(0, 3, 0));
            cam.up.set(0, 1, 0);
            if (tgt && alive) cam.lookAt(tgt); else cam.lookAt(_v2.copy(this.lastMissileCamPos || cam.position).addScaledVector(dir, 50));
            cam.fov = damp(cam.fov, 55, 4, dt);
            cam.updateProjectionMatrix();
            return;
        }
        p.root.visible = !p.exploded && mode !== 'cockpit';
        const holdLook = this.input.down('KeyC') && this.lockTarget;
        // L: hold to look behind — except stopped on a friendly pad, where it changes the loadout
        const lookBack = this.input.down('KeyL') && !(p.onGround && p.speed < 3 && this.atFriendlyPad(p));

        if (mode === 'cockpit') {
            const eye = _v.copy(p.rig.cockpit).applyMatrix4(p.model.matrixWorld);
            cam.position.copy(eye);
            // head look: padlock target, mouse-aim direction, or free look
            let yaw = 0, pitch = 0;
            if (holdLook || lookBack || this.settings.controlMode === 'mouseaim' || this.settings.controlMode === 'keyboard') {
                let dirW = null;
                if (holdLook) dirW = _v2.subVectors(this.lockTarget.pos, eye).normalize();
                else if (lookBack) dirW = _v2.copy(p.getForward(_v3)).negate().add(_v3.set(0, 0.3, 0)).normalize();
                else if (this.settings.controlMode === 'mouseaim') dirW = this.aimDir;
                if (dirW) {
                    const local = _v3.copy(dirW).applyQuaternion(_q.copy(p.quat).invert());
                    yaw = Math.atan2(-local.x, -local.z);
                    pitch = Math.asin(clamp(local.y, -1, 1));
                    if (this.settings.controlMode === 'mouseaim' && !holdLook && !lookBack) { yaw *= 0.35; pitch *= 0.35; }
                } else { yaw = this.freeLook.yaw; pitch = this.freeLook.pitch; }
            }
            this.cockpit.headLook.yaw = damp(this.cockpit.headLook.yaw, clamp(yaw, -2.7, 2.7), 8, dt);
            this.cockpit.headLook.pitch = damp(this.cockpit.headLook.pitch, clamp(pitch, -0.8, 1.3), 8, dt);
            fov = 72;
            this.cockpit.enabled = true;
        } else {
            if (this.cockpit) this.cockpit.enabled = false;
            if (mode === 'death') {
                // slow orbit around the wreck
                this.deathOrbit = (this.deathOrbit || 0) + dt * 0.35;
                const chute = p.ejectSeat && this.deathT > 1.8 ? p.ejectSeat.root.position : null;
                const target = chute || p.pos;
                const r = chute ? 22 : 60 + (this.deathT || 0) * 12;
                _v.set(Math.cos(this.deathOrbit) * r, chute ? 6 : 25 + (this.deathT || 0) * 6, Math.sin(this.deathOrbit) * r).add(target);
                const gh = Math.max(terrainHeight(_v.x, _v.z), 0) + 10;
                if (_v.y < gh) _v.y = gh;
                cam.position.lerp(_v, 1 - Math.exp(-3 * dt));
                cam.up.set(0, 1, 0);
                cam.lookAt(target);
                cam.fov = damp(cam.fov, 55, 3, dt);
                cam.updateProjectionMatrix();
                return;
            }
            if (mode === 'cinematic') {
                // fly-by camera: park ahead of the jet and let it pass
                this.cineT = (this.cineT || 0) - dt;
                if (this.cineT <= 0 || cam.position.distanceTo(p.pos) > 900) {
                    this.cineT = 4.5;
                    const fwd = p.getForward(_v3);
                    this.cinePos = p.pos.clone().addScaledVector(p.vel, 2.2).add(_v2.set(rand(-40, 40), rand(-10, 25), rand(-40, 40)));
                    const gh = Math.max(terrainHeight(this.cinePos.x, this.cinePos.z), 0) + 8;
                    if (this.cinePos.y < gh) this.cinePos.y = gh;
                    void fwd;
                }
                cam.position.copy(this.cinePos);
                cam.up.set(0, 1, 0);
                cam.lookAt(p.pos);
                const dist = cam.position.distanceTo(p.pos);
                cam.fov = clamp(2 * Math.atan(L * 1.6 / dist) * 180 / Math.PI, 10, 60);
                cam.updateProjectionMatrix();
                return;
            }
            const far = mode === 'far';
            const back = far ? L * 4.2 + 30 : L * 1.55 + 14;
            // (on a carrier's deck a little higher: from the usual height the raised blast deflector behind the
            // catapult hid the jet's lower half; eased back once it's off the deck)
            this.deckCamLift = damp(this.deckCamLift || 0, p.onGround && p.deck ? 5 : 0, 1.5, dt);
            // (firing the gun nose-down, a strafe: the camera rises over the jet so the rounds' splashes ahead show above
            // its tail instead of behind it; eased back once the burst ends)
            const strafing = this.firing && p.spec && p.spec.gun && p.alive && p.getForward(_v3).y < -0.12 ? 1 : 0;
            this.gunCamLift = damp(this.gunCamLift || 0, far ? 0 : strafing, strafing ? 3 : 1.2, dt);
            const height = (far ? L * 1.1 + 10 : L * 0.3 + 3.5) + this.deckCamLift + this.gunCamLift * (L * 0.55 + 6);
            let targetQ;
            if (this.settings.controlMode === 'mouseaim' && !holdLook) {
                // camera looks along the aim direction (horizon stays level)
                _m.lookAt(_v.set(0, 0, 0), this.aimDir, _v2.set(0, 1, 0));
                targetQ = _q.setFromRotationMatrix(_m);
                this.camQuat.slerp(targetQ, 1 - Math.exp(-14 * dt));
            } else if (holdLook) {
                const to = _v2.subVectors(this.lockTarget.pos, p.pos).normalize();
                _m.lookAt(_v.set(0, 0, 0), to, _v3.set(0, 1, 0).applyQuaternion(p.quat));
                targetQ = _q.setFromRotationMatrix(_m);
                this.camQuat.slerp(targetQ, 1 - Math.exp(-8 * dt));
            } else {
                // chase with slight lag; free-look offsets
                targetQ = _q.copy(p.quat);
                if (this.freeLook.yaw || this.freeLook.pitch) {
                    targetQ.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(this.freeLook.pitch, this.freeLook.yaw, 0, 'YXZ')));
                }
                if (lookBack) targetQ.multiply(new THREE.Quaternion().setFromAxisAngle(_v.set(0, 1, 0), Math.PI));
                this.camQuat.slerp(targetQ, 1 - Math.exp(-9 * dt));
            }
            const offset = _v.set(0, height, back).applyQuaternion(this.camQuat);
            const desired = _v2.copy(p.pos).add(offset);
            // (in a tunnel the camera stays in it: closer, never up through the rock)
            if (this.underground) this.underground.clampCamera(desired, p.pos);
            // keep above terrain and the waves
            const gh = Math.max(this.camGround(desired.x, desired.z, desired.y), desired.y < WATER.maxCrest + 4 ? waterHeight(desired.x, desired.z) : 0) + 3;
            if (desired.y < gh) desired.y = gh;
            if (this.naval.ships.length) this.naval.clearOfIslands(desired, p.pos); // (never inside a carrier's island)
            cam.position.copy(desired);
            cam.quaternion.copy(this.camQuat);
            // look slightly above the jet so it sits in the lower third
            // (strafing, less of that: the camera is higher, and the splashes ahead must stay in the frame above the jet)
            cam.rotateX(-Math.atan2(height * 0.55, back) * (1 - 0.45 * (this.gunCamLift || 0)));
            fov = 58 + clamp((p.speed - 150) / 300, 0, 1) * 14 + (p.afterburner ? 3 : 0);
        }
        // shake
        const sh = this.shake + (p.afterburner && this.cameraMode !== 'cockpit' ? 0.04 : 0) + (p.speed > 380 ? 0.03 : 0);
        if (sh > 0.001) {
            // (smooth: a few incommensurate sines, a jolt rather than a jitter; a big one sways slower as well)
            const t = this.time, k = sh * Math.min(1, 0.4 + sh * 0.6);
            cam.rotateX(k * 0.0065 * (Math.sin(t * 29.3) * 0.6 + Math.sin(t * 17.1 + 1.3) * 0.4 + Math.sin(t * 5.3 + 0.4) * 0.5 * Math.min(1, sh)));
            cam.rotateY(k * 0.0065 * (Math.sin(t * 25.7 + 0.7) * 0.6 + Math.sin(t * 13.9 + 2.1) * 0.4 + Math.sin(t * 4.1 + 2.2) * 0.5 * Math.min(1, sh)));
            cam.rotateZ(k * 0.004 * (Math.sin(t * 21.1 + 2.9) * 0.6 + Math.sin(t * 3.7) * 0.4));
        }
        cam.fov = damp(cam.fov, fov, 4, dt);
        cam.updateProjectionMatrix();
    }
}

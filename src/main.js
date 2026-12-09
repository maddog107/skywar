// ═══════════════════════════════════════════════════════════════
// SKYWAR — bootstrap, render pipeline, menu, main loop
// ═══════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { PostFX, ScenePass } from './postfx.js'; // [postfx] AO, water SSR, motion blur, DOF, flare, FXAA, adaptive resolution
import { NightFX } from './nightfx.js'; // [night] glow in the air round lights, rain on the canopy, night-vision goggles
import { ShockPass } from './shockfx.js';
import { AIRCRAFT, MODES, DIFFICULTY, TIMES, hangarStats } from './config.js';
import { World, BASES, terrainHeight } from './world.js';
import { Effects } from './effects.js';
import { Audio } from './audio.js';
import { Input } from './input.js';
import { HUD } from './hud.js';
import { Cockpit } from './cockpit.js';
import { Game, LOADOUT_LABELS } from './game.js';
import { loadoutOf, armAircraft } from './stores.js';
import { applyLivery, LIVERIES } from './models.js';
import { MISSIONS, dailyMission } from './missions.js';
import { Career, RANKS, MEDALS } from './career.js';
import { Music } from './music.js';
import { Towns } from './towns.js';
import { Airbases } from './airbase.js';
import { AirTraffic } from './airtraffic.js';
import { preloadProps } from './props.js';
import { preloadCharacter } from './character.js';
import { preloadWeapons } from './weaponmodels.js';
import { preloadFlipbooks } from './flipbook.js'; // simulated fireballs (models/fx)
import { SLOTS } from './arsenal.js';
import { preloadShips } from './naval.js';
import * as vehicles from './vehicles.js';
import { preloadAirbaseModels } from './airbasemodels.js';
import { setupTouch, isTouchDevice } from './touch.js';
import { Aircraft, refSpeeds } from './aircraft.js';
import { Pilot } from './ai.js';
import { preloadModels, hasFileModel, precutSurfaces } from './models.js';
import { clamp, damp, DEPTH } from './util.js';
import { setupLobby } from './mplobby.js';

const $ = (id) => document.getElementById(id);

// ── Settings (persisted) ──
const DEFAULTS = {
    aircraft: 'f16', mode: 'dogfight', difficulty: 'veteran', time: 'day', wingmen: 1,
    controlMode: 'mouseaim', sensitivity: 1, stickResponse: 1, invertPitch: false, quality: 'high', volume: 0.7,
    callouts: true, gEffects: true, defaultCockpit: false, motionBlur: true, dynRes: true,
    start: 'auto', loadout: 'balanced', livery: 'default', fuel: true, weather: 'clear', unlockAll: false, music: 0.5,
};
let settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem('skywar.settings') || '{}')); } catch (e) { /* ignore */ }
const save = () => { try { localStorage.setItem('skywar.settings', JSON.stringify(settings)); } catch (e) { /* ignore */ } };
let best = {};
try { best = JSON.parse(localStorage.getItem('skywar.best') || '{}'); } catch (e) { /* ignore */ }

// ── Renderer ──
// reversed depth buffer (with a float depth target, below): far better depth precision over a 60 km view,
// so distant coastlines, roads and terrain never z-fight. Falls back quietly if EXT_clip_control is missing.
// [postfx] no MSAA on the canvas: everything is drawn through the composer, so the default framebuffer's
// multisampling only cost bandwidth. Anti-aliasing is MSAA on the scene target (ultra) + FXAA at the end.
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', reversedDepthBuffer: true });
DEPTH.reversed = !!renderer.capabilities.reversedDepthBuffer;
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // soft (Vogel disk) since r182; radius set on the sun
// three's opaque order (material, then instancing / skinning, then front to back) plus whether the object receives
// shadows and whether an instanced one has per-instance colours: those are part of the shader program too, so a
// material shared by meshes that differ in them (a merged model's plain paint, an airbase's instanced concrete)
// no longer re-resolves its program at every switch between them
const _variant2 = (o) => (o.receiveShadow ? 1 : 0) + (o.isInstancedMesh && o.instanceColor ? 2 : 0);
renderer.setOpaqueSort((a, b) => a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || a.material.id - b.material.id
    || a.materialVariant - b.materialVariant || _variant2(a.object) - _variant2(b.object) || a.z - b.z || a.id - b.id);
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 1, 60000);
camera.position.set(0, 800, 0);

// the scene renders into this target: a 32-bit float depth buffer is what makes reversed-Z pay off
const composerTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
    type: THREE.HalfFloatType,
    depthTexture: new THREE.DepthTexture(window.innerWidth, window.innerHeight, THREE.FloatType),
});
const composer = new EffectComposer(renderer, composerTarget);
const renderPass = new ScenePass(scene, camera); // [postfx] a RenderPass that can draw into its own (MSAA) target
composer.addPass(renderPass);
const cockpit = new Cockpit(renderer);
const cockpitPass = new RenderPass(cockpit.scene, cockpit.camera);
cockpitPass.clear = false;
cockpitPass.clearDepth = true;
cockpitPass.enabled = false;
composer.addPass(cockpitPass);
// only real emitters (lights, fire, the sun's glint and disc) are bright enough to bloom; sunlit cloud tops stay under it
const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.35, 0.25, 1.1); // tight radius: a wide one hazes the whole night scene
composer.addPass(bloom);
composer.addPass(new OutputPass());
// a light grade on the tone-mapped image: a touch more saturation, a soft S-curve for contrast that doesn't clip
// highlights or crush shadows, and a faint vignette that pulls the eye to the middle of the screen
const grade = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, saturation: { value: 1.1 }, contrast: { value: 0.22 }, vignette: { value: 0.16 }, aspect: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float saturation, contrast, vignette, aspect; varying vec2 vUv;
        void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
            c.rgb = mix(vec3(l), c.rgb, saturation);
            c.rgb = clamp(c.rgb, 0.0, 1.0);
            c.rgb = mix(c.rgb, c.rgb * c.rgb * (3.0 - 2.0 * c.rgb), contrast);
            vec2 d = (vUv - 0.5) * vec2(aspect, 1.0);
            c.rgb *= 1.0 - vignette * smoothstep(0.35, 1.05, length(d));
            gl_FragColor = vec4(c.rgb, c.a);
        }`,
});
composer.addPass(grade);
// [postfx] inserts the scene effects (AO / water reflections / flare, motion blur, photo DOF) before the
// cockpit pass and FXAA at the end; also owns the pixel ratio (adaptive resolution)
const postfx = new PostFX({ renderer, composer, camera, scenePass: renderPass, cockpitPass });
const nightfx = new NightFX({ composer, camera, scenePass: renderPass, cockpitPass, bloom, postfx }); // [night] nightfx.js
// the shock fronts of big blasts, bending the light they pass through (shockfx.js; off while there are none)
const shockPass = new ShockPass(camera);
composer.insertPass(shockPass, composer.passes.indexOf(cockpitPass));

function applyQuality() {
    const q = settings.quality;
    postfx.setQuality(q, settings); // [postfx] pixel ratio (fixed or adaptive), MSAA, AO, SSR, blur, flare
    nightfx.setQuality(q);
    effects.setQuality(q); // water splashes: particle budgets, wake-map marks, the sea's heave (splash.js)
    renderer.shadowMap.enabled = true; // (low: one small cascade, world.js / shadows.js)
    bloom.enabled = q !== 'low';
    if (world) {
        world.VIEW_TILES = q === 'low' ? 6 : q === 'medium' ? 8 : 9;
        world.setQuality(q); // shadow cascades (1-4), tree shadows, ground detail, fog edge
    }
    scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
}

function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    composer.setSize(w, h);
    grade.uniforms.aspect.value = w / h;
}
grade.uniforms.aspect.value = window.innerWidth / window.innerHeight;
window.addEventListener('resize', resize);

// ── Systems ──
let world;
const effects = new Effects(scene);
effects.shockPass = shockPass;
const audio = new Audio();
const input = new Input(renderer.domElement);
const touchUI = setupTouch(input);
if (touchUI && !localStorage.getItem('skywar.settings')) settings.controlMode = 'keyboard'; // sticks, not mouse-aim, on touch screens
const hud = new HUD($('hud'));
const career = new Career();
const music = new Music();
music.setVolume(settings.music ?? 0.5);
// the first click anywhere unlocks audio (browser autoplay rules)
window.addEventListener('pointerdown', () => { music.unlock(); }, { once: true });
window.addEventListener('keydown', () => { music.unlock(); }, { once: true });
career.unlockAll = !!settings.unlockAll;
let game;

// ── Loading ──
// (performance marks at each stage of the boot: tools/perf/bench.mjs reports them)
const mark = (name) => { try { performance.mark('boot:' + name); } catch (e) { /* no User Timing */ } };
async function boot() {
    mark('start');
    $('loadText').textContent = 'GENERATING TERRAIN…';
    await new Promise(r => setTimeout(r, 30));
    // the models start downloading (and their textures decoding, off the main thread) while the terrain is generated
    const assets = Promise.all([preloadModels((f) => { $('loadFill').style.width = (10 + f * 60) + '%'; }), preloadProps(), preloadCharacter(), preloadShips(), preloadWeapons(),
        preloadFlipbooks(renderer, { half: settings.quality === 'low' || settings.quality === 'medium' })]); // (the fireball atlases: flipbook.js)
    world = new World(scene, renderer);
    world.setWeather(settings.weather || 'clear'); // [weather] the sky model (weather.js)
    world.setTime(settings.time);
    world.updateTerrain(new THREE.Vector3(0, 0, 0), true);
    mark('terrain');
    $('loadText').textContent = 'LOADING AIRFRAMES…';
    await assets;
    mark('models');
    vehicles.preloadVehicles({ background: true }); // after the airframes; parsed once the page is idle (vehiclesReady())
    preloadAirbaseModels({ background: true });     // shelters, igloos, repair vehicles… (airbasemodels.js)
    $('loadText').textContent = 'BUILDING TOWNS & ROADS…';
    await new Promise(r => setTimeout(r, 20));
    world.towns = new Towns(scene, world);
    world.airbases = new Airbases(scene);
    world.airbases.addTownRoutes(world.towns.towns);
    world.airTraffic = new AirTraffic(scene);
    const night0 = world.timeKey === 'night' || world.timeKey === 'dusk';
    world.towns.setNight(night0);
    world.airbases.setNight(night0);
    world.airTraffic.setNight(night0);
    mark('towns');
    world.updateTerrain(new THREE.Vector3(0, 0, 0), true);
    mark('terrain2');
    $('loadFill').style.width = '95%';
    game = new Game({ scene, camera, world, effects, audio, input, hud, cockpit, settings });
    game.scenePass = renderPass; // (interiors.js: a closed room is drawn instead of the world while you're in it)
    game.onGameOver = showGameOver;
    game.onNvg = (on) => nightfx.setNvg(on); // [night] the goggles are a pass now (nightfx.js), not a CSS filter
    game.nvgGPU = true;
    career.attach(game);
    career.onChange(() => { refreshLocks(); renderPilotBadge(); });
    game.onPause = (on) => {
        $('pause').classList.toggle('show', on);
        $('quickPos').classList.toggle('show', on && game.quickPositionsAllowed);
    };
    game.onHelp = () => { if (game.state === 'playing') game.pause(true); openModal('controlsModal'); };
    game.onSettingsChange = () => { save(); document.querySelectorAll('.seg').forEach(sg => { const k = sg.dataset.key; if (k) sg.querySelectorAll('button').forEach(b => b.classList.toggle('sel', b.dataset.val === String(settings[k]))); }); };
    game.applyLivery = (ac) => applyLivery(ac.model, settings.livery, ac.type);
    window.skywar = { game, settings, world, effects, cockpit, camera, Pilot, renderer, post: { composer, bloom, grade, postfx } };
    window.skywar.vehicles = vehicles; // debug / test hook: spawn and pose rigged ground vehicles from the console
    window.skywar.nightfx = nightfx; // [night] debug / test hook
    applyQuality();
    audio.setVolume(settings.volume);
    audio.callouts = settings.callouts;
    buildMenu();
    mark('game');
    $('loadFill').style.width = '100%';
    // compile the shaders before showing the menu; the world's buffers and textures upload a slice a frame while the
    // menu is up (warmUploadStep; LAUNCH finishes whatever is left), so no part of the world uploads on first sight
    renderer.compile(scene, camera);
    mark('compile');
    warmQueue = null;
    warmPending = true;
    // the menu comes up once the first frame behind the loading screen has been drawn (it used to wait a fixed 200 ms)
    requestAnimationFrame(loop);
    requestAnimationFrame(() => requestAnimationFrame(() => {
        mark('menu');
        $('loading').classList.remove('show');
        showMenu();
        precutSurfaces(); // flaps and speed brakes for every type, while the menu is up
    }));
}

// ═════════════ Menu ═════════════
const COUNTRY = { USA: 'US', RUS: 'RU', CHN: 'CN', EU: 'EU', FRA: 'FR', SWE: 'SE', JPN: 'JP', SKYWAR: 'SW' };
let showcase = null;
let orbit = 0;
let lobby = null; // the multiplayer lobby (mplobby.js)

function buildMenu() {
    // aircraft list (a type's `group` overrides its category's heading: the EA-18G is a fighter listed with support)
    const grp = (k) => AIRCRAFT[k].group || AIRCRAFT[k].category;
    const groups = [
        ['TEST AIRCRAFT', k => grp(k) === 'test'],
        ['FIGHTERS', k => grp(k) === 'fighter'],
        ['BOMBERS', k => grp(k) === 'bomber'],
        ['AWACS, TANKERS, RECON & EW', k => grp(k) === 'support'],
        ['DRONES', k => grp(k) === 'drone'],
        ['RACING & AEROBATIC', k => grp(k) === 'racer'],
        ['CIVIL & TRANSPORT', k => grp(k) === 'civil'],
    ];
    const list = $('acList');
    list.innerHTML = '';
    for (const [label, f] of groups) {
        const ids = Object.keys(AIRCRAFT).filter(f);
        if (!ids.length) continue;
        const g = document.createElement('div');
        g.className = 'ac-group';
        g.textContent = label;
        list.appendChild(g);
        for (const id of ids) {
            const s = AIRCRAFT[id];
            const el = document.createElement('div');
            el.className = 'ac-item' + (id === settings.aircraft ? ' sel' : '');
            el.dataset.id = id;
            const left = document.createElement('div');
            const n = document.createElement('div'); n.className = 'n'; n.textContent = s.name;
            const r = document.createElement('div'); r.className = 'r'; r.textContent = s.role.toUpperCase();
            left.append(n, r);
            const c = document.createElement('span');
            c.className = 'c' + (hasFileModel(id) ? ' m' : '');
            c.textContent = COUNTRY[s.country] || s.country;
            c.title = hasFileModel(id) ? 'Detailed 3D model' : 'Procedural model';
            el.append(left, c);
            const lock = document.createElement('span');
            lock.className = 'lock';
            el.appendChild(lock);
            el.addEventListener('click', () => { selectAircraft(id); audio.uiClick(); });
            list.appendChild(el);
        }
    }
    // modes
    const mc = $('modeCards');
    mc.innerHTML = '';
    for (const [k, m] of Object.entries(MODES)) {
        const b = document.createElement('button');
        b.className = 'mode-card' + (k === settings.mode ? ' sel' : '');
        const t = document.createElement('div'); t.className = 't'; t.textContent = m.label;
        const d = document.createElement('div'); d.className = 'd'; d.textContent = m.desc;
        b.append(t, d);
        b.addEventListener('click', () => {
            settings.mode = k; save();
            mc.querySelectorAll('.mode-card').forEach(x => x.classList.toggle('sel', x === b));
            audio.uiClick(); updateBest(); buildMissionList(); lobby.refresh(); refreshLocks();
        });
        mc.appendChild(b);
    }
    buildMissionList();
    lobby = setupLobby({ game, settings, save, audio, seg, select: selectAircraft });
    lobby.refresh();
    seg('segDifficulty', Object.entries(DIFFICULTY).map(([k, v]) => [k, v.label]), 'difficulty', updateBest);
    seg('segTime', Object.entries(TIMES).map(([k, v]) => [k, v.label]), 'time', () => world.setTime(settings.time));
    seg('segWingmen', [[0, 'SOLO'], [1, '1'], [2, '2']], 'wingmen');
    seg('segWeather', [['clear', 'CLEAR'], ['cloudy', 'CLOUDY'], ['grey', 'OVERCAST'], ['rain', 'RAIN'], ['storm', 'STORM'], ['fog', 'FOG'], ['overcast', 'LOW']], 'weather', () => world.setWeather(settings.weather));
    seg('segStart', [['auto', 'AUTO'], ['air', 'AIR'], ['runway', 'RWY'], ['apron', 'TAXI'], ['carrier', 'CVN'], ['water', 'WATER'], ['barracks', 'BARRACKS']], 'start'); // WATER: seaplanes afloat by a jetty
    seg('segLoadout', Object.entries(LOADOUT_LABELS).map(([k, v]) => [k, v.label.split(' ')[0]]), 'loadout', () => { const el = $('acLoadout'); if (el) el.innerHTML = loadoutLine(settings.aircraft); armShowcase(); });
    seg('segLivery', Object.entries(LIVERIES).map(([k, v]) => [k, v.label]), 'livery', () => { if (showcase) applyLivery(showcase.model, settings.livery, showcase.type); });
    seg('setFuel', [[true, 'ON'], [false, 'OFF']], 'fuel');
    const controlOpts = [['mouseaim', 'MOUSE-AIM'], ['mousestick', 'MOUSE STICK'], ['keyboard', 'KEYS/PAD']];
    seg('segControls', controlOpts, 'controlMode', syncControlHint);
    // settings modal
    seg('setControls', controlOpts, 'controlMode', syncControlHint);
    seg('setInvert', [[false, 'OFF'], [true, 'ON']], 'invertPitch');
    seg('setQuality', [['low', 'LOW'], ['medium', 'MEDIUM'], ['high', 'HIGH'], ['ultra', 'ULTRA']], 'quality', applyQuality);
    seg('setMotionBlur', [[true, 'ON'], [false, 'OFF']], 'motionBlur', () => postfx.setQuality(settings.quality, settings)); // [postfx]
    seg('setDynRes', [[true, 'ON'], [false, 'OFF']], 'dynRes', () => postfx.setQuality(settings.quality, settings)); // [postfx]
    seg('setCallouts', [[true, 'ON'], [false, 'OFF']], 'callouts', () => (audio.callouts = settings.callouts));
    seg('setG', [[true, 'ON'], [false, 'OFF']], 'gEffects');
    seg('setCockpit', [[false, 'OFF'], [true, 'ON']], 'defaultCockpit');
    $('setSens').value = settings.sensitivity;
    $('setSens').oninput = (e) => { settings.sensitivity = +e.target.value; save(); };
    $('setStick').value = settings.stickResponse;
    $('setStick').oninput = (e) => { settings.stickResponse = +e.target.value; save(); };
    $('setMusic').value = settings.music ?? 0.5;
    $('setMusic').oninput = (e) => { settings.music = +e.target.value; music.setVolume(settings.music); save(); };
    $('setVolume').value = settings.volume;
    $('setVolume').oninput = (e) => { settings.volume = +e.target.value; audio.setVolume(settings.volume); save(); };
    syncControlHint();

    $('launchBtn').onclick = () => launch();
    $('resumeBtn').onclick = () => game.pause(false);
    document.querySelectorAll('[data-qp]').forEach(b => b.addEventListener('click', () => { audio.uiConfirm(); game.quickPosition(b.dataset.qp); }));
    $('abortBtn').onclick = () => { $('pause').classList.remove('show'); toMenu(); };
    $('retryBtn').onclick = () => { $('over').classList.remove('show'); launch(); };
    $('menuBtn').onclick = () => { $('over').classList.remove('show'); toMenu(); };
    document.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => { if (b.dataset.open === 'profileModal') renderProfile(); openModal(b.dataset.open); }));
    document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('.modal').classList.remove('show')));
    buildCredits();
    seg('setUnlocks', [[false, 'CAREER'], [true, 'ALL UNLOCKED']], 'unlockAll', () => { career.unlockAll = !!settings.unlockAll; refreshLocks(); });
    selectAircraft(settings.aircraft in AIRCRAFT ? settings.aircraft : 'f16');
    refreshLocks();
    renderPilotBadge();
}

function buildMissionList() {
    const el = $('missionList');
    el.classList.toggle('show', settings.mode === 'missions');
    if (settings.mode !== 'missions') return;
    el.innerHTML = '';
    const daily = dailyMission();
    const items = [['daily', 'DAILY — ' + daily.def.title, (AIRCRAFT[daily.aircraft].name + ' · ' + TIMES[daily.time].label + ' · ') + daily.def.desc, 'TODAY'],
        ...Object.entries(MISSIONS).map(([id, m]) => [id, m.title, m.desc, m.tag])];
    if (!settings.missionId) settings.missionId = 'daily';
    for (const [id, title, desc, tag] of items) {
        const b = document.createElement('button');
        b.className = 'mission' + (id === 'daily' ? ' daily' : '') + (settings.missionId === id ? ' sel' : '');
        const t = document.createElement('div'); t.className = 'mt';
        const tt = document.createElement('span'); tt.textContent = title;
        const tg = document.createElement('i'); tg.textContent = tag;
        t.append(tt, tg);
        const d = document.createElement('div'); d.className = 'md'; d.textContent = desc;
        b.append(t, d);
        b.addEventListener('click', () => {
            settings.missionId = id; save();
            el.querySelectorAll('.mission').forEach(x => x.classList.toggle('sel', x === b));
            audio.uiClick(); updateBest(); updateLaunch();
        });
        el.appendChild(b);
    }
}

// ── Career: locks, pilot badge, profile ──
function refreshLocks() {
    document.querySelectorAll('.ac-item').forEach(el => {
        const id = el.dataset.id, ok = career.aircraftUnlocked(id);
        el.classList.toggle('locked', !ok);
        const l = el.querySelector('.lock');
        if (l) l.textContent = ok ? '' : '🔒 ' + RANKS[career.aircraftRank(id)].name.split(' ').map(w => w[0]).join('');
    });
    const mp = settings.mode === 'multiplayer'; // (multiplayer: every jet and paint is open)
    document.querySelectorAll('#segLivery button').forEach(b => {
        const ok = mp || career.liveryUnlocked(b.dataset.val);
        b.disabled = !ok; b.classList.toggle('locked', !ok);
        b.title = ok ? '' : 'Unlocks at ' + RANKS[career.liveryRank(b.dataset.val)].name;
    });
    if (!mp && !career.liveryUnlocked(settings.livery)) { settings.livery = 'default'; save(); if (showcase) applyLivery(showcase.model, 'default'); document.querySelectorAll('#segLivery button').forEach(b => b.classList.toggle('sel', b.dataset.val === 'default')); }
    updateLaunch();
}

function updateLaunch() {
    const daily = settings.mode === 'missions' && (settings.missionId === 'daily' || !settings.missionId);
    const ok = daily || settings.mode === 'multiplayer' || career.aircraftUnlocked(settings.aircraft);
    const btn = $('launchBtn');
    btn.disabled = !ok;
    btn.classList.toggle('locked', !ok);
    btn.firstChild.textContent = ok ? 'LAUNCH ' : 'LOCKED — ' + RANKS[career.aircraftRank(settings.aircraft)].name + ' ';
}

function renderPilotBadge() {
    const el = $('pilotBadge');
    if (!el) return;
    const r = career.rank, n = career.nextRank, xp = career.data.xp;
    const frac = n ? (xp - r.xp) / (n.xp - r.xp) : 1;
    el.innerHTML = '';
    const t = document.createElement('div'); t.className = 'pb-rank'; t.textContent = r.name;
    const bar = document.createElement('div'); bar.className = 'pb-bar';
    const fill = document.createElement('i'); fill.style.width = Math.round(frac * 100) + '%'; bar.appendChild(fill);
    const x = document.createElement('div'); x.className = 'pb-xp'; x.textContent = xp.toLocaleString() + ' XP' + (n ? ' / ' + n.xp.toLocaleString() : '');
    el.append(t, bar, x);
}

function renderProfile() {
    const d = career.data, body = $('profileBody');
    body.innerHTML = '';
    const add = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; body.appendChild(e); return e; };
    add('div', 'pf-rank', career.rank.name);
    const n = career.nextRank;
    add('div', 'mono dim small-text', n ? (n.xp - d.xp).toLocaleString() + ' XP to ' + n.name + ' — unlocks: ' + (career.unlocksAt(career.rankIndex + 1).join(', ') || '—') : 'Maximum rank reached.');
    const stats = add('div', 'stats', null);
    const hrs = Math.floor(d.flightTime / 3600), mins = Math.floor((d.flightTime % 3600) / 60);
    for (const [k, v] of [['TOTAL XP', d.xp.toLocaleString()], ['SORTIES', d.sorties], ['KILLS', d.kills], ['GROUND KILLS', d.groundKills], ['WINS', d.wins], ['LANDINGS', d.landings], ['TRAPS', d.traps], ['LOSSES', d.deaths], ['FLIGHT TIME', hrs + 'h ' + mins + 'm']]) {
        const c = document.createElement('div'); const b = document.createElement('b'); b.textContent = v; const s = document.createElement('span'); s.textContent = k; c.append(b, s); stats.appendChild(c);
    }
    add('div', 'panel-title', 'MEDALS ' + Object.keys(d.medals).length + ' / ' + Object.keys(MEDALS).length);
    const grid = add('div', 'medals', null);
    for (const [id, m] of Object.entries(MEDALS)) {
        const c = document.createElement('div'); c.className = 'medal' + (d.medals[id] ? ' got' : '');
        const b = document.createElement('b'); b.textContent = (d.medals[id] ? '🎖 ' : '· ') + m.name;
        const s = document.createElement('span'); s.textContent = m.desc;
        c.append(b, s); grid.appendChild(c);
    }
}

function seg(id, options, key, cb) {
    const el = $(id);
    el.innerHTML = '';
    for (const [val, label] of options) {
        const b = document.createElement('button');
        b.textContent = label;
        b.dataset.val = String(val);
        b.classList.toggle('sel', String(settings[key]) === String(val));
        b.addEventListener('click', () => {
            settings[key] = val; save();
            // keep every segmented control bound to the same key in sync
            document.querySelectorAll('.seg').forEach(s => {
                if (s.dataset.key === key) s.querySelectorAll('button').forEach(x => x.classList.toggle('sel', x.dataset.val === String(val)));
            });
            audio.uiClick();
            cb && cb();
        });
        el.appendChild(b);
    }
    el.dataset.key = key;
}

function syncControlHint() {
    const h = {
        mouseaim: 'MOUSE-AIM: move the mouse to where you want to go and the jet flies there (War Thunder style). Keyboard overrides at any time.',
        mousestick: 'MOUSE STICK (GeoFS style): the mouse position relative to screen centre is the control stick. Keep it near the centre for level flight.',
        keyboard: 'KEYS/PAD: fly with W/S/A/D/Q/E or a gamepad. Mouse moves the camera to look around.',
    };
    $('controlHint').textContent = h[settings.controlMode];
}

function openModal(id) { $(id).classList.add('show'); audio.uiClick(); }

// what it carries on the chosen loadout (stores.js): each weapon by name and count
function loadoutLine(id) {
    const l = loadoutOf(AIRCRAFT[id], settings.loadout);
    const label = (LOADOUT_LABELS[settings.loadout] || LOADOUT_LABELS.balanced).label;
    return label + ': ' + (l.length ? l.map(e => `<b>${e.store.short.replace(/[&<>]/g, '')} ×${e.n}</b>`).join(' · ') : '<b>NO WEAPONS</b>');
}

function statBars(s) {
    return hangarStats(s).map(([n, pct]) => `<div class="stat"><span>${n}</span><div class="bar"><i style="width:${pct}%"></i></div><span class="v">${pct}</span></div>`).join('');
}

function selectAircraft(id) {
    settings.aircraft = id; save();
    document.querySelectorAll('.ac-item').forEach(el => el.classList.toggle('sel', el.dataset.id === id));
    const s = AIRCRAFT[id];
    const d = $('acDetail');
    const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    d.innerHTML = `
        <div class="name">${esc(s.name)}</div>
        <div class="role">${esc(s.role.toUpperCase())} · ${esc(s.country)}</div>
        <div class="desc">${esc(s.desc)}</div>
        ${statBars(s)}
        <div class="spec-line">LENGTH <b>${s.length} m</b> · SPAN <b>${s.span} m</b> · G-LIMIT <b>${s.flight.gLimit}</b><br>
        GUN <b>${s.gun ? esc(s.gun.name) : 'NONE'}</b> · FLARES <b>${s.flares}</b><br>
        TAKEOFF <b>~${Math.round(refSpeeds(s).takeoff * 1.944)} KT</b> · LANDING <b>~${Math.round(refSpeeds(s).approach * 1.944)} KT</b> · STALL <b>${Math.round(refSpeeds(s).stall * 1.944)} KT</b></div>
        <div class="spec-line" id="acLoadout">${loadoutLine(id)}</div>`;
    spawnShowcase(id);
    updateBest();
    updateLaunch();
}

function bestKey(mode, missionId, daily) {
    if (mode === 'missions') return daily ? 'daily:' + (game && game.dailyKey && game.state !== 'menu' ? game.dailyKey : dailyMission().key) : 'mission:' + missionId + ':' + settings.difficulty;
    return mode + ':' + settings.difficulty;
}

function updateBest() {
    const k = settings.mode === 'missions' ? bestKey('missions', settings.missionId, !settings.missionId || settings.missionId === 'daily') : bestKey(settings.mode);
    const b = best[k];
    const label = settings.mode === 'missions' ? (settings.missionId === 'daily' || !settings.missionId ? 'TODAY\'S DAILY' : (MISSIONS[settings.missionId] || {}).title) : MODES[settings.mode].label;
    const isDaily = settings.mode === 'missions' && (settings.missionId === 'daily' || !settings.missionId);
    $('best').textContent = b ? `BEST ${label}${isDaily ? '' : ' (' + DIFFICULTY[settings.difficulty].label + ')'}: ${b.score} PTS${b.win ? ' · ✓ COMPLETED' : ''}` : '';
}

function spawnShowcase(id) {
    if (showcase) showcase.remove();
    showcase = new Aircraft(game, id, { team: 'blue' });
    armShowcase();
    applyLivery(showcase.model, settings.livery, id);
    resetShowcase();
}
// the hangar's jet carries the loadout picked in the menu (pylons.js hangs it under the wings)
function armShowcase() {
    if (showcase) armAircraft(showcase, LOADOUT_LABELS[settings.loadout] ? settings.loadout : 'balanced');
}
function resetShowcase() {
    // cruise along the coast near home base
    showcase.spawnAir(new THREE.Vector3(1500, 900, 2500), 0.9, 0.55);
    showcase.throttle = showcase.controls.throttle = 0.7;
    showcase.flightT = 0;
}

function showMenu() {
    game.state = 'menu';
    $('menu').classList.add('show');
    input.unlock();
}

function toMenu() {
    try { window.speechSynthesis && speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    if (game.state !== 'over' && game.state !== 'menu' && game.player) career.finishSortie({ score: Math.round(game.score), mode: game.mode }, true);
    input.freeMouse = false;
    game.cleanup();
    game.state = 'menu';
    world.setTime(settings.time);
    if (game.mode === 'multiplayer') world.setWeather(settings.weather || 'clear'); // (the room's weather was not ours)
    cockpitPass.enabled = false;
    cockpit.enabled = false;
    spawnShowcase(settings.aircraft);
    $('menu').classList.add('show');
    $('clickToFly').classList.remove('show');
    input.unlock();
}

// room: a multiplayer room already joined (mplobby.js); the launch of that mode joins one first
function launch(room = null) {
    if ($('launchBtn').disabled) return;
    audio.init();
    if (settings.mode === 'multiplayer' && !room) {
        // the room decides the time of day and the weather: connect, then launch into it (or stay in the menu with the reason)
        lobby.join().then((r) => { if (r && game.state === 'menu' && settings.mode === 'multiplayer') launch(r); else if (r) game.mp.dropPending(); });
        return;
    }
    career.startSortie();
    audio.uiConfirm();
    if (showcase) { showcase.remove(); showcase = null; }
    world.setTime(room ? room.time : settings.time);
    $('menu').classList.remove('show');
    input.consumeMouse();
    if (settings.mode === 'missions') {
        const daily = settings.missionId === 'daily' || !settings.missionId ? dailyMission() : null;
        if (daily) world.setTime(daily.time);
        game.start({ mode: 'missions', aircraft: daily ? daily.aircraft : settings.aircraft, mission: daily ? daily.id : settings.missionId, daily: !!daily });
        game.dailyKey = daily ? daily.key : null;
    } else if (room) {
        // (no AWACS / tanker / ground forces of our own dice: only what every client has the same is in a multiplayer world)
        game.start({ mode: 'multiplayer', aircraft: settings.aircraft, weather: room.weather, airSupport: false, forces: false });
    } else game.start({ mode: settings.mode, aircraft: settings.aircraft });
    // compile every material now so ships, targets and explosions don't hitch on first sight
    try {
        game.effects.explosion(new THREE.Vector3(0, -500, 0), 0.1);
        game.effects.water.warm(); // (splash.js: its particle systems and textures, so the first splash doesn't hitch)
        game.effects.warm(renderer); // (the fireball flipbooks: their shader and atlases)
        renderer.compile(scene, camera);
        warmUpload();
        cockpit.viewModel.prewarm(SLOTS); // every weapon and the arms, so the first draw on foot doesn't hitch
        cockpit.rifle.visible = true;
        renderer.compile(cockpit.scene, cockpit.camera);
        cockpit.rifle.visible = false;
    } catch (e) { /* non-fatal */ }
}

// three.js uploads an object's buffers and textures (and builds its shadow shaders) the first time it draws it,
// so flying into a part of the world not seen yet this session could upload megabytes in one frame (a 50-400 ms
// hitch). Draw everything once, hidden or out of view or not, into a 1x1 target (shadows too), then put every
// visible / frustumCulled flag back as it was. At boot (behind the loading screen) that's the whole world; at
// launch only the sortie's new ships, jets and targets still need uploading.
let warmTarget = null;
// the menu's share of the warm-up: a few milliseconds a frame of the world drawn into the 1x1 target, a slice of its
// objects at a time (they go on layer 31 for the draw, with the lights; the shadow maps the real frame
// uses aren't touched); hidden or culled objects are drawn too, as in warmUpload
let warmQueue = null, warmPending = false, warmCam = null;
const WARM_LAYER = 31;
function warmUploadStep(budgetMs = 6) {
    if (!warmPending) return;
    if (!warmQueue) {
        warmQueue = [];
        scene.traverse(o => { if (o.isMesh || o.isLine || o.isPoints || o.isSprite) warmQueue.push(o); });
        warmCam = new THREE.PerspectiveCamera();
        warmCam.layers.set(WARM_LAYER);
    }
    const t0 = performance.now(), lights = [];
    scene.traverse(o => { if (o.isLight) { lights.push(o); o.layers.enable(WARM_LAYER); } });
    warmTarget = warmTarget || new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    // (the shadow maps aren't redrawn for these draws: autoUpdate off, not enabled off, which would compile shadowless
    // variants of every shader the real frames never use)
    const sm = renderer.shadowMap, au = sm.autoUpdate, nu = sm.needsUpdate;
    try {
        while (warmQueue.length && performance.now() - t0 < budgetMs) {
            const chunk = warmQueue.splice(0, 24).filter(o => { for (let q = o; q; q = q.parent) if (q === scene) return true; return false; });
            if (!chunk.length) continue;
            const hidden = [], culled = [];
            for (const o of chunk) {
                o.layers.enable(WARM_LAYER);
                for (let q = o; q && q !== scene; q = q.parent) if (!q.visible) { hidden.push(q); q.visible = true; }
                if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; }
            }
            warmCam.copy(camera, false); warmCam.layers.set(WARM_LAYER);
            const prev = renderer.getRenderTarget();
            // (until the shadow maps exist, a draw with them skipped would bind a plain texture to the shadow samplers:
            // the first draw makes the maps, and the far one is redrawn whole on the next real frame)
            const maps = lights.every(l => !l.castShadow || l.shadow.map);
            try {
                if (maps) { sm.autoUpdate = false; sm.needsUpdate = false; }
                else world.refreshShadows();
                renderer.setRenderTarget(warmTarget);
                renderer.render(scene, warmCam);
            } finally {
                renderer.setRenderTarget(prev);
                sm.autoUpdate = au; sm.needsUpdate = nu;
                if (!maps) world.refreshShadows();
                for (const o of chunk) o.layers.disable(WARM_LAYER);
                for (const q of hidden) q.visible = false;
                for (const o of culled) o.frustumCulled = true;
            }
        }
    } finally {
        for (const l of lights) l.layers.disable(WARM_LAYER);
    }
    if (!warmQueue.length) { warmPending = false; warmQueue = null; }
}
function warmUpload() {
    warmPending = false; warmQueue = null; // (everything, now)
    const hidden = [], culled = [];
    scene.traverse(o => {
        if (!o.visible) { hidden.push(o); o.visible = true; }
        if (o.frustumCulled && (o.isMesh || o.isLine || o.isPoints || o.isSprite)) { culled.push(o); o.frustumCulled = false; }
    });
    try {
        world.refreshShadows();
        warmTarget = warmTarget || new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
        const prev = renderer.getRenderTarget();
        renderer.setRenderTarget(warmTarget);
        renderer.render(scene, camera);
        renderer.setRenderTarget(prev);
    } finally {
        for (const o of hidden) o.visible = false;
        for (const o of culled) o.frustumCulled = true;
        world.refreshShadows(); // redrawn properly next frame
    }
}

function showGameOver(r) {
    const k = bestKey(r.mode, r.missionId, r.daily);
    const prev = best[k];
    const isBest = !prev || r.score > prev.score;
    if (isBest && r.score > 0) {
        best[k] = { score: r.score, kills: r.kills, win: r.victory || (prev && prev.win) };
        try { localStorage.setItem('skywar.best', JSON.stringify(best)); } catch (e) { /* ignore */ }
    } else if (r.victory && prev && !prev.win) {
        prev.win = true;
        try { localStorage.setItem('skywar.best', JSON.stringify(best)); } catch (e) { /* ignore */ }
    }
    $('overTitle').textContent = r.victory ? 'MISSION COMPLETE' : 'SHOT DOWN';
    $('overTitle').className = 'card-title ' + (r.victory ? 'win' : 'lose');
    $('overTitle').textContent = r.mission ? (r.victory ? 'MISSION ACCOMPLISHED' : 'MISSION FAILED') : $('overTitle').textContent;
    $('overSub').textContent = (r.mission ? (r.daily ? 'DAILY · ' : '') + r.mission : MODES[r.mode].label) + ' · ' + AIRCRAFT[r.aircraft].name.toUpperCase() + ' · ' + DIFFICULTY[settings.difficulty].label;
    const stats = [
        ['SCORE', r.score], ['KILLS', r.kills], r.mode === 'dogfight' || r.mode === 'survival' ? ['WAVE', r.wave] : ['GROUND KILLS', r.groundKills],
        ['TIME', r.time], ['GUN ACCURACY', r.accuracy + '%'], ['MISSILE HITS', r.missileHits + ' / ' + r.missiles],
    ];
    $('overStats').innerHTML = stats.map(([a, b]) => `<div><b>${b}</b><span>${a}</span></div>`).join('');
    $('overBest').textContent = isBest && r.score > 0 ? '★ NEW PERSONAL BEST' : prev ? 'BEST: ' + prev.score : '';
    $('overBest').style.color = isBest ? 'var(--accent)' : 'var(--dim)';
    const cr = career.finishSortie(r);
    const xpLine = '+' + cr.xp.toLocaleString() + ' XP · ' + career.rank.name + (cr.promoted ? '  ▲ PROMOTED!' : '');
    $('overBest').textContent = [$('overBest').textContent, xpLine].filter(Boolean).join('   ·   ');
    if (cr.promoted) {
        $('overSub').textContent += '  —  PROMOTED TO ' + cr.promoted + (cr.unlocked.length ? ' · UNLOCKED: ' + cr.unlocked.join(', ') : '');
        audio.say('Congratulations, you have been promoted to ' + cr.promoted.toLowerCase() + '.', true);
    }
    $('over').classList.add('show');
}

function buildCredits() {
    const rows = [
        ['F-16C Falcon', 'Carlos.Maciel', 'CC BY 4.0', 'https://sketchfab.com/3d-models/f16-c-falcon-4bc2ff75dc584af2afd0aa6bd8b79015'],
        ['Mitsubishi F-2', 'bohmerang', 'CC BY 4.0', 'https://sketchfab.com/3d-models/mitsubishi-f-2-fighter-jet-free-d3d7244554974f499b106e6c11fe3aaf'],
        ['F22 Raptor (f22)', 'Njan (Jan Esch)', 'CC BY 4.0', 'https://sketchfab.com/3d-models/f22-raptor-03a2651804344ebc930e01cc945bf07d'],
        ['Low poly 1:1 F/A-18F SuperHornet (fa18)', 'WTigerTw', 'CC BY 4.0', 'https://sketchfab.com/3d-models/low-poly-11-fa-18f-superhornet-635e68b7a0d24ac29c10f5fb9110129f'],
        ['A-10 Thunderbolt II (a10)', 'AIRMAN Magazine', 'CC BY 4.0', 'https://sketchfab.com/3d-models/a-10-thunderbolt-ii-9521ff6ba5d448958ea45a89e94ab23d'],
        ['Su 30 (su35)', 'akashritharan', 'CC BY 4.0', 'https://sketchfab.com/3d-models/su-30-fbcbe88be95e4bada5064f3f8f3893de'],
        ['JAS39 Gripen (gripen)', 'helijah', 'CC BY 4.0', 'https://sketchfab.com/3d-models/jas39-gripen-a2b70c2f92af45d18d95f02b60621dbf'],
        ['Cessna 172 Skyhawk - Stormworks (cessna)', 'ThalesMML', 'CC BY 4.0', 'https://sketchfab.com/3d-models/cessna-172-skyhawk-stormworks-49ac79d106934cb299f3c5ab645f9bda'],
        ['737 Max-8 (Free) (b737)', 'AMGP3D', 'CC BY 4.0', 'https://sketchfab.com/3d-models/737-max-8-free-197ae72ceb5441efa91b8bdc2ee37050'],
        ['Low poly 1:1 USAF F35A (f35; f35n: the F-35C is derived from it)', 'WTigerTw', 'CC BY 4.0', 'https://sketchfab.com/3d-models/low-poly-11-usaf-f35a-dc727cb5c1404f26b3a29a7e2d50bb2b'],
        ['Boeing747 (b747; livery of the fictional Aurelia Pacific)', 'kaymanv', 'CC BY 4.0', 'https://sketchfab.com/3d-models/boeing747-4eadf04e705b41a2b272ee5aed4d01d5'],
        ['NASA Airborne Science C-130 model (c130)', 'NASA', 'Public domain (NASA)', 'https://airbornescience.nasa.gov/3d-models'],
        ['F-14 Tomcat Top Gun (Gear UP) (f14)', 'dwsd', 'CC BY 4.0', 'https://sketchfab.com/3d-models/f-14-tomcat-top-gun-gear-up-downloadable-9d2d0c87539046aa8c2198fcc47cdcf8'],
        ['F-15 Eagle (f15)', 'dashdu', 'CC BY 4.0', 'https://sketchfab.com/3d-models/f-15-eagle-f874bffa8e314743b4a7cb9ad4b9f3a8'],
        ['F4 (f4)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/f4-f7d8189af9fb40db9b4968830aabe29e'],
        ['F5 (f5)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/f5-8089d66a8a8748b2a4b049b3c06f6a02'],
        ['Jaguar (jaguar)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/jaguar-b09a0ee965bb424aaf14ebd06b698f96'],
        ['Dassault Mirage 5 (mirage: the Mirage 5F)', 'helijah (Emmanuel Baranger)', 'CC BY 4.0', 'https://sketchfab.com/3d-models/dassault-mirage-5-f0773e28da464309957c942543564305'],
        ['Eurofighter Typhoon Game Prop (typhoon)', 'robnewman76', 'CC BY 4.0', 'https://sketchfab.com/3d-models/eurofighter-typhoon-game-prop-01d9a26a89dc4a17a9fa4c4c1f7ac39f'],
        ['Dassault Rafale (rafale)', 'so_O', 'CC BY 4.0', 'https://sketchfab.com/3d-models/dassault-rafale-d8bbfb0970ca4128b73e7e5364828fd3'],
        ['MiG-29 Fulcrum Fighter Jet (mig29)', 'Carlos.Maciel', 'CC BY 4.0', 'https://sketchfab.com/3d-models/mig-29-fulcrum-fighter-jet-ec6c1fcfe35f4cc8a638bd85463a34f2'],
        ['PAK FA (su57)', 'jratanatharathorn', 'CC BY 4.0', 'https://sketchfab.com/3d-models/pak-fa-245cebbc76e34a9d8b77e81a54d9cdf1'],
        ['Su-47 Berkut (su47)', 'Carlos.Maciel', 'CC BY 4.0', 'https://sketchfab.com/3d-models/su-47-berkut-4a2b1cecf13c4c9db7933ffd7fd67339'],
        ['B-2 Spirit Bomber (b2)', 'Carlos.Maciel', 'CC BY 4.0', 'https://sketchfab.com/3d-models/b-2-spirit-bomber-12244128967f4d93b9cac52b275c3d51'],
        ['P-51 Mustang (racer)', 'UlissesVinicios', 'CC BY 4.0', 'https://sketchfab.com/3d-models/p-51-mustang-36f0f3e71d2a4c18b479db1ae8f9e7a7'],
        ['Airplane biplane (pitts)', 'BlueHour', 'CC BY 4.0', 'https://sketchfab.com/3d-models/airplane-biplane-be48f3f906ed431b98b1bf03ab7aadd6'],
        ['cl415 (Canadair CL-415, cl415)', 'helijah', 'CC BY 4.0', 'https://sketchfab.com/3d-models/cl415-bf3eaa6a1f4f4fc18df9b05cf40de927'],
        ['J-20, J-10, J-8, X-100', 'SKYWAR / Blender (tools/aircraft_kit.py)', 'CC0', 'tools/aircraft/'],
        // cockpits (models/cockpits/CREDITS.md)
        ['F22 Raptor (the F-22 cockpit view)', 'weeadamp', 'CC BY 4.0', 'https://sketchfab.com/3d-models/f22-raptor-1a58a540041242218cb99b46fa8c39a7'],
        ['Cockpits of the fighters without a licensed one (F/A-18, F-16, F-15, F-14, F-35, Su-35, MiG-21, the canards and the second generation)', 'SKYWAR / Blender (tools/cockpits/cockpit_kit.py)', 'CC0', 'tools/cockpits/'],
        // Soviet jets (models/aircraft/CREDITS.md)
        ['Mig21 (mig21: MiG-21bis)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/mig21-4e2b33b33fcb43948c78783867e3b166'],
        ['Mig25 (mig25: MiG-25 Foxbat)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/mig25-afe67617c5294dce9056106a22f640ff'],
        ['Mig31 (mig31: MiG-31 Foxhound)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/mig31-61911bc14a1445359e2f1847717b4bb6'],
        // support aircraft, drones and bombers (models/aircraft/CREDITS.md, last section)
        ['KC135R (kc135; the e3 E-3G Sentry and rc135 RC-135W are derived from it)', 'Adastra', 'CC BY 4.0', 'https://sketchfab.com/3d-models/kc135r-95fedbaed45b492e8dfa9d1a8f76b25f'],
        ['Ilyushin Il-76 (a50: A-50U Mainstay)', 'helijah (Emmanuel Baranger)', 'CC BY 4.0', 'https://sketchfab.com/3d-models/ilyushin-il-76-ab71a5f790f940798cc755246a7a8a7f'],
        ['Il78 (il78)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/il78-0c0da2cc1b4c441dadc2510212c25fb7'],
        ['MQ-9 Reaper (mq9)', 'Tyler V Howell', 'CC BY 4.0', 'https://sketchfab.com/3d-models/mq-9-reaper-eff549610fee4f20904f7b388a3a0830'],
        ['NASA 3D Resources Global Hawk (rq4)', 'NASA', 'Public domain (NASA)', 'https://github.com/nasa/NASA-3D-Resources/tree/master/3D%20Models/Global%20Hawk'],
        ['B52 (b52)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/b52-3ca2f507a0a749799e16a4eee12e456c'],
        ['Tu95 (tu95)', 'manilov.ap', 'CC BY 4.0', 'https://sketchfab.com/3d-models/tu95-1eac97ec49ed4f1da8b7deb1e1b2cc7a'],
        ['Low poly 1:1 F/A-18F SuperHornet (ea18g: the EA-18G Growler, derived from fa18)', 'WTigerTw', 'CC BY 4.0', 'https://sketchfab.com/3d-models/low-poly-11-fa-18f-superhornet-635e68b7a0d24ac29c10f5fb9110129f'],
        ['NASA Airborne Science ER-2 model (u2, U-2S)', 'NASA', 'Public domain', 'https://airbornescience.nasa.gov/3d-models'],
        ['Ships: Nimitz carrier, Arleigh Burke destroyer, Ticonderoga cruiser, Virginia and Ohio submarines, Supply-class AOE, NSW RHIB, CB90, Slava cruiser, flight-deck crew and tow tractor', 'SKYWAR / Blender (tools/ships; sources in models/ships/CREDITS.md)', 'CC0', 'tools/ships/'],
        ['Interiors: Virginia SSN control room, carrier CIC and Pri-Fly, Joint Operations Center (floor and building), Scud TEL launch cabin and cab (see models/interiors/CREDITS.md)', 'SKYWAR / Blender (tools/interiors)', 'CC0', 'tools/interiors/'],
        ['Military vehicles: Scud, Bastion, S-300, Osa, Buk, Smerch, Grad, Flap Lid, P-18 and Soviet support trucks; Patriot, HIMARS, M270, Sentinel, Stryker, HEMTT and US support vehicles (see models/vehicles/CREDITS.md)', 'SKYWAR / Blender (tools/vehicles)', 'CC0', 'tools/vehicles/'],
        ['Airbase installations and vehicles: hardened aircraft shelters (TAB-V, Soviet arch shelter), QRA building, munitions igloo, fuel tank, power plant, siren, searchlight, revetment, runway-repair loader and dump truck, aircraft tug, follow-me car, Harpoon coastal launcher (see models/airbases/CREDITS.md)', 'SKYWAR / Blender (tools/airbases)', 'CC0', 'tools/airbases/'],
        ['Helicopter (military)', 'Zsky', 'CC BY 3.0', 'https://poly.pizza/m/hG2Qr0A3zR'],
        ['Helicopter (civil)', 'jeremy', 'CC BY 3.0', 'https://poly.pizza/m/eb7b31pjGtQ'],
        ['Humvee', 'madtrollstudio', 'CC BY 3.0', 'https://poly.pizza/m/Ebryot9iKM'],
        ['Buggy', 'Nick', 'CC BY 3.0', 'https://poly.pizza/m/eZ_13w7qZh7'],
        ['Cars Bundle (sedan, hatchback, SUV, sports cars, taxi, police car)', 'Quaternius', 'CC0', 'https://poly.pizza/bundle/Cars-Bundle-FE5IWe6OMk'],
        ['Tank', 'Zsky', 'CC BY 3.0', 'https://poly.pizza/m/7GG1xDtc8l'],
        ['SWAT (the pilot on foot and under the parachute)', 'Quaternius', 'CC0', 'https://poly.pizza/m/Btfn3G5Xv4'],
        ['Man (the civilian in Grand Theft Aero)', 'Quaternius', 'CC0', 'https://poly.pizza/m/HMnuH5geEG'],
        ['M939 Truck', 'J-Toastie', 'CC BY 3.0', 'https://poly.pizza/m/y8lBpvMlim'],
        // on-foot weapons and first-person arms (models/weapons/CREDITS.md)
        ['AK-47(Disassembly of weapons) (AK-47)', 'skartemka', 'CC BY 4.0', 'https://sketchfab.com/3d-models/ak-47disassembly-of-weapons-a1a1750320864923884608db5dc0ea33'],
        ['M4A1 Carbine (M4A1)', 'MrM0lten', 'CC BY 4.0', 'https://sketchfab.com/3d-models/m4a1-carbine-9bb8f18ad94d4b468e447a2d43bd08b9'],
        ['Remington 870 Classic (shotgun)', 'space_potato', 'CC BY 4.0', 'https://sketchfab.com/3d-models/remington-870-classic-cf28a90d832e416e905f946bb42915d4'],
        ['3D Beretta M9 (M9 pistol)', 'damkung13', 'CC BY 4.0', 'https://sketchfab.com/3d-models/3d-beretta-m9-67a0596c99364e97ae15554cd30553e3'],
        ['Desert Eagle', 'ELIZION', 'CC BY 4.0', 'https://sketchfab.com/3d-models/desert-eagle-cabde59f5cf24effaf80536e35d04e95'],
        ['RPG_7 (RPG-7 and PG-7V rocket)', 'AnilkumarG', 'CC BY 4.0', 'https://sketchfab.com/3d-models/rpg-7-625b550f52a04068b943837558b5a582'],
        ['m67 frag grenade', 'mypPi', 'CC BY 4.0', 'https://sketchfab.com/3d-models/m67-frag-grenadem67-256b80fab7204f35a9284c5f5ee93dad'],
        ['fps arms (first-person gloved arms)', 'bumstrum', 'CC BY 4.0', 'https://sketchfab.com/3d-models/fps-arms-08ec4403a47645d8ad80633abf13d39d'],
        ['Trees, grass, ferns and ground textures (photoscans; see models/vegetation and models/ground)', 'Poly Haven', 'CC0', 'https://polyhaven.com'],
        ['Underground complexes: portals, blast doors, vents, guard posts, substation, poles, masts (see models/underground/CREDITS.md)', 'SKYWAR / Blender (tools/underground)', 'CC0', 'tools/underground/'],
        ['Concrete, shotcrete, asphalt, gravel and painted-steel textures of the underground complexes', 'Poly Haven', 'CC0', 'https://polyhaven.com'],
        ['Explosion fireballs: fluid simulations of an air burst, a ground burst and a fuel fire, baked to flipbooks (see models/fx/CREDITS.md)', 'SKYWAR / Blender (tools/fx)', 'CC0', 'tools/fx/'],
    ];
    const body = $('creditsBody');
    body.innerHTML = '';
    const p = document.createElement('p');
    p.textContent = '3D aircraft models (see models/CREDITS.md):';
    body.appendChild(p);
    for (const [what, who, lic, url] of rows) {
        const d = document.createElement('div');
        const a = document.createElement('a');
        a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = what;
        d.append(a, document.createTextNode(' — ' + who + ' — ' + lic));
        body.appendChild(d);
    }
    const mp = document.createElement('p');
    mp.style.marginTop = '10px';
    mp.textContent = 'Music (CC0, OpenGameArt.org): "Fantasy Orchestral Theme" by Joth · "The Rush" by Thomas Bruno (tebruno99) · "Space Music: Out There" and "Pressure" by yd. See music/CREDITS.md.';
    body.appendChild(mp);
    const t = document.createElement('p');
    t.style.marginTop = '10px';
    t.textContent = 'Engine: three.js. All other models, terrain, effects, cockpit, and audio are procedurally generated.';
    body.appendChild(t);
}

// ═════════════ Loop ═════════════
const timer = new THREE.Timer();
timer.connect(document); // pauses cleanly while the tab is hidden
function loop() {
    requestAnimationFrame(loop);
    timer.update();
    frame(Math.min(timer.getDelta(), 0.05));
}
// debug/test hook: advance the simulation manually (works in background tabs)
window.skywarStep = (n = 60, dt = 1 / 60) => { for (let i = 0; i < n; i++) frame(dt); };
function frame(dt) {
    if (game.state === 'menu') { updateMenuScene(dt); warmUploadStep(); }
    else game.update(dt);
    if (game.state === 'menu' || game.state === 'paused' || game.state === 'over') {
        audio.update(dt, null, { playing: false });
        input.readPad(); // keep gamepad buttons (Start to unpause) alive outside flight
    } else if (game.pilotMode) input.readPad();

    cockpitPass.enabled = cockpit.enabled && !game.groundStart && game.state !== 'menu' && ((game.player && game.player.alive) || !!game.pilotMode);
    $('clickToFly').classList.toggle('show', game.state === 'playing' && !game.photo && settings.controlMode !== 'mousestick' && !input.locked);
    // Depth precision: push the near plane out as the camera climbs (the cockpit has its own camera),
    // so distant beaches and the water plane don't fight in the depth buffer.
    const agl = camera.position.y - Math.max(terrainHeight(camera.position.x, camera.position.z), 0);
    const near = game.nearPlane || clamp(agl / 80, 0.5, 6); // (inside a room the consoles are an arm's length away)
    if (Math.abs(camera.near - near) > 0.05) { camera.near = near; camera.updateProjectionMatrix(); }
    nightfx.update(dt, game); // [night] which night / weather passes run this frame
    postfx.render(dt, game); // [postfx] composer.render + GPU timing for adaptive resolution
    hud.draw(game, dt);
    music.update(dt, game);
    if (touchUI) { touchUI.classList.toggle('show', game.state === 'playing' && !game.pilotMode); touchUI.classList.toggle('mp', game.mode === 'multiplayer'); }
}

function updateMenuScene(dt) {
    game.time += dt;
    if (showcase) {
        showcase.flightT += dt;
        const c = showcase.controls;
        // gentle banking S-turns
        c.roll = Math.sin(showcase.flightT * 0.25) * 0.08 - (showcase.getRight(new THREE.Vector3()).y) * -0.8;
        c.pitch = clamp((900 - showcase.pos.y) / 800, -0.2, 0.3) + 0.02;
        c.throttle = 0.7; c.yaw = 0;
        showcase.update(dt);
        if (showcase.exploded || showcase.flightT > 50) resetShowcase();
        orbit += dt * 0.12;
        const L = Math.max(showcase.spec.length, 12);
        const r = L * 1.9 + 8;
        const target = showcase.pos;
        const desired = new THREE.Vector3(Math.cos(orbit) * r, L * 0.35, Math.sin(orbit) * r).add(target);
        camera.position.copy(desired);
        camera.up.set(0, 1, 0);
        camera.lookAt(target);
        camera.fov = damp(camera.fov, 45, 3, dt);
        camera.updateProjectionMatrix();
        world.update(dt, camera, target, game.wind);
        world.updateWeather(dt, camera, game);
        if (world.towns) world.towns.update(dt, camera.position); // street furniture, parked cars near the camera
        effects.update(dt, camera, scene.fog, () => 0);
    }
}

boot().catch(e => {
    console.error(e);
    $('loadText').textContent = 'ERROR: ' + e.message;
});
void BASES;

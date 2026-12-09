// The bomb sight (weapons.js predictBomb, the HUD's CCIP pipper): it falls its bomb from the station the next bomb
// will actually leave from (pylons.js releaseStore with peek: nothing leaves), with the release velocity dropBomb
// gives it, in the game's own steps, so the pipper and where the bomb lands agree; and it moves pylon to pylon as
// the bombs go. Flat ground, no wind, real Aircraft with their stores built (as for a jet near the camera).
import { src } from './helpers/setup.mjs';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { arenaGame } from './helpers/arena.mjs';

const THREE = await import('three');
const { armAircraft, storeFor } = await src('stores.js');
const P = await src('pylons.js');

const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 90000);
const GROUND = 120; // (flat ground at this height)
// a jet of `type` armed with `preset`, its stores built, at `alt` m above the flat ground, in the attitude asked for
function jet(type, preset, { alt = 1500, speed = 220, dive = 0, bank = 0, isPlayer = true } = {}) {
    const g = arenaGame();
    g.surfaceAt = () => ({ h: GROUND });
    g.camera = cam;
    const ac = g.spawn(type, { team: 'blue', pos: { x: 0, y: GROUND + alt, z: 0 }, isPlayer });
    cam.position.set(ac.pos.x + 40, ac.pos.y - 5, ac.pos.z); cam.updateMatrixWorld();
    armAircraft(ac, preset);
    ac.updateStores();
    // nose `dive` rad down, rolled `bank` rad right; flying where it points
    ac.qv.setFromEuler(new THREE.Euler(-dive, 0, -bank, 'YXZ'));
    ac.syncBody();
    ac.vel.copy(ac.getForward(new THREE.Vector3())).multiplyScalar(speed);
    return { g, ac };
}
// drop the next bomb and let it fall at `dt` a step: where it went into the ground
function fall(g, ac, dt) {
    const b = g.weapons.dropBomb(ac, 'bomb');
    ac.bombs--;
    for (let t = 0; t < 60 && g.weapons.bombs.includes(b); t += dt) g.weapons.update(dt);
    assert.ok(!g.weapons.bombs.includes(b), 'the bomb came down');
    return b.endAt;
}
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// loads with plain bombs (not cluster bombs: those open in the air) on wing pylons, the belly, or in a bay
const LOADS = [['f16', 'balanced'], ['a10', 'balanced'], ['f15', 'strike'], ['f4', 'strike'], ['su35', 'balanced'], ['mig21', 'strike'], ['j10', 'strike'], ['mirage', 'strike'], ['b2', 'strike']];
const CASES = [
    ['level', {}],
    ['30° dive', { dive: 30 * Math.PI / 180, alt: 2200 }],
    ['60° bank', { bank: 60 * Math.PI / 180 }],
    ['low and fast', { alt: 300, speed: 280 }],
];

describe('bomb sight: the pipper is where the bomb lands', () => {
    for (const [type, preset] of LOADS) {
        test(`${type} ${preset} load: level, dive, bank, low; 60 and 30 fps`, (t) => {
            let n = 0, worst = 0, beltWorst = 0;
            for (const [name, o] of CASES) for (const dt of [1 / 60, 1 / 30]) {
                const { g, ac } = jet(type, preset, o);
                assert.ok(ac.bombs > 0 && !storeFor(ac, 'bomb').cluster, `${type} ${preset}: plain bombs`);
                g.weapons.update(dt); // (one game step: the sight falls its bomb in steps of this size)
                const shown = P.storesShown(ac).bomb;
                const hit = g.weapons.predictBomb(ac, new THREE.Vector3());
                assert.ok(hit, `${type} ${name}: a predicted point`);
                assert.equal(P.storesShown(ac).bomb, shown, 'the sight released nothing');
                // (what the old sight, from under the belly, said)
                const up = ac.getUp(new THREE.Vector3());
                const belly = ac.pos.clone().addScaledVector(up, -2.2), st = ac.releaseStore('bomb', { pos: new THREE.Vector3(), quat: new THREE.Quaternion() }, true);
                beltWorst = Math.max(beltWorst, flat(belly, st.pos));
                const at = fall(g, ac, dt);
                const miss = flat(hit, at);
                worst = Math.max(worst, miss);
                assert.ok(Math.abs(at.y - GROUND) < 1e-6 && Math.abs(hit.y - GROUND) < 1e-6);
                assert.ok(miss < 1, `${type} ${name} at ${Math.round(1 / dt)} fps: pipper ${miss.toFixed(2)} m from where it landed`);
                n++;
            }
            t.diagnostic(`${type}: ${n} drops, worst ${worst.toFixed(2)} m; the station is up to ${beltWorst.toFixed(1)} m from the old belly point`);
        });
    }

    test('it moves pylon to pylon as the bombs go (and back to the first after a rearm)', () => {
        const { g, ac } = jet('a10', 'balanced');
        g.weapons.update(1 / 60);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(ac.quat);
        const seen = [];
        while (ac.bombs > 0 && P.storesShown(ac).bomb > 0) {
            const hit = g.weapons.predictBomb(ac, new THREE.Vector3());
            const next = ac.releaseStore('bomb', { pos: new THREE.Vector3(), quat: new THREE.Quaternion() }, true).pos.clone();
            const at = fall(g, ac, 1 / 60);
            assert.ok(flat(hit, at) < 1, `bomb ${seen.length + 1}: ${flat(hit, at).toFixed(2)} m`);
            seen.push({ hit, side: next.clone().sub(ac.pos).dot(right) });
        }
        assert.ok(seen.length >= 2, `${seen.length} bombs on the wings`);
        // each one from its own station: the predicted points step across as the stations do
        for (let i = 1; i < seen.length; i++) {
            const dSide = seen[i].side - seen[i - 1].side, dHit = seen[i].hit.clone().sub(seen[i - 1].hit).dot(right);
            assert.ok(Math.abs(dHit - dSide) < 0.3, `bomb ${i + 1}: the pipper moved ${dHit.toFixed(2)} m sideways, the station ${dSide.toFixed(2)} m`);
        }
        assert.ok(seen.some((s, i) => i && Math.sign(s.side) !== Math.sign(seen[i - 1].side)), 'right and left by turns');
    });

    test('a jet whose stores are not built (far from the camera) still predicts from under the belly, as it drops', () => {
        const { g, ac } = jet('f16', 'balanced', { isPlayer: false });
        cam.position.set(ac.pos.x + 40000, ac.pos.y, ac.pos.z); cam.updateMatrixWorld();
        ac.updateStores();
        assert.ok(!(ac.storesView && ac.storesView.built), 'nothing built');
        g.weapons.update(1 / 60);
        const hit = g.weapons.predictBomb(ac, new THREE.Vector3());
        assert.ok(flat(hit, fall(g, ac, 1 / 60)) < 1);
    });
});

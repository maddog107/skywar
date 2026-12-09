// ═══════════════════════════════════════════════════════════════
// An aircraft cannon firing, as it looks (weapons.js fireGun → GunFX.fire; drawn from effects.update):
//
//  • the flash: short tongues of flame out of the gun port along the bore, drawn afresh every frame the gun fires
//    (never the same twice: length, width, bend and raggedness are random), brightest in the first few centimetres,
//    with a small uneven burst round the port that carries it when the tongue is seen end on (the chase view). A
//    Gatling gun's hundred rounds a second run together into a flame that flickers; a single-barrel 30 mm at 25-30
//    rounds a second strobes: dark frames between its flashes. Small by day (the eye is stopped down for the sky:
//    mostly the gas is seen), large and bright at night, when it lights the airframe round the port (firelight.js).
//  • burning propellant grains thrown ahead in a narrow cone (the sparks of a night strafe).
//  • gun gas: grey-brown smoke from the port, left behind in the air as the jet flies on, so it streams back along
//    the fuselage: at speed a thin ribbon (an effects.js Trail laid from the port, a few kept and used again) with
//    puffs breaking off it, a cloud of puffs that hangs when slow or on the ground. The GAU-8's is thrown ahead of
//    the nose and wraps it before it sweeps back.
// Where the port is and which way the skin faces there: gunports.js. Nothing is allocated per shot: the flash is one
// instanced mesh rebuilt every frame from the jets that are firing, the gas and the sparks are effects.js's particle
// pools. Far shooters get one small sprite (kept a couple of pixels wide, so who is shooting still shows), no gas
// beyond 1.5 km; on quality 'low' only the flash (fewer pixels than the single sprite it replaces).
// ═══════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { fireLights, FIRE_COLORS } from './firelight.js';
import { gunPorts, gunLook } from './gunports.js';

const MAX = 192;               // flash quads a frame (a firing jet near the camera uses 3-5 a port)
const NEAR = 450, MID = 1500;  // m: full effect · flash and a little gas · beyond: one sprite
const GAS_PUFFS = { low: 0, medium: 2, high: 4, ultra: 6 }; // most puffs a port lays along its path in one frame
const RIBBONS = 12;            // gas ribbons kept (one a firing port near the camera)
const RIBBON = { max: 240, width: 0.22, life: 0.65, color: [0.44, 0.4, 0.34], alpha: 0.8, minDist: 0.8, widthGrow: 4 };

const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _f = new THREE.Vector3(), _o = new THREE.Vector3(), _v = new THREE.Vector3(), _d = new THREE.Vector3();
const GAS0 = [0.38, 0.35, 0.3], GAS1 = [0.58, 0.56, 0.53], SPARK0 = [2.6, 1.6, 0.5], SPARK1 = [1.2, 0.4, 0.05];
const _c0 = [0, 0, 0], _c1 = [0, 0, 0];
const LIGHT = { color: FIRE_COLORS.muzzle, core: 1.4, cloud: 0.15, glow: 0.25, flicker: 0, vel: null };
const rnd = (a, b) => a + Math.random() * (b - a);
const touch = (a, n) => { a.needsUpdate = true; a.clearUpdateRanges?.(); a.addUpdateRange?.(0, n); };
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const VS = /* glsl */`
    attribute vec3 iPos; attribute vec4 iAxis; attribute vec4 iPar;
    varying vec2 vUv; varying vec3 vPar; varying float vFog;
    uniform float fogDensity;
    void main() {
        float len = length(iAxis.xyz);
        vec3 a = iAxis.xyz / max(len, 1e-5);
        vec3 wp;
        if (iPar.z < 0.5) {
            // a tongue: a quad from the port along the bore, turned about the bore to face the eye
            vec3 side = cross(a, cameraPosition - iPos);
            float sl = length(side);
            side = sl > 1e-4 ? side / sl : vec3(1.0, 0.0, 0.0);
            wp = iPos + a * (uv.y * len) + side * ((uv.x - 0.5) * iAxis.w);
        } else {
            // the burst round the port: faces the eye
            vec3 r = normalize(vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]));
            vec3 u = normalize(vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]));
            wp = iPos + (r * (uv.x - 0.5) + u * (uv.y - 0.5)) * iAxis.w;
        }
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        float fd = fogDensity * length(mv.xyz);
        vFog = exp(-fd * fd);
        vUv = uv; vPar = iPar.xyz;
        gl_Position = projectionMatrix * mv;
    }`;
const FS = /* glsl */`
    varying vec2 vUv; varying vec3 vPar; varying float vFog;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
    }
    // flame by heat: deep orange where it thins → yellow → white-hot at the root (linear; above 1 only at the core)
    vec3 flame(float h) {
        vec3 c = mix(vec3(0.95, 0.24, 0.03), vec3(1.3, 0.72, 0.2), smoothstep(0.0, 0.4, h));
        return mix(c, vec3(1.55, 1.36, 1.0), smoothstep(0.35, 0.95, h));
    }
    void main() {
        float seed = vPar.x, I;
        if (vPar.z < 0.5) {
            float u = vUv.y, v = vUv.x * 2.0 - 1.0;
            float n = noise(vec2(u * 3.5 + seed * 17.3, seed * 31.7));           // slow: where it bends and tapers
            float n2 = noise(vec2(u * 9.0 - seed * 7.1, v * 3.0 + seed * 3.3));  // its ragged edge
            float n3 = noise(vec2(u * 5.0 + seed * 11.0, v * 1.6 - seed * 5.0)); // the tip breaking up
            // the envelope: out of the bore at once, a ragged taper whose end comes sooner or later
            float taper = 1.0 - smoothstep(0.22 + 0.5 * n, 0.98, u);
            float w = max(0.0, (0.2 + 0.5 * smoothstep(0.0, 0.2, u) + 0.55 * (n2 - 0.5) * u) * taper) * 0.8;
            float bend = (n - 0.5) * 0.4 * u;
            float d = abs(v - bend) / max(w, 1e-3);
            float body = (1.0 - smoothstep(0.15, 1.0, d)) * step(d, 1.0);
            body *= mix(1.0, smoothstep(0.3, 0.62, n3 + 0.3 * (1.0 - u)), smoothstep(0.25, 0.85, u));
            // white-hot in the first few centimetres
            float core = exp(-u * 9.0) * (1.0 - smoothstep(0.0, 1.0, abs(v) / 0.4));
            I = (body * (0.4 + 0.45 * n2) + 2.2 * core) * smoothstep(0.0, 0.025, u);
        } else {
            vec2 p = vUv * 2.0 - 1.0;
            float r = length(p), a = atan(p.y, p.x);
            float lobes = 0.25 + 0.75 * noise(vec2(a * 1.9 + seed * 13.1, seed * 5.7));
            float spike = pow(noise(vec2(a * 5.0 - seed * 9.0, seed * 3.1)), 3.0);
            I = exp(-r * r / (0.09 * lobes + 0.012)) * 1.5 + 0.9 * spike * exp(-r * 4.5) + 0.16 * exp(-r * 3.2);
            I *= 1.0 - smoothstep(0.75, 1.0, r);
        }
        I *= vPar.y;
        if (I < 0.004) discard;
        gl_FragColor = vec4(flame(clamp(I * 0.7, 0.0, 1.0)) * min(I, 1.25) * vFog, 1.0);
        #include <tonemapping_fragment>
    }`;

export class GunFX {
    constructor(effects) {
        this.fx = effects;
        this.t = 0;
        this.active = [];      // aircraft whose gun is firing (or fired a moment ago)
        this.count = 0;        // flash quads this frame
        this.stats = { quads: 0, puffs: 0, sparks: 0, lights: 0 };
        this.ribbons = [];     // the gas ribbons: effects.js Trails, each with .gunOwner (the jet using it, or null)
        const base = new THREE.PlaneGeometry(1, 1);
        const geo = new THREE.InstancedBufferGeometry();
        geo.index = base.index;
        geo.setAttribute('position', base.attributes.position);
        geo.setAttribute('uv', base.attributes.uv);
        this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage);
        this.aAxis = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
        this.aPar = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('iPos', this.aPos); geo.setAttribute('iAxis', this.aAxis); geo.setAttribute('iPar', this.aPar);
        geo.instanceCount = 0;
        this.geo = geo;
        this.mat = new THREE.ShaderMaterial({
            transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
            uniforms: { fogDensity: { value: 0 } }, vertexShader: VS, fragmentShader: FS,
        });
        this.mesh = new THREE.Mesh(geo, this.mat);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 8.5;
        this.mesh.visible = false;
        if (effects && effects.scene) effects.scene.add(this.mesh);
    }

    // The gun of `ac` let rounds go this frame (weapons.js fireGun). Its flash, gas and light run from update() for
    // as long as it keeps firing, and for a moment over the gap to its next round.
    fire(ac) {
        const gun = ac.spec && ac.spec.gun;
        if (!gun) return;
        ac.gunFxT = this.t;
        if (ac.gunFxOn) return;
        ac.gunFxOn = true;
        ac.gunFxAcc = 1; // (the first round's flash comes with it)
        ac.gunFxHold = Math.max(1.6 * (gun.pellets || 1) / gun.rate, 0.08);
        this.active.push(ac);
    }

    // one flash quad: kind 0 a tongue from p along axis (length len, width w), 1 the burst at p (w across)
    quad(p, axis, len, w, I, kind) {
        if (this.count >= MAX) return;
        const i = this.count++, i3 = i * 3, i4 = i * 4;
        const P = this.aPos.array, A = this.aAxis.array, R = this.aPar.array;
        P[i3] = p.x; P[i3 + 1] = p.y; P[i3 + 2] = p.z;
        A[i4] = axis.x * len; A[i4 + 1] = axis.y * len; A[i4 + 2] = axis.z * len; A[i4 + 3] = w;
        R[i4] = Math.random(); R[i4 + 1] = I; R[i4 + 2] = kind; R[i4 + 3] = 0;
    }

    update(dt, camera, fog) {
        this.t += dt;
        this.count = 0;
        const st = this.stats;
        st.puffs = st.sparks = st.lights = 0;
        const fx = this.fx, list = this.active;
        if (list.length) {
            const q = fx.quality || 'high', low = q === 'low';
            const night = Math.min(1, Math.max(0, fireLights.night || 0));
            const cam = camera.position;
            const maxPuffs = GAS_PUFFS[q] ?? 4;
            // by day the flash is a small thing next to the sky; at night it is the brightest thing in view
            const bright = 0.62 + 0.75 * night, big = 0.8 + 0.45 * night;
            for (let k = list.length - 1; k >= 0; k--) {
                const ac = list[k];
                const gun = ac.spec && ac.spec.gun;
                if (!gun || !ac.alive || this.t - ac.gunFxT > ac.gunFxHold) {
                    ac.gunFxOn = false;
                    this.release(ac);
                    list[k] = list[list.length - 1]; list.pop();
                    continue;
                }
                const look = gunLook(gun), ports = gunPorts(ac);
                const dist = cam.distanceTo(ac.pos);
                // does it flash this frame? a round's flash lasts a few milliseconds: at a hundred rounds a second every
                // frame catches one or more (now and then none: the flicker), a slower gun leaves dark frames between
                ac.gunFxAcc += look.real * dt;
                let lit = 0;
                if (ac.gunFxAcc >= 1) { lit = Math.min(ac.gunFxAcc | 0, 3); ac.gunFxAcc -= ac.gunFxAcc | 0; if (Math.random() < (lit > 1 ? 0.04 : 0.1)) lit = 0; }
                const fwd = ac.getForward(_f);
                const speed = ac.vel.length();
                const mo = ac.model ? ac.model.position : null;
                for (let j = 0; j < ports.length; j++) {
                    const port = ports[j];
                    // the port now (the jet's own position this frame: its matrices are a frame behind until it's drawn)
                    _p.copy(port.pos); if (mo) _p.add(mo);
                    _p.applyQuaternion(ac.quat).add(ac.pos);
                    _o.copy(port.out).applyQuaternion(ac.quat);
                    // (twin guns fire in step, but their flashes are their own)
                    if (lit && (ports.length === 1 || Math.random() < 0.85)) {
                        // close to the eye (the cockpit, a camera on the wing) it is dimmed: it must not blind
                        const pd = cam.distanceTo(_p);
                        const I = bright * (0.4 + 0.6 * sstep(1.5, 9, pd)) * rnd(0.6, 1.15) * (0.75 + 0.25 * lit);
                        const S = look.flash * big;
                        if (dist > MID) {
                            // far: one sprite, never under a couple of pixels (who is shooting must still show)
                            this.quad(_p, fwd, 1, Math.max(0.9 * S, dist * 0.0024), I * 1.1, 1);
                        } else {
                            // the main tongue: mostly short, now and then long; and the burst round the port
                            const len = S * (0.45 + Math.random() * Math.random() + 0.3 * Math.random());
                            _d.copy(fwd).addScaledVector(_o, rnd(0, 0.07)).normalize();
                            // (a single barrel's shot is a fatter ball of fire than a Gatling's run of small ones)
                            this.quad(_p, _d, len, S * rnd(0.26, 0.42) * (look.rotary ? 1 : 1.4), I, 0);
                            this.quad(_p, fwd, 1, S * rnd(0.5, 0.78), I * rnd(0.7, 1), 1);
                            if (!low && dist < NEAR) {
                                // a second, thinner tongue off the axis (a rotary gun's next barrel, gas past a
                                // muzzle brake), and for the big single-barrel guns a short fat one at the port
                                _d.copy(fwd).addScaledVector(_o, rnd(0.1, 0.4)).addScaledVector(_q.set(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)), 0.12).normalize();
                                this.quad(_p, _d, len * rnd(0.3, 0.7), S * rnd(0.16, 0.3), I * rnd(0.5, 0.9), 0);
                                if (!look.rotary || look.cal >= 30) {
                                    _d.copy(fwd).addScaledVector(_q.set(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)), 0.1).normalize();
                                    this.quad(_p, _d, S * rnd(0.25, 0.45), S * rnd(0.4, 0.6), I * 0.7, 0);
                                }
                                // burning grains ahead in a narrow cone
                                if (fx.sparks && Math.random() < look.sparks) {
                                    const sk = 0.45 + 0.55 * night;
                                    _c0[0] = SPARK0[0] * sk; _c0[1] = SPARK0[1] * sk; _c0[2] = SPARK0[2] * sk;
                                    _c1[0] = SPARK1[0] * sk; _c1[1] = SPARK1[1] * sk; _c1[2] = SPARK1[2] * sk;
                                    _v.copy(ac.vel).addScaledVector(fwd, rnd(50, 150)).addScaledVector(_q.set(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)), 14);
                                    fx.sparks.emit(_p, _v, rnd(0.07, 0.2), 0.07 * look.flash, 0.04, _c0, _c1, 1, 0, 5, 0, 0, 0.5, 0, 0.008);
                                    st.sparks++;
                                }
                            }
                        }
                    }
                    // gas: puffs laid along the port's path since the last frame, each carried on a little by the
                    // jet and the muzzle blast, then left to the air (and the wind)
                    if (maxPuffs && dist < MID && fx.smoke) {
                        const slow = 1 - Math.min(1, speed / 110);
                        const near = dist < NEAR;
                        const g = look.gas;
                        const step = speed * dt;
                        // at speed the stream itself is a ribbon laid from the port (puffs that small would be beads)
                        const rib = near && speed > 50 ? this.ribbon(ac, j, g) : null;
                        if (rib) rib.push(_q.copy(_p).addScaledVector(_o, 0.1 * g), fx.now);
                        // (a puff every 0.6 puff-widths of the path; the big guns' clouds are built of more, thinner
                        // puffs; beside a ribbon two a frame are enough)
                        let n = Math.min(near ? (rib && g < 1.5 ? 2 : maxPuffs) : 1, Math.max(g > 1.5 ? 4 : 1, Math.ceil(step / (0.6 * g))));
                        // (a parked or slow jet makes a cloud: no need for more than a puff every other frame)
                        if (slow > 0.9 && Math.random() < 0.5) n = 0;
                        const a0 = 0.62 * (g > 1.5 ? 0.85 : 1) * (0.8 + 0.2 * slow) * Math.min(1, 0.5 + 0.5 * step / (n || 1) / (0.6 * g));
                        for (let i = 0; i < n; i++) {
                            const back = (i + Math.random()) / n;
                            _q.copy(_p).addScaledVector(ac.vel, -back * dt).addScaledVector(_o, 0.08 * g);
                            _v.copy(ac.vel).multiplyScalar(look.carry).addScaledVector(fwd, look.push * rnd(0.5, 1.2)).addScaledVector(_o, rnd(0.5, 3.5) * g);
                            _v.x += rnd(-1.5, 1.5) * g; _v.y += rnd(-1, 1.8) * g; _v.z += rnd(-1.5, 1.5) * g;
                            const life = rnd(0.42, 0.7) * (1 + 4.5 * slow) * Math.sqrt(g);
                            // (thin at speed: the air draws it out before it can spread; slow, it billows)
                            const s0 = rnd(0.28, 0.46) * g * rnd(0.7, 1.3), s1 = s0 * rnd(2.6, 4.2) * (1 + 1.2 * slow);
                            fx.smoke.emit(_q, _v, life, s0, s1, GAS0, GAS1, a0, 0, look.drag, 0.5 * slow, 0, 0.5, 1.4, 0, 0.09);
                            st.puffs++;
                        }
                    }
                }
                // its light on the airframe (and on the gas): on while it fires, flaring with each flash
                if (!low && dist < 2500) {
                    const port = ports[0];
                    _p.copy(port.pos); if (mo) _p.add(mo);
                    _p.addScaledVector(port.out, 0.45).applyQuaternion(ac.quat).add(ac.pos).addScaledVector(fwd, 0.5);
                    LIGHT.vel = ac.vel;
                    fireLights.keep(ac, _p, look.light * (0.2 + 0.8 * night) * (lit ? rnd(0.75, 1.25) : 0.12), LIGHT);
                    st.lights++;
                }
            }
        }
        st.quads = this.count;
        this.geo.instanceCount = this.count;
        this.mesh.visible = this.count > 0;
        if (this.count) {
            const n = this.count;
            touch(this.aPos, n * 3); touch(this.aAxis, n * 4); touch(this.aPar, n * 4);
            this.mat.uniforms.fogDensity.value = fog ? fog.density : 0;
        }
    }

    // The gas ribbon of port j of a jet: the one it has, a spare one whose smoke has gone, a new one while there are
    // fewer than RIBBONS, or none (the puffs carry it alone).
    ribbon(ac, j, g) {
        const mine = ac.gunGas || (ac.gunGas = []);
        let r = mine[j];
        if (r && r.gunOwner === ac && r.alive) return r;
        const fx = this.fx;
        if (!fx.addTrail) return null;
        r = null;
        for (const x of this.ribbons) if (!x.gunOwner && x.n === 0 && x.alive) { r = x; break; }
        if (!r) {
            if (this.ribbons.length >= RIBBONS) return null;
            r = fx.addTrail(RIBBON);
            this.ribbons.push(r);
        }
        r.gunOwner = ac;
        r.width = RIBBON.width * g; r.alpha = RIBBON.alpha * (g > 1.5 ? 1.15 : 1);
        mine[j] = r;
        return r;
    }

    // a jet has stopped firing: its ribbons are left to fade, and can then be used again
    release(ac) {
        const mine = ac.gunGas;
        if (!mine) return;
        for (let j = 0; j < mine.length; j++) { if (mine[j] && mine[j].gunOwner === ac) mine[j].gunOwner = null; mine[j] = null; }
    }

    clear() {
        for (const ac of this.active) { ac.gunFxOn = false; this.release(ac); }
        this.ribbons.length = 0; // (effects.clear disposes every trail)
        this.active.length = 0;
        this.count = 0; this.geo.instanceCount = 0; this.mesh.visible = false;
    }
}

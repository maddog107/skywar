// ═══════════════════════════════════════════════════════════════
// Multiplayer (docs/MULTIPLAYER.md): the buildings and the bridges, the same for everyone.
//
// Every client builds the same building records, in the same order: the towns' (tests/towns.test.mjs pins them), then
// the airbases' structures (airbase.js solid(): hangars, control towers, terminals, parked aircraft…), and the same
// bridges (towns.js); the e2e check fingerprints them on each page. What brings one down is decided where the weapon
// that did it was fired, as with aircraft: whoever's bomb, rocket, missile, cannon or crash drops a building (`bld`: its
// place in the list) or a bridge's span (`brg`: the bridge, and where along it the span broke) on his own screen tells
// the room, and every other client brings that one down too, at the moment its picture of the blast gets there. A
// blast from someone else's weapon still does its damage here (netordnance.js: so hits from two pilots add up), but it
// never brings a building or a bridge down by itself: only its owner's word does. So every client has the same ones
// down, whatever each one's own count of the damage to those still standing.
//
// A newcomer asks the room's host (`sync`) for the state so far: which buildings are damaged and how badly, which
// bridges are down (and where they broke) or damaged, and a bitset of the buildings down (~1 KB in four parts), taken
// only from the host and only while asked for. What is down is a ruin at once (buildings.js ruin, a bridge's span
// gone: no collapse, no fire); a building two hits from falling is two hits from falling for him too. Everything stays
// down while the room lives (as long as anyone who saw it fall is in it); a sortie flown from the menu starts with a
// whole world and asks again. The airbases' hardened shelters, igloos and fuel farms (bases.js: the war's) aren't here.
//
// Destruction is scenery in multiplayer: no score, no feed lines (the kill lines must stay on the feed).
// ═══════════════════════════════════════════════════════════════
import {
    MAX_EVENT, bldCheck, bldEntry, BLD_PER_EVENT, SYNC_HEAD, SYNC_WORDS, listDigest, packBits,
    DMG_HEAD, DMG_PER_EVENT, DMG_EVENTS, BRS_PER_EVENT, hpByte, bridgeCheck, bridgeEntry, BRG_PER_EVENT,
} from './netproto.js';

// the towns' records (buildings.js KINDS): the airbases' come from airbase.js's own list (Airbases.solids)
const TOWN_KINDS = new Set(['house', 'town', 'shop', 'apt', 'tower', 'church', 'landmark', 'stadium', 'station', 'market', 'watertower']);
const APPLY_PER_FRAME = 30;     // remote buildings brought down in one frame at most (a MOAB's hundred over a few frames)
const BRIDGES_PER_FRAME = 2;    // remote bridges (each rebuilds its stretch of merged deck)
const WAIT_MAX = 1;             // s: what a peer says fell is applied when our picture of it gets there, or after this
const SYNC_WAIT = 15;           // s a newcomer takes the host's answer for
const BRIDGE_KIND = { bomb: 'bomb', penetrator: 'penetrator', rocket: 'rocket', missile: 'missile' };
const int = (x, lo, hi) => (typeof x === 'number' && x >= lo && x <= hi && x === Math.floor(x) ? x : -1);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
// a budget: `rate` a second, at most `cap` saved up
function allow(b, now, rate, cap) {
    b.n = Math.min(cap, (b.n ?? cap) + Math.max(0, now - (b.t ?? now)) * rate);
    b.t = now;
    if (b.n < 1) return false;
    b.n -= 1;
    return true;
}

export class NetWorld {
    constructor(mp) {
        this.mp = mp;
        this.bl = null;
        this.list = [];             // the buildings that can fall: the towns', then the airbases', in the order every client has them
        this.towns = 0;             // how many of them are the towns'
        this.index = new Map();     // record → its place in that list
        this.digest = 0;
        this.bridges = [];          // the bridges, in the order every client has them
        this.brDigest = 0;
        this.out = [];              // ours that fell, not yet told (kept while the connection is down)
        this.outBr = [];            // [bridge index, where it broke] ours that fell, not yet told
        this.due = new Map();       // index → { peer, c, at }: what a peer says fell, waiting for our picture of it
        this.dueBr = new Map();     // bridge index → { peer, c, at, s }
        this.want = null;           // { host, until, got: Set of parts, parts }: we asked the host for the state
        this.applying = false;      // (bringing down what a peer said fell: not ours to tell)
        this.noKill = false;        // (a peer's blast: its damage, never the last blow)
        this.saved = null;
        this.savedBr = [];
        this.epoch = 0;
        this.warned = false;
    }

    // ═════════════ The world's buildings and bridges, while the mode runs ═════════════
    // bl: buildings.js's records; solids: airbase.js's (in the order it built them); bridges: towns.js's
    attach(bl, solids = [], bridges = []) {
        if (!bl || this.bl) return;
        this.bl = bl;
        const town = bl.list.filter(b => TOWN_KINDS.has(b.kind)), mine = new Set(bl.list);
        this.towns = town.length;
        this.list = town.concat((solids || []).filter(b => b && mine.has(b) && !TOWN_KINDS.has(b.kind)));
        this.index = new Map(this.list.map((b, i) => [b, i]));
        this.digest = listDigest(this.list);
        const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);
        this.saved = { damage: own(bl, 'damage'), destroy: own(bl, 'destroy') };
        const proto = Object.getPrototypeOf(bl);
        // only these can be hurt (anything else that is solid — the war's shelters, the JOC — is as it was: indestructible here)
        bl.damage = (b, amount, game, source) => { if (this.index.has(b)) proto.damage.call(bl, b, amount, game, source); };
        bl.destroy = (b, game, source) => {
            // a peer's blast: everything but the last blow (its owner says whether it fell): left scorched and smoking
            if (this.noKill) {
                b.hp = Math.max(1, b.hp);
                if (!bl.smoking.some(q => q.b === b)) bl.smoking.push({ b, puff: 0 });
                bl.scorch(b, 0.45);
                return;
            }
            proto.destroy.call(bl, b, game, null); // (no score, no feed line: scenery here)
            if (!this.applying) this.tell(b);
        };
        // the bridges: the same rule
        this.bridges = (bridges || []).filter(br => br && br.pos && typeof br.damage === 'function');
        this.brDigest = listDigest(this.bridges.map(br => br.pos));
        this.savedBr = this.bridges.map(br => ({ br, damage: own(br, 'damage'), destroy: own(br, 'destroy') }));
        this.bridges.forEach((br, i) => {
            const bp = Object.getPrototypeOf(br);
            br.destroy = (source) => {
                if (this.noKill) { br.hp = Math.max(1, br.hp); br.health = br.hp; return; }
                bp.destroy.call(br, null); // (no score, no medal: scenery here)
                if (!this.applying) this.outBr.push([i, Math.round(br.hitS ?? br.len / 2)]);
            };
        });
    }

    detach() {
        const bl = this.bl;
        if (!bl) return;
        for (const k of ['damage', 'destroy']) { if (this.saved[k]) bl[k] = this.saved[k]; else delete bl[k]; }
        for (const s of this.savedBr) for (const k of ['damage', 'destroy']) { if (s[k]) s.br[k] = s[k]; else delete s.br[k]; }
        this.bl = null; this.saved = null; this.savedBr = [];
        this.list = []; this.index = new Map(); this.towns = 0; this.bridges = [];
        this.reset();
    }

    reset() { this.out.length = 0; this.outBr.length = 0; this.due.clear(); this.dueBr.clear(); this.want = null; this.applying = false; this.noKill = false; }

    // one of ours fell on our screen: the room is told (at the end of the frame, with the frame's clock)
    tell(b) {
        const i = this.index.get(b);
        if (i !== undefined && this.out.length < this.list.length) this.out.push(i);
    }

    // a peer's blast (netordnance.js, a missile's end): its damage to the buildings and bridges round it, never bringing
    // one down. amount: on the buildings (weapons.js worldBlast's); W, kind: the weapon, for a bridge (weapons.js's
    // ground-target splash: its own damage, by the kind of weapon)
    blast(at, R, amount, W = null, kind = 'bomb') {
        const bl = this.bl, g = this.mp.game;
        if (!bl || !(R > 0) || !(amount > 0)) return;
        this.noKill = true;
        try {
            bl.explode(at, R, amount, g, null);
            const dmg = W && W.damage > 0 ? W.damage : amount / 4, k = BRIDGE_KIND[kind] || 'bomb';
            for (const br of this.bridges) {
                if (!br.alive) continue;
                const d = br.distTo(at);
                if (d < R + br.radius) br.damage(dmg * clamp(1.2 - d / (R + br.radius), 0.2, 1), null, k);
            }
        } finally { this.noKill = false; }
    }

    // ═════════════ Every frame ═════════════
    update(now) {
        if (!this.bl) return;
        if ((this.out.length || this.outBr.length) && this.mp.link && this.mp.link.open) this.flush();
        if (this.due.size || this.dueBr.size) this.applyDue(now);
        if (this.want && now > this.want.until) this.want = null; // (no answer: we keep what we saw fall ourselves)
    }

    flush() {
        const c = Math.round(this.mp.frameNow() * 1e4) / 10;
        while (this.out.length) {
            const part = this.out.splice(0, BLD_PER_EVENT);
            this.mp.send(['bld', c, ...part.map(i => bldEntry(i, this.list[i]))]);
        }
        while (this.outBr.length) {
            const part = this.outBr.splice(0, BRG_PER_EVENT);
            this.mp.send(['brg', c, ...part.flatMap(([i, s]) => [bridgeEntry(i, this.bridges[i]), s])]);
        }
    }

    // ═════════════ What the others say fell ═════════════
    // e: ['bld', its clock (ms), …entries]: brought down here when our picture of that peer gets to that moment
    onBld(peer, e) {
        if (!this.bl || e.length > MAX_EVENT) return;
        const c = typeof e[1] === 'number' && e[1] >= 0 ? e[1] / 1000 : -1, now = this.mp.now();
        for (let k = 2; k < e.length; k++) {
            const x = e[k];
            const i = int(Math.floor(x / 256), 0, this.list.length - 1);
            if (i < 0 || typeof x !== 'number' || x !== Math.floor(x)) continue;
            const b = this.list[i];
            if ((x & 255) !== bldCheck(b)) { this.differ(); continue; }
            if (!b.alive || this.due.has(i)) continue; // (one entry per building: the queue can't grow past the list)
            this.due.set(i, { peer, c, at: now });
        }
    }

    // e: ['brg', its clock (ms), …(bridge entry, where along it the span broke (m))]
    onBrg(peer, e) {
        if (!this.bl || e.length > MAX_EVENT) return;
        const c = typeof e[1] === 'number' && e[1] >= 0 ? e[1] / 1000 : -1, now = this.mp.now();
        for (let k = 2; k + 1 < e.length; k += 2) {
            const br = this.bridgeOf(e[k]);
            if (!br || !br.alive) continue;
            const i = this.bridges.indexOf(br);
            if (this.dueBr.has(i)) continue; // (one entry per bridge)
            this.dueBr.set(i, { peer, c, at: now, s: this.breakAt(br, e[k + 1]) });
        }
    }
    // a bridge entry → the bridge (null: not one of ours)
    bridgeOf(x) {
        if (typeof x !== 'number' || x !== Math.floor(x)) return null;
        const i = int(Math.floor(x / 256), 0, this.bridges.length - 1);
        if (i < 0) return null;
        const br = this.bridges[i];
        if ((x & 255) !== bridgeCheck(br)) { this.differ(); return null; }
        return br;
    }
    // where along it a span broke, as said: within the bridge, or its middle
    breakAt(br, s) { return typeof s === 'number' && s >= 0 && s <= br.len ? s : br.len / 2; }
    differ() { if (!this.warned) { this.warned = true; console.warn('[multiplayer] a building or bridge that isn\'t ours: the worlds differ'); } }

    // the moment a peer's picture is drawn at (as its aircraft and its weapons are)
    drawnAt(peer) { return this.mp.frameNow() - (peer.clock.offset ?? 0) - peer.delay; }
    ready(d, now) { return !this.mp.peers.has(d.peer.id) || d.c < 0 || this.drawnAt(d.peer) >= d.c || now - d.at >= WAIT_MAX; }

    applyDue(now) {
        const g = this.mp.game, bl = this.bl;
        let n = 0;
        this.applying = true;
        try {
            for (const [i, d] of this.due) {
                if (n >= APPLY_PER_FRAME) break;
                if (!this.ready(d, now)) continue;
                this.due.delete(i);
                const b = this.list[i];
                if (!b.alive) continue;
                n++;
                bl.destroy(b, g, null);
            }
            n = 0;
            for (const [i, d] of this.dueBr) {
                if (n >= BRIDGES_PER_FRAME) break;
                if (!this.ready(d, now)) continue;
                this.dueBr.delete(i);
                const br = this.bridges[i];
                if (!br.alive) continue;
                n++;
                br.hitS = d.s;
                br.destroy(null);
            }
        } finally { this.applying = false; }
    }

    // ═════════════ A newcomer: the state so far, from the host ═════════════
    // ask the room's host (right after joining, after a reconnection, and again if the host leaves before answering)
    ask() {
        const mp = this.mp, host = mp.room.host;
        if (!this.bl || !mp.link || host === mp.me.id || !mp.peers.has(host)) { this.want = null; return; }
        this.want = { host, until: mp.now() + SYNC_WAIT, got: new Set(), parts: Math.ceil(this.list.length / (32 * SYNC_WORDS)) };
        mp.send(['sync', 0], host);
    }

    // the host left: ask the next one (or we are it: what we have is the room's)
    hostChanged() { if (this.want) this.ask(); }

    onSync(peer, e) {
        const mp = this.mp, now = mp.now();
        if (!this.bl) return;
        if (e[1] === 0) {
            // asked: we answer if we are the host, a couple of times a peer at most
            if (!mp.isHost || !allow(peer.syncAsk || (peer.syncAsk = {}), now, 0.2, 2)) return;
            return this.answer(peer.id);
        }
        // the host's answer: from the host, while we wait for it, for our very towns and bridges
        const w = this.want;
        if (!w || peer.id !== mp.room.host || peer.id !== w.host || now > w.until) return;
        if (e[1] === 3) return this.onDamage(e);
        if (e[1] === 2) return this.onBridges(e);
        if (e[1] !== 1) return;
        const part = int(e[3], 0, w.parts - 1);
        if (part < 0 || e[4] !== w.parts || e[5] !== this.list.length || e[6] !== this.digest || w.got.has(part)) return;
        w.got.add(part);
        const bl = this.bl, n = this.list.length;
        for (let k = 0; k < SYNC_WORDS && SYNC_HEAD + k < e.length; k++) {
            const word = int(e[SYNC_HEAD + k], 0, 4294967295);
            if (word <= 0) continue;
            for (let j = 0; j < 32; j++) {
                if (!((word >>> j) & 1)) continue;
                const i = (part * SYNC_WORDS + k) * 32 + j;
                if (i < n && this.list[i].alive) { bl.ruin(this.list[i]); this.due.delete(i); }
            }
        }
        if (w.got.size >= w.parts) this.want = null;
    }

    // ['sync', 3, epoch, count, digest, …index × 256 + what is left (1 … 254)]: standing buildings that are damaged
    onDamage(e) {
        if (e[3] !== this.list.length || e[4] !== this.digest) return;
        for (let k = DMG_HEAD; k < e.length; k++) {
            const x = e[k];
            if (typeof x !== 'number' || x !== Math.floor(x)) continue;
            const i = int(Math.floor(x / 256), 0, this.list.length - 1), q = x & 255;
            if (i < 0 || q < 1 || q > 254) continue;
            this.wound(this.list[i], q / 255);
        }
    }

    // ['sync', 2, epoch, count, digest, …(bridge entry, state)]: state ≥ 0 down (broke there), < 0 damaged
    onBridges(e) {
        if (e[3] !== this.bridges.length || e[4] !== this.brDigest) return;
        for (let k = DMG_HEAD; k + 1 < e.length; k += 2) {
            const br = this.bridgeOf(e[k]), v = e[k + 1];
            if (!br || !br.alive || typeof v !== 'number' || !isFinite(v)) continue;
            if (v >= 0) { this.ruinBridge(br, this.breakAt(br, v)); this.dueBr.delete(this.bridges.indexOf(br)); continue; }
            const q = int(-v, 1, 254);
            if (q > 0) { br.hp = Math.min(br.hp, Math.max(1, br.maxHealth * q / 255)); br.health = br.hp; }
        }
    }

    // a building the host has damaged: as damaged here (never more whole than we have it; scorched and smoking past half,
    // as buildings.js damage() leaves it)
    wound(b, frac) {
        const bl = this.bl;
        if (!b.alive) return;
        const hp = Math.max(1, Math.min(b.hp, b.maxHp * frac));
        if (hp >= b.hp) return;
        const before = b.hp;
        b.hp = hp;
        if (hp < b.maxHp * 0.5) {
            if (before >= b.maxHp * 0.5 && !bl.smoking.some(q => q.b === b)) bl.smoking.push({ b, puff: 0 });
            bl.scorch(b, 0.45 + 0.55 * hp / b.maxHp);
        }
    }

    // a bridge that was down before we came: its span gone at once (no fall, no blast, no fire)
    ruinBridge(br, s) {
        const g = br.game;
        br.hitS = s;
        br.game = null; // (bridges.js destroy: no explosion, sound or events without a game)
        this.applying = true;
        try { Object.getPrototypeOf(br).destroy.call(br, null); } finally { br.game = g; this.applying = false; }
        for (const f of br.falling) br.group.remove(f.mesh);
        br.falling = [];
        br.burnT = 0;
    }

    answer(to) {
        const n = this.list.length, list = this.list, epoch = this.epoch = this.epoch % 1e6 + 1;
        // the damaged ones still standing (the worst first, as many as fit)
        const hurt = [];
        for (let i = 0; i < n; i++) { const b = list[i]; if (b.alive && b.hp < b.maxHp && !this.due.has(i)) hurt.push(i); }
        if (hurt.length) {
            hurt.sort((a, b) => list[a].hp / list[a].maxHp - list[b].hp / list[b].maxHp);
            const ent = hurt.slice(0, DMG_PER_EVENT * DMG_EVENTS).map(i => i * 256 + hpByte(list[i].hp, list[i].maxHp));
            for (let k = 0; k < ent.length; k += DMG_PER_EVENT) this.mp.send(['sync', 3, epoch, n, this.digest, ...ent.slice(k, k + DMG_PER_EVENT)], to);
        }
        // the bridges down (or said to have fallen) and damaged
        const brs = [];
        this.bridges.forEach((br, i) => {
            const d = this.dueBr.get(i);
            if (!br.alive || d) brs.push(bridgeEntry(i, br), Math.round(d ? d.s : br.hitS ?? br.len / 2));
            else if (br.hp < br.maxHealth) brs.push(bridgeEntry(i, br), -hpByte(br.hp, br.maxHealth));
        });
        for (let k = 0; k < brs.length; k += 2 * BRS_PER_EVENT) this.mp.send(['sync', 2, epoch, this.bridges.length, this.brDigest, ...brs.slice(k, k + 2 * BRS_PER_EVENT)], to);
        // the buildings down (or said to have fallen and not yet drawn here), last: its last part ends the newcomer's wait
        const words = packBits(n, (i) => !list[i].alive || this.due.has(i)), parts = Math.ceil(n / (32 * SYNC_WORDS));
        for (let p = 0; p < parts; p++) this.mp.send(['sync', 1, epoch, p, parts, n, this.digest, ...words.slice(p * SYNC_WORDS, (p + 1) * SYNC_WORDS)], to);
    }

    // which buildings / bridges are down (tests, tools/net/e2e.mjs)
    downList() { const out = []; this.list.forEach((b, i) => { if (!b.alive) out.push(i); }); return out; }
    bridgesDown() { const out = []; this.bridges.forEach((br, i) => { if (!br.alive) out.push(i); }); return out; }
}

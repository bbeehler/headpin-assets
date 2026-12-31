// @ts-nocheck
// Hammer head-to-head games, played live between two curlers. Every stone is decided here, never on a device:
// the thrower's page sends the aim, release timing and sweeping; this replays it with the same physics, saves it, and the
// other curler's page picks it up and plays it on screen. A throw has a clock; running out loses the stone, and three in
// a row loses the game. Answering, countering and leaving a challenge go straight to the database from the page.
// verify_jwt is off so the browser's CORS preflight gets through; the caller's sign-in is checked here.
import { createClient } from "npm:@supabase/supabase-js@2.120.1";
import * as X from "./engine.js";

const URL_ = Deno.env.get("SUPABASE_URL") ?? "";
function serviceKey() {
  const a = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"); if (a) return a;
  try { const v = Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"))[0]; if (typeof v === "string") return v; } catch (_) { /* fall through */ }
  return Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
}
const admin = createClient(URL_, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
const ORIGINS = ["https://headpin.ca", "https://hammer.headpin.ca", "http://localhost:8766"];
function cors(req) { const o = req.headers.get("origin") || ""; return { "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : "https://headpin.ca", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" }; }
const num = (x, lo, hi) => typeof x === "number" && isFinite(x) && x >= lo && x <= hi;
const CLOCK = 75;       // seconds for each throw, including watching the last stone finish
const HERE = 45;        // both curlers seen in the last 45 seconds: the game can start
const MISSES = 3;       // three missed throws in a row lose the game
const CURLERS = ["canadian_bowler", "canadian_girl", "grandma", "burly", "genz", "retro"];

// the parts of a stone's run the other page needs to play it the same way
const toIntervals = ks => { const out = []; let a = null, p = null; for (const k of ks) { if (a === null) { a = k; p = k; } else if (k === p + 1) p = k; else { out.push([a, p + 1]); a = k; p = k; } } if (a !== null) out.push([a, p + 1]); return out; };

Deno.serve(async req => {
  const H = cors(req), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...H, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: H });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const au = token ? await admin.auth.getUser(token) : null, user = au && au.data && au.data.user;
    if (!user) return json({ error: "Sign in to play." }, 401);
    let b = {}; try { b = await req.json(); } catch (_) { /* empty */ }
    if (typeof b.m !== "string" || !/^[0-9a-f-]{36}$/.test(b.m)) return json({ error: "That match wasn't found." }, 404);
    const load = async () => { const c = await admin.rpc("hammer_h2h_ctx", { u: user.id, m: b.m }); if (c.error) throw c.error; return c.data; };
    let C = await load();
    if (!C) return json({ error: "That match wasn't found." }, 404);
    if (C.blocked) return json({ error: "Your account is blocked." }, 403);
    const me = C.me, ids = [C.match.a, C.match.b];

    // what the page needs to show: the match, whose clock is running and how long is left, and anything new since it last asked
    const reply = async (extra = {}) => {
      const M = C.match, S = C.state;
      const left = M.status === "live" && M.clock_at ? Math.max(0, Math.round(CLOCK - (Date.now() - Date.parse(M.clock_at)) / 1000)) : null;
      let events = [];
      if (typeof b.seq === "number" && b.seq >= 0 && b.seq < M.seq) { const e = await admin.rpc("hammer_h2h_events", { m: b.m, after: Math.floor(b.seq) }); if (!e.error) events = e.data || []; }
      const here = [M.a_here, M.b_here].map(t => !!t && Date.now() - Date.parse(t) < HERE * 1000);
      return json({
        match: { id: M.id, status: M.status, ends: M.ends, stake: M.stake, seq: M.seq, me, names: C.names, here, turn: M.clock_who ? (M.clock_who === user.id ? "me" : "opp") : null, left, clock: CLOCK,
          misses: [M.misses_a, M.misses_b], winner: M.winner ? (M.winner === user.id ? "me" : "opp") : null, forfeit: M.forfeit_by ? (M.forfeit_by === user.id ? "me" : "opp") : null,
          scores: M.status === "done" ? [M.a_score, M.b_score] : null, powers: C.powers, curlers: [M.a_curler, M.b_curler], countries: [M.a_country || null, M.b_country || null] },
        state: S ? X.view(S) : null, events, ...extra });
    };
    // saves a turn; another request got there first if the move number moved on
    const save = async (S, evs, nextWho, misses, at = null) => {
      const r = at ? await admin.rpc("hammer_h2h_save_at", { m: b.m, expect: C.match.seq, state: S, evs, next_who: nextWho, miss_a: misses[0], miss_b: misses[1], at })
        : await admin.rpc("hammer_h2h_save", { m: b.m, expect: C.match.seq, state: S, evs, next_who: nextWho, miss_a: misses[0], miss_b: misses[1] });
      if (r.error) throw r.error; return r.data;
    };
    const finish = async (S, forfeitTeam) => {
      const f = await admin.rpc("hammer_h2h_finish", { m: b.m, mine: S.scores[0], theirs: S.scores[1], forfeit: forfeitTeam === null ? null : ids[forfeitTeam] });
      if (f.error) throw f.error; return f.data;
    };
    const whoThrows = S => S.over ? null : ids[X.thrower(S)];

    // the clock ran out on the curler whose throw it is: that stone is lost; three in a row and the game is over
    const tick = async () => {
      for (let guard = 0; guard < 8; guard++) {
        const M = C.match; if (M.status !== "live" || !M.clock_at || !C.state) return;
        if ((Date.now() - Date.parse(M.clock_at)) / 1000 < CLOCK + 3) return;
        const S = C.state, t = X.thrower(S), misses = [M.misses_a, M.misses_b];
        misses[t]++;
        const evs = [{ kind: "miss", team: t, end: S.end, n: S.n }];
        if (misses[t] >= MISSES) {
          const sv = await save(S, [{ kind: "gone", team: t }], null, misses); if (sv < 0) { C = await load(); continue; }
          await finish(S, t); C = await load(); return;
        }
        X.missStone(S); S.pend = null;
        if (S.n >= 16) evs.push({ kind: "end", ...X.endEnd(S) });
        if (!S.over) S.pend = X.pendFor(S);
        const sv = await save(S, evs, whoThrows(S), misses, new Date(Date.parse(M.clock_at) + (CLOCK + 3) * 1000).toISOString());
        if (sv >= 0 && S.over) await finish(S, null);
        C = await load();
      }
    };

    if (b.action === "state") {
      const hr = await admin.rpc("hammer_h2h_here", { u: user.id, m: b.m, cur: CURLERS.includes(b.curler) ? b.curler : "", ctry: typeof b.country === "string" ? b.country.slice(0, 8) : "" }); if (hr.error) throw hr.error;
      C = await load();
      const M = C.match;
      if (M.status === "open") {
        if (!C.member) return reply({ need: "join" });
        if (C.closed) return reply({ need: "closed" });
        const here = [M.a_here, M.b_here].map(t => !!t && Date.now() - Date.parse(t) < HERE * 1000);
        if (here[0] && here[1]) {
          const seed = (crypto.getRandomValues(new Uint32Array(1))[0]) >>> 0;
          const ca = CURLERS.includes(M.a_curler) ? M.a_curler : "canadian_bowler", cb = CURLERS.includes(M.b_curler) ? M.b_curler : "canadian_bowler";
          const S = X.newMatch(seed, M.ends, ca, cb); S.pend = X.pendFor(S);
          const bg = await admin.rpc("hammer_h2h_begin", { m: b.m, state: S, first_who: ids[X.thrower(S)] }); if (bg.error) throw bg.error;
          C = await load();
          if (bg.data === "low") return reply({ note: "Called off: one of you doesn't have the 1,000 tokens for the entry. Any bets came back." });
        }
        return reply();
      }
      if (M.status === "live") await tick();
      return reply();
    }

    if (b.action === "throw") {
      if (C.match.status !== "live" || !C.state) return reply({ error: "That game isn't being played right now." });
      await tick();
      const S = C.state, M = C.match;
      if (M.status !== "live") return reply({ error: "The game is over." });
      if (S.over || !S.pend || X.thrower(S) !== me) return reply({ error: "It isn't your throw." });
      if (b.n !== S.n || b.end !== S.end) return reply({ error: "Out of step with the game." });
      if (!num(b.p, 0, 1) || !num(b.v, 1.0, 4.6) || !num(b.bx, -2.7, 2.7) || (b.spin !== 1 && b.spin !== -1) || (b.kind !== "draw" && b.kind !== "hit")) return json({ error: "That throw doesn't look right." }, 400);
      const sweeps = []; if (Array.isArray(b.sweeps)) for (const iv of b.sweeps.slice(0, 400)) { if (Array.isArray(iv) && num(iv[0], 0, 8000) && num(iv[1], 0, 8000)) for (let k = Math.floor(iv[0]); k < Math.min(Math.floor(iv[1]), 8000); k++) sweeps.push(k); }
      const pow = C.powers[me] || {}, misses = [M.misses_a, M.misses_b]; misses[me] = 0;
      const evs = [];
      if (b.p >= 0.98) { S.n++; evs.push({ kind: "throw", team: me, note: "hog_hold", stones: X.view(S).stones, stamT: S.stamT }); }
      else {
        const stam0 = S.stamT[me], sh = X.playerShot(S, b, pow);
        const res = X.humanStone(S, me, sh, sweeps, pow);
        evs.push({ kind: "throw", team: me, shot: { bx: sh.bx, v: sh.v, spin: sh.spin, ang: sh.ang, yRel: sh.yRel }, sweeps: toIntervals(sweeps), pow: { sweep: pow.sweep || 0, tire: pow.tire || 0 }, stam0, note: res.note, stones: X.view(S).stones, stamT: S.stamT });
      }
      S.pend = null; S.thrown = (S.thrown || 0) + 1;
      if (S.n >= 16) evs.push({ kind: "end", ...X.endEnd(S) });
      if (!S.over) S.pend = X.pendFor(S);
      const seq0 = M.seq, sv = await save(S, evs, whoThrows(S), misses);
      if (sv < 0) { C = await load(); return reply({ error: "Out of step with the game." }); }
      let result = null;
      if (S.over) result = await finish(S, null);
      C = await load();
      b.seq = seq0; // send back this throw's events too, so the thrower's page snaps to exactly what was saved
      return reply({ result });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e) { console.error(e); return json({ error: "Try again in a minute." }, 500); }
});

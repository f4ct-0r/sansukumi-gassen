// 三す組合戦：審判（ホストの端末だけで動く状態機械）
// 状態は JSON にできる形だけで持ち、localStorage に保存して再開できるようにする。
import {
  UNITS, START_TROOPS, TIMERS, DISCONNECT_WAIT,
  effectiveSettings, validateAlloc, validateAdjust, adjustLimit, evenAlloc,
  resolveRound, battleWinner, stealAmount, rollHazard, dealCard, engunBonus, predictBonus,
  ranks, sanitizeName,
} from './logic.js';

export const MAX_PLAYERS = 6;
const SIDES = ['a', 'd'];
const other = (s) => (s === 'a' ? 'd' : 'a');
const clone = (x) => JSON.parse(JSON.stringify(x));
const pickRandom = (arr, rng) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

export function createState(code, hostPid, hostName, now = 0) {
  return {
    v: 1,
    code,
    seq: 1,
    hostPid,
    phase: 'lobby',
    settings: { attacks: null, rate: null, timer: 'normal', hazards: true },
    players: [mkPerson(hostPid, hostName, now)],
    watchers: [],
    hits: {},
    startOffset: 0,
    gameNo: 0,
    game: null,
    battle: null,
    deadline: null,
    final: null,
    debug: { tscale: 1, dscale: 1 },
  };
}

function mkPerson(pid, name, now) {
  return { pid, name: sanitizeName(name), troops: START_TROOPS, connected: true, lastSeen: now, disconnectedAt: null, w: 0, l: 0 };
}

const findPlayer = (s, pid) => s.players.find((p) => p.pid === pid);
const findAny = (s, pid) => findPlayer(s, pid) || s.watchers.find((p) => p.pid === pid);

export function bump(s) {
  s.seq++;
}

// ---- 入室・接続 ----
export function join(s, pid, name, now) {
  if (typeof pid !== 'string' || pid.length < 4 || pid.length > 40) return null;
  let p = findAny(s, pid);
  if (p) {
    p.name = sanitizeName(name);
    p.connected = true;
    p.lastSeen = now;
    p.disconnectedAt = null;
    bump(s);
    return findPlayer(s, pid) ? 'player' : 'watcher';
  }
  if (s.phase === 'lobby' && s.players.length < MAX_PLAYERS) {
    s.players.push(mkPerson(pid, name, now));
    bump(s);
    return 'player';
  }
  s.watchers.push(mkPerson(pid, name, now));
  bump(s);
  return 'watcher';
}

export function setConnected(s, pid, on, now) {
  const p = findAny(s, pid);
  if (!p || pid === s.hostPid) return false;
  if (on) {
    p.lastSeen = now;
    if (!p.connected) {
      p.connected = true;
      p.disconnectedAt = null;
      bump(s);
      return true;
    }
    return false;
  }
  if (p.connected) {
    p.connected = false;
    p.disconnectedAt = now;
    bump(s);
    return true;
  }
  return false;
}

// ---- 設定 ----
export function updateSettings(s, patch) {
  if (s.phase !== 'lobby' && s.phase !== 'gameEnd') return false;
  const n = { ...s.settings };
  if ('attacks' in patch) {
    const a = patch.attacks;
    if (a === null || (Number.isInteger(a) && a >= 1 && a <= 9)) n.attacks = a; else return false;
  }
  if ('rate' in patch) {
    const r = patch.rate;
    if (r === null || (Number.isInteger(r) && r >= 5 && r <= 30)) n.rate = r; else return false;
  }
  if ('timer' in patch) {
    if (!(patch.timer in TIMERS)) return false;
    n.timer = patch.timer;
  }
  if ('hazards' in patch) {
    if (typeof patch.hazards !== 'boolean') return false;
    n.hazards = patch.hazards;
  }
  s.settings = n;
  bump(s);
  return true;
}

// ---- 時間 ----
function phaseDuration(s, phase) {
  const t = TIMERS[s.settings.timer];
  const ts = s.debug.tscale || 1;
  const ds = s.debug.dscale || 1;
  if (phase === 'roundResult') return 6800 * ds;
  if (phase === 'battleEnd') return 5500 * ds;
  if (!t) return null;
  if (phase === 'round') return t.pick * ts;
  if (['choose', 'alloc', 'adjust', 'gunshi'].includes(phase)) return t.alloc * ts;
  return null;
}
function setPhase(s, phase, now) {
  s.phase = phase;
  const d = phaseDuration(s, phase);
  s.deadline = d == null ? null : now + d;
  s.phaseAt = now;
  bump(s);
}

// ---- 試合の開始 ----
export function startGame(s, rng, now) {
  if (s.phase !== 'lobby' && s.phase !== 'gameEnd') return false;
  if (s.phase === 'gameEnd') seatWatchers(s);
  if (s.players.length < 2) return false;
  const n = s.players.length;
  const eff = effectiveSettings(s.settings, n);
  const pids = s.players.map((p) => p.pid);
  const off = s.startOffset % n;
  const order = pids.slice(off).concat(pids.slice(0, off));
  for (const p of s.players) {
    p.troops = START_TROOPS;
    p.w = 0;
    p.l = 0;
  }
  s.hits = {};
  s.gameNo++;
  s.game = { order, attacks: eff.attacks, rate: eff.rate, turn: 0, total: n * eff.attacks, done: {}, log: [] };
  s.battle = null;
  s.final = null;
  setPhase(s, 'choose', now);
  return true;
}

function seatWatchers(s) {
  while (s.watchers.length && s.players.length < MAX_PLAYERS) s.players.push(s.watchers.shift());
}

// 「もう一度」：最初の人を1人ずらしてすぐ始める
export function again(s, rng, now) {
  if (s.phase !== 'gameEnd') return false;
  s.startOffset++;
  return startGame(s, rng, now);
}
export function backToLobby(s, now) {
  if (s.phase !== 'gameEnd') return false;
  s.startOffset++;
  seatWatchers(s);
  s.game = null;
  s.battle = null;
  s.final = null;
  setPhase(s, 'lobby', now);
  return true;
}

export const attackerOf = (s) => (s.game ? s.game.order[s.game.turn % s.game.order.length] : null);

// ---- 戦いの準備 ----
function setupBattle(s, a, d, rng, now) {
  const pa = findPlayer(s, a);
  const pd = findPlayer(s, d);
  const base = { a: pa.troops, d: pd.troops };
  const hazard = rollHazard(s.settings.hazards, rng);
  let card = dealCard(base.a, base.d, s.players.map((p) => p.troops), rng, s.settings.hazards);
  // テスト専用：ローカル通信モードで札を順に強制する（守る側が持つ）
  const forced = s.debug && Array.isArray(s.debug.forceCards) ? s.debug.forceCards : null;
  if (forced && forced.length) card = { holder: 'd', id: forced.shift() };
  const totals = { ...base };
  if (card && card.id === 'engun') {
    const h = card.holder;
    totals[h] = base[h] + engunBonus(base[h], base[other(h)]);
  }
  s.battle = {
    a, d, base, totals, card,
    randomHazard: hazard,
    hazard,
    hazardBy: hazard ? 'random' : null,
    alloc: { a: null, d: null },
    orig: { a: null, d: null },
    show: { a: null, d: null },
    tenyomi: null,
    adj: { a: false, d: false },
    adjMoved: { a: false, d: false },
    gunshiDone: false,
    picks: { a: null, d: null },
    used: { a: [], d: [] },
    rounds: [],
    flags: { haisui: false, teppeki: false },
    preds: {},
    result: null,
  };
  setPhase(s, 'alloc', now);
}

const sideOf = (b, pid) => (b ? (b.a === pid ? 'a' : b.d === pid ? 'd' : null) : null);
const holds = (b, side, id) => !!(b.card && b.card.holder === side && b.card.id === id);

// ---- 入力の受け付け（参加者からの入力はすべてここで検査する） ----
export function act(s, pid, a, rng, now) {
  if (!a || typeof a !== 'object' || typeof a.k !== 'string') return false;
  if (!findAny(s, pid)) return false;
  switch (a.k) {
    case 'target': return actTarget(s, pid, a, rng, now);
    case 'alloc': return actAlloc(s, pid, a, now);
    case 'adjust': return actAdjust(s, pid, a, now);
    case 'pick': return actPick(s, pid, a, now);
    case 'predict': return actPredict(s, pid, a);
    default: return false;
  }
}

function actTarget(s, pid, a, rng, now) {
  if (s.phase !== 'choose' || attackerOf(s) !== pid) return false;
  if (typeof a.target !== 'string' || a.target === pid || !findPlayer(s, a.target)) return false;
  setupBattle(s, pid, a.target, rng, now);
  return true;
}

function actAlloc(s, pid, a, now) {
  const b = s.battle;
  const side = sideOf(b, pid);
  if (s.phase !== 'alloc' || !side || b.alloc[side]) return false;
  if (!validateAlloc(a.alloc, b.totals[side])) return false;
  if (holds(b, side, 'fukuhei') && !UNITS.includes(a.show)) return false;
  if (holds(b, side, 'tenyomi') && !UNITS.includes(a.hazard)) return false;
  b.alloc[side] = { K: a.alloc.K, Y: a.alloc.Y, S: a.alloc.S };
  if (holds(b, side, 'fukuhei')) b.show[side] = a.show;
  if (holds(b, side, 'tenyomi')) b.tenyomi = a.hazard;
  bump(s);
  if (b.alloc.a && b.alloc.d) afterAlloc(s, now);
  return true;
}

function afterAlloc(s, now) {
  const b = s.battle;
  b.orig = { a: clone(b.alloc.a), d: clone(b.alloc.d) };
  if (b.tenyomi) {
    b.hazard = b.tenyomi;
    b.hazardBy = 'tenyomi';
  }
  setPhase(s, 'adjust', now);
}

const gunshiSide = (b) => (b.card && b.card.id === 'gunshi' ? b.card.holder : null);

function actAdjust(s, pid, a, now) {
  const b = s.battle;
  const side = sideOf(b, pid);
  if (!side) return false;
  if (s.phase === 'adjust') {
    if (b.adj[side] || gunshiSide(b) === side) return false;
    if (!applyAdjust(b, side, a.alloc)) return false;
    b.adj[side] = true;
    bump(s);
    if (SIDES.every((x) => b.adj[x] || gunshiSide(b) === x)) afterAdjust(s, now);
    return true;
  }
  if (s.phase === 'gunshi') {
    if (gunshiSide(b) !== side || b.gunshiDone) return false;
    if (!applyAdjust(b, side, a.alloc)) return false;
    b.gunshiDone = true;
    b.adj[side] = true;
    startRound(s, now);
    return true;
  }
  return false;
}

// alloc が null なら「直さない」
function applyAdjust(b, side, next) {
  if (next === null || next === undefined) return true;
  if (!validateAdjust(b.orig[side], next, b.totals[side])) return false;
  b.alloc[side] = { K: next.K, Y: next.Y, S: next.S };
  b.adjMoved[side] = UNITS.some((u) => next[u] !== b.orig[side][u]);
  return true;
}

function afterAdjust(s, now) {
  const b = s.battle;
  if (gunshiSide(b) && !b.gunshiDone) setPhase(s, 'gunshi', now);
  else startRound(s, now);
}

function startRound(s, now) {
  s.battle.picks = { a: null, d: null };
  setPhase(s, 'round', now);
}

function actPick(s, pid, a, now) {
  const b = s.battle;
  const side = sideOf(b, pid);
  if (s.phase !== 'round' || !side || b.picks[side]) return false;
  if (!UNITS.includes(a.unit) || b.used[side].includes(a.unit)) return false;
  b.picks[side] = a.unit;
  bump(s);
  if (b.picks.a && b.picks.d) resolvePicks(s, now);
  return true;
}

function resolvePicks(s, now) {
  const b = s.battle;
  const ua = b.picks.a;
  const ud = b.picks.d;
  const i = b.rounds.length;
  const r = resolveRound({ ua, ud, ta: b.alloc.a[ua], td: b.alloc.d[ud], hazard: b.hazard, card: b.card, roundIndex: i, flags: b.flags });
  b.flags = r.flags;
  b.rounds.push({ ua, ud, ta: b.alloc.a[ua], td: b.alloc.d[ud], rel: r.rel, aa: r.aa, ad: r.ad, win: r.win, notes: r.notes });
  b.used.a.push(ua);
  b.used.d.push(ud);
  b.picks = { a: null, d: null };
  setPhase(s, 'roundResult', now);
}

function actPredict(s, pid, a) {
  const b = s.battle;
  if (!b || (s.phase !== 'adjust' && s.phase !== 'gunshi')) return false;
  if (sideOf(b, pid)) return false;
  if (a.pick !== 'a' && a.pick !== 'd') return false;
  b.preds[pid] = a.pick;
  bump(s);
  return true;
}

function endBattle(s, winner, rng, now) {
  const b = s.battle;
  const loser = other(winner);
  const wp = findPlayer(s, b[winner]);
  const lp = findPlayer(s, b[loser]);
  const amount = stealAmount(lp.troops, s.game.rate, rng);
  lp.troops -= amount;
  wp.troops += amount;
  wp.w++;
  lp.l++;
  const correct = [];
  const bonus = {};
  for (const [pid, pick] of Object.entries(b.preds)) {
    if (pick === winner) {
      s.hits[pid] = (s.hits[pid] || 0) + 1;
      correct.push(pid);
      // 兵を持っている観戦者（プレイヤー）は、当たると自分の兵が1%増える
      const p = findPlayer(s, pid);
      if (p) {
        bonus[pid] = predictBonus(p.troops);
        p.troops += bonus[pid];
        s.game.bonusTotal = (s.game.bonusTotal || 0) + bonus[pid];
      }
    }
  }
  b.result = { winner, amount, correct, bonus };
  s.game.log.unshift({ a: b.a, d: b.d, winner: b[winner], amount });
  s.game.log = s.game.log.slice(0, 40);
  setPhase(s, 'battleEnd', now);
}

function nextTurn(s, rng, now) {
  const g = s.game;
  const att = attackerOf(s);
  g.done[att] = (g.done[att] || 0) + 1;
  g.turn++;
  s.battle = null;
  if (g.turn >= g.total) return finishGame(s, now);
  setPhase(s, 'choose', now);
}

function finishGame(s, now) {
  const rk = ranks(s.players);
  const everyone = s.players.concat(s.watchers);
  const maxHits = Math.max(0, ...everyone.map((p) => s.hits[p.pid] || 0));
  s.final = {
    gameNo: s.gameNo,
    at: now,
    players: s.players
      .map((p) => ({ pid: p.pid, name: p.name, troops: p.troops, rank: rk[p.pid], w: p.w, l: p.l, hits: s.hits[p.pid] || 0 }))
      .sort((x, y) => x.rank - y.rank),
    predictors: maxHits > 0 ? everyone.filter((p) => (s.hits[p.pid] || 0) === maxHits).map((p) => ({ pid: p.pid, name: p.name, hits: maxHits })) : [],
  };
  setPhase(s, 'gameEnd', now);
}

// ---- 入力待ちの人 ----
export function pending(s) {
  const b = s.battle;
  switch (s.phase) {
    case 'choose': return [attackerOf(s)];
    case 'alloc': return SIDES.filter((x) => !b.alloc[x]).map((x) => b[x]);
    case 'adjust': return SIDES.filter((x) => !b.adj[x] && gunshiSide(b) !== x).map((x) => b[x]);
    case 'gunshi': return b.gunshiDone ? [] : [b[gunshiSide(b)]];
    case 'round': return SIDES.filter((x) => !b.picks[x]).map((x) => b[x]);
    default: return [];
  }
}

// 自動の動き（時間切れ・切断）
export function autoAct(s, pid, rng, now) {
  const b = s.battle;
  const side = sideOf(b, pid);
  switch (s.phase) {
    case 'choose': {
      const others = s.players.filter((p) => p.pid !== pid);
      const max = Math.max(...others.map((p) => p.troops));
      const t = pickRandom(others.filter((p) => p.troops === max), rng);
      return act(s, pid, { k: 'target', target: t.pid }, rng, now);
    }
    case 'alloc':
      return act(s, pid, { k: 'alloc', alloc: evenAlloc(b.totals[side]), show: pickRandom(UNITS, rng), hazard: pickRandom(UNITS, rng) }, rng, now);
    case 'adjust':
    case 'gunshi':
      return act(s, pid, { k: 'adjust', alloc: null }, rng, now);
    case 'round':
      return act(s, pid, { k: 'pick', unit: pickRandom(UNITS.filter((u) => !b.used[side].includes(u)), rng) }, rng, now);
    default:
      return false;
  }
}

// 定期的に呼ぶ。状態が変わったら true。
export function tick(s, rng, now) {
  let changed = false;
  for (let guard = 0; guard < 20; guard++) {
    const before = s.seq;
    step(s, rng, now);
    if (s.seq === before) break;
    changed = true;
  }
  return changed;
}

function step(s, rng, now) {
  if (s.phase === 'roundResult') {
    if (s.deadline != null && now >= s.deadline) {
      const w = battleWinner(s.battle.rounds);
      if (w) endBattle(s, w, rng, now);
      else startRound(s, now);
    }
    return;
  }
  if (s.phase === 'battleEnd') {
    if (s.deadline != null && now >= s.deadline) nextTurn(s, rng, now);
    return;
  }
  const waitFor = pending(s);
  if (!waitFor.length) return;
  const timeUp = s.deadline != null && now >= s.deadline;
  for (const pid of waitFor) {
    const p = findPlayer(s, pid);
    const gone = p && !p.connected && p.disconnectedAt != null && now - p.disconnectedAt >= DISCONNECT_WAIT;
    if (timeUp || gone) {
      if (autoAct(s, pid, rng, now)) return; // 段階が進んだら、次の step で改めて判断する
    }
  }
}

// ホストが開き直したとき：他の人は切断扱いにし、制限時間を今から数え直す
export function resume(s, now) {
  for (const p of s.players.concat(s.watchers)) {
    if (p.pid === s.hostPid) {
      p.connected = true;
      continue;
    }
    p.connected = false;
    p.disconnectedAt = now;
  }
  const d = phaseDuration(s, s.phase);
  s.deadline = d == null ? null : now + d;
  bump(s);
}

// ---- 本人用の情報（ホストの画面もこれだけで描く） ----
function maskAlloc(alloc, show) {
  if (!alloc) return null;
  if (!show) return clone(alloc);
  const m = { K: null, Y: null, S: null };
  m[show] = alloc[show];
  return m;
}

export function viewFor(s, pid, now = 0) {
  const n = s.players.length;
  const rk = ranks(s.players);
  const att = attackerOf(s);
  const g = s.game;
  const v = {
    seq: s.seq,
    code: s.code,
    phase: s.phase,
    me: pid,
    host: s.hostPid,
    seat: findPlayer(s, pid) ? 'player' : 'watcher',
    settings: clone(s.settings),
    eff: effectiveSettings(s.settings, Math.max(2, n)),
    players: s.players.map((p) => ({
      pid: p.pid, name: p.name, troops: p.troops, rank: rk[p.pid], connected: p.connected,
      left: g ? g.attacks - (g.done[p.pid] || 0) : null,
    })),
    watchers: s.watchers.map((p) => ({ pid: p.pid, name: p.name, connected: p.connected })),
    turn: g ? { attacker: att, no: Math.min(g.turn + 1, g.total), total: g.total, attacks: g.attacks, rate: g.rate } : null,
    remain: s.deadline != null ? Math.max(0, s.deadline - now) : null,
    waiting: pending(s),
    log: g ? clone(g.log.slice(0, 12)) : [],
    hits: s.hits[pid] || 0,
    battle: null,
    final: s.final ? clone(s.final) : null,
  };
  const b = s.battle;
  if (!b) return v;
  const side = sideOf(b, pid);
  const role = side || 'spec';
  const afterAllocPhase = s.phase !== 'alloc';
  const pb = {
    a: b.a, d: b.d, role,
    base: clone(b.base), totals: clone(b.totals), card: clone(b.card),
    // 天読みの選択は、分け方の公開と同時に知らせる
    hazard: afterAllocPhase ? b.hazard : b.randomHazard,
    hazardBy: afterAllocPhase ? b.hazardBy : b.randomHazard ? 'random' : null,
    submitted: {
      a: s.phase === 'alloc' ? !!b.alloc.a : s.phase === 'adjust' ? b.adj.a : s.phase === 'round' ? !!b.picks.a : false,
      d: s.phase === 'alloc' ? !!b.alloc.d : s.phase === 'adjust' ? b.adj.d : s.phase === 'round' ? !!b.picks.d : false,
    },
    rounds: clone(b.rounds),
    used: clone(b.used),
    result: clone(b.result),
    predCount: Object.keys(b.preds).length,
    myPred: b.preds[pid] || null,
    adjLimit: { a: adjustLimit(b.totals.a), d: adjustLimit(b.totals.d) },
  };
  if (side) {
    const o = other(side);
    pb.mine = {
      alloc: b.alloc[side] ? clone(b.alloc[side]) : null,
      orig: b.orig[side] ? clone(b.orig[side]) : null,
      show: b.show[side],
      tenyomi: holds(b, side, 'tenyomi') ? b.tenyomi : null,
      adjusted: b.adj[side],
      pick: b.picks[side],
    };
    pb.opp = {
      // 公開されるのは「直す前」の分け方。伏兵なら選んだ1隊だけ。
      revealed: afterAllocPhase ? maskAlloc(b.orig[o], b.show[o]) : null,
      // 軍師の後出しのときだけ、相手の最終的な分け方
      final: gunshiSide(b) === side && (s.phase === 'gunshi' || b.gunshiDone) ? clone(b.alloc[o]) : null,
    };
  } else {
    pb.full = {
      alloc: clone(b.alloc),
      orig: clone(b.orig),
      show: clone(b.show),
      tenyomi: b.tenyomi,
    };
  }
  v.battle = pb;
  return v;
}

// ---- 参加者側：受け取った状態の検査 ----
export function acceptView(lastSeq, msg) {
  if (!msg || typeof msg !== 'object' || msg.t !== 'view') return false;
  const v = msg.v;
  if (!v || typeof v !== 'object') return false;
  if (!Number.isInteger(v.seq) || v.seq <= lastSeq) return false;
  if (typeof v.phase !== 'string' || !Array.isArray(v.players) || !Array.isArray(v.watchers)) return false;
  if (typeof v.code !== 'string' || typeof v.me !== 'string') return false;
  for (const p of v.players) {
    if (!p || typeof p.pid !== 'string' || typeof p.name !== 'string' || !Number.isInteger(p.troops)) return false;
  }
  if (v.battle !== null && (typeof v.battle !== 'object' || !Array.isArray(v.battle.rounds))) return false;
  return true;
}

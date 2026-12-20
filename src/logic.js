// 三す組合戦：計算ロジック（純粋関数のみ。ブラウザと Node の両方で使う）

export const UNITS = ['K', 'Y', 'S'];
export const UNIT_NAME = { K: '騎兵', Y: '弓兵', S: '槍兵' };
export const UNIT_CHAR = { K: '騎', Y: '弓', S: '槍' };
// a が b に相性で強いか（騎→弓→槍→騎）
const BEATS = { K: 'Y', Y: 'S', S: 'K' };
export const beats = (a, b) => BEATS[a] === b;

export const START_TROOPS = 1000;
export const HAZARD_CHANCE = 0.3;
export const ADJUST_RATE = 0.2;
export const CARD_GAP = 0.9;
// 1隊の最低の兵（合計の5%。0の隊は作れない）
export const MIN_UNIT_RATE = 0.05;
export function minUnit(total) {
  return Math.max(1, Math.floor(total * MIN_UNIT_RATE));
}

export const CARDS = {
  gouketsu: { name: '豪傑', short: '相性で勝つと相手の隊が1/3。あいこでも相手が2/3に' },
  gunshi: { name: '軍師', short: '相手が直した後の分け方を見てから、自分が直せる' },
  fukuhei: { name: '伏兵', short: '公開のとき、自分の分け方は選んだ1隊だけ見せる' },
  kishu: { name: '奇襲', short: '1回戦目に相性で勝つと、相手の隊が1/3に' },
  haisui: { name: '背水', short: '最初のあいこ1回を、自分の相性勝ちにする' },
  teppeki: { name: '鉄壁', short: '最初に相性で負けたとき1回だけ、自分の隊が減らない' },
  engun: { name: '援軍', short: 'この戦いだけ、相手との差の半分だけ兵が増える' },
  tenyomi: { name: '天読み', short: '障害の兵種を自分で選ぶ（2人両方に効く）' },
};
export const CARD_IDS = Object.keys(CARDS);
export const NORMAL_CARDS = CARD_IDS.filter((c) => c !== 'gouketsu');

export const TIMERS = {
  none: null,
  slow: { alloc: 90000, pick: 30000 },
  normal: { alloc: 60000, pick: 20000 },
  fast: { alloc: 30000, pick: 10000 },
};
export const TIMER_LABEL = { none: 'なし', slow: 'ゆっくり', normal: 'ふつう', fast: 'はやい' };
export const DISCONNECT_WAIT = 15000;

// ---- 設定の初期値 ----
// 試合全体で5〜8戦ほどになるように（2人3回・3〜4人2回・5〜6人1回）
export function defaultAttacks(n) {
  if (n <= 2) return 3;
  if (n <= 4) return 2;
  return 1;
}
export function defaultRate(n) {
  return n <= 2 ? 10 : 20;
}
export function effectiveSettings(settings, n) {
  return {
    attacks: settings.attacks == null ? defaultAttacks(n) : settings.attacks,
    rate: settings.rate == null ? defaultRate(n) : settings.rate,
    timer: settings.timer,
    hazards: settings.hazards,
  };
}

// ---- 分け方 ----
const isInt = (x) => typeof x === 'number' && Number.isInteger(x);

export function isAlloc(a) {
  return (
    a !== null &&
    typeof a === 'object' &&
    !Array.isArray(a) &&
    UNITS.every((u) => isInt(a[u]) && a[u] >= 0) &&
    Object.keys(a).length === 3
  );
}
export function sumAlloc(a) {
  return a.K + a.Y + a.S;
}
export function validateAlloc(a, total) {
  return isAlloc(a) && sumAlloc(a) === total && UNITS.every((u) => a[u] >= minUnit(total));
}
export function adjustLimit(total) {
  return Math.floor(total * ADJUST_RATE);
}
// 増やした隊の増加分の合計
export function movedAmount(prev, next) {
  return UNITS.reduce((s, u) => s + Math.max(0, next[u] - prev[u]), 0);
}
export function validateAdjust(prev, next, total) {
  return validateAlloc(next, total) && movedAmount(prev, next) <= adjustLimit(total);
}
export function evenAlloc(total) {
  const base = Math.floor(total / 3);
  const r = total - base * 3;
  return { K: base + (r > 0 ? 1 : 0), Y: base + (r > 1 ? 1 : 0), S: base };
}

// ---- 1回戦の計算 ----
// 効果の順番：
// 1) 相性：同じ兵種はあいこ。障害の兵種はどれにも負ける（両方なら あいこ）。それ以外は三すくみ。
// 2) 背水：最初のあいこ1回を持ち主の相性勝ちにする（障害どうしのあいこも含む）。
// 3) 相性で負けた隊を減らす：鉄壁の初回は減らない（障害による負けにも効く）。
//    減らす割合は、勝った側が豪傑なら1/3、奇襲で1回戦目なら1/3、それ以外は1/2。
//    あいこで豪傑の持ち主がいれば、相手の隊が2/3。
// 4) 兵が多い方がその回の勝ち。同じなら引き分け。
export function relation(ua, ud, hazard) {
  if (hazard) {
    const ha = ua === hazard;
    const hd = ud === hazard;
    if (ha && hd) return 'tie';
    if (ha) return 'd';
    if (hd) return 'a';
  }
  if (ua === ud) return 'tie';
  return beats(ua, ud) ? 'a' : 'd';
}

const other = (s) => (s === 'a' ? 'd' : 'a');

export function resolveRound({ ua, ud, ta, td, hazard = null, card = null, roundIndex = 0, flags = {} }) {
  const f = { haisui: !!flags.haisui, teppeki: !!flags.teppeki };
  const notes = [];
  let rel = relation(ua, ud, hazard);
  if (hazard && (ua === hazard || ud === hazard)) notes.push('障害');
  const holder = card ? card.holder : null;
  const cid = card ? card.id : null;

  if (rel === 'tie' && cid === 'haisui' && !f.haisui) {
    rel = holder;
    f.haisui = true;
    notes.push('背水');
  }

  const after = { a: ta, d: td };
  if (rel === 'tie') {
    if (cid === 'gouketsu') {
      const o = other(holder);
      after[o] = Math.floor((after[o] * 2) / 3);
      notes.push('豪傑');
    }
  } else {
    const loser = other(rel);
    if (cid === 'teppeki' && holder === loser && !f.teppeki) {
      f.teppeki = true;
      notes.push('鉄壁');
    } else if (cid === 'gouketsu' && holder === rel) {
      after[loser] = Math.floor(after[loser] / 3);
      notes.push('豪傑');
    } else if (cid === 'kishu' && holder === rel && roundIndex === 0) {
      after[loser] = Math.floor(after[loser] / 3);
      notes.push('奇襲');
    } else {
      after[loser] = Math.floor(after[loser] / 2);
    }
  }
  let win = null;
  if (after.a > after.d) win = 'a';
  else if (after.d > after.a) win = 'd';
  return { rel, aa: after.a, ad: after.d, win, flags: f, notes };
}

// ---- 戦いの勝敗 ----
// rounds: [{win:'a'|'d'|null, aa, ad}]。決まっていなければ null。
export function battleWinner(rounds) {
  const w = { a: 0, d: 0 };
  for (const r of rounds) if (r.win) w[r.win]++;
  if (w.a >= 2) return 'a';
  if (w.d >= 2) return 'd';
  if (rounds.length < 3) return null;
  if (w.a !== w.d) return w.a > w.d ? 'a' : 'd';
  const sa = rounds.reduce((s, r) => s + r.aa, 0);
  const sd = rounds.reduce((s, r) => s + r.ad, 0);
  if (sa !== sd) return sa > sd ? 'a' : 'd';
  return 'd';
}

// ---- 奪う量 ----
// 決めた割合の上下1割（相対）でぶれる。整数に丸め、最低1。兵が0にならないよう上限は loser-1。
export function stealAmount(loserTotal, ratePercent, rng = Math.random) {
  const r = (ratePercent / 100) * (0.9 + 0.2 * rng());
  let amt = Math.round(loserTotal * r);
  amt = Math.max(1, amt);
  amt = Math.min(amt, loserTotal - 1);
  return Math.max(0, amt);
}

// ---- 障害 ----
export function rollHazard(enabled, rng = Math.random) {
  if (!enabled) return null;
  if (rng() >= HAZARD_CHANCE) return null;
  return UNITS[Math.min(2, Math.floor(rng() * 3))];
}

// ---- 札の配布 ----
// baseA/baseD：戦う2人の本来の兵。all：全員の兵。戻り値 {holder:'a'|'d', id} か null。
export function dealCard(baseA, baseD, all, rng = Math.random, hazardsOn = true) {
  let holder = null;
  if (baseA < baseD * CARD_GAP) holder = 'a';
  else if (baseD < baseA * CARD_GAP) holder = 'd';
  if (!holder) return null;
  const mine = holder === 'a' ? baseA : baseD;
  const min = Math.min(...all);
  if (mine === min) return { holder, id: 'gouketsu' };
  const pool = hazardsOn ? NORMAL_CARDS : NORMAL_CARDS.filter((c) => c !== 'tenyomi');
  return { holder, id: pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))] };
}

// 観戦者の予想が当たったときのご褒美：自分の兵の1%（切り捨て、最低1）
export const PREDICT_BONUS_RATE = 0.01;
export function predictBonus(troops) {
  return Math.max(1, Math.floor(troops * PREDICT_BONUS_RATE));
}

export function engunBonus(mine, theirs) {
  return Math.max(0, Math.floor((theirs - mine) / 2));
}

// ---- 順位（同じ兵は同率） ----
export function ranks(list) {
  // list: [{pid, troops}] → {pid: rank}
  const out = {};
  for (const p of list) out[p.pid] = 1 + list.filter((q) => q.troops > p.troops).length;
  return out;
}

export function sanitizeName(s) {
  if (typeof s !== 'string') return '名無し';
  const t = Array.from(s.replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0, 20).join('');
  return t || '名無し';
}

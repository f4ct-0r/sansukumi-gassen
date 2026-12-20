import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createState, join, startGame, act, tick, viewFor, acceptView, setConnected, again, attackerOf,
  updateSettings, resume, pending,
} from '../src/engine.js';

const rng0 = () => 0.99; // 障害なし（0.3以上）
const mk = (n = 3) => {
  const s = createState('ABCDEF', 'host', 'ほすと', 0);
  for (let i = 1; i < n; i++) join(s, 'p' + i + 'xxxx', 'P' + i, 0);
  return s;
};
const pids = (s) => s.players.map((p) => p.pid);

// 札を強制的に設定した戦いを作る
function battleWith(s, card, now = 0) {
  startGame(s, rng0, now);
  const a = attackerOf(s);
  const d = pids(s).find((x) => x !== a);
  assert.ok(act(s, a, { k: 'target', target: d }, rng0, now));
  s.battle.card = card;
  if (card && card.id === 'engun') {
    const h = card.holder;
    const o = h === 'a' ? 'd' : 'a';
    s.battle.totals[h] = s.battle.base[h] + Math.floor((s.battle.base[o] - s.battle.base[h]) / 2);
  }
  return { a, d };
}

test('手番でない人の入力・形が変な入力を捨てる', () => {
  const s = mk(3);
  startGame(s, rng0, 0);
  const a = attackerOf(s);
  const notA = pids(s).find((x) => x !== a);
  assert.equal(act(s, notA, { k: 'target', target: a }, rng0, 0), false);
  assert.equal(act(s, a, { k: 'target', target: a }, rng0, 0), false);
  assert.equal(act(s, a, { k: 'target', target: 'nobody' }, rng0, 0), false);
  assert.equal(act(s, a, null, rng0, 0), false);
  assert.equal(act(s, a, { k: 'hack' }, rng0, 0), false);
  assert.equal(act(s, 'stranger', { k: 'target', target: notA }, rng0, 0), false);
  assert.ok(act(s, a, { k: 'target', target: notA }, rng0, 0));
  // 戦っていない人の分け方は捨てる
  const third = pids(s).find((x) => x !== a && x !== notA);
  assert.equal(act(s, third, { k: 'alloc', alloc: { K: 900, Y: 50, S: 50 } }, rng0, 0), false);
  // 合計が合わない分け方は捨てる
  assert.equal(act(s, a, { k: 'alloc', alloc: { K: 1000, Y: 1, S: 0 } }, rng0, 0), false);
  assert.ok(act(s, a, { k: 'alloc', alloc: { K: 900, Y: 50, S: 50 } }, rng0, 0));
  // 2回目は捨てる
  assert.equal(act(s, a, { k: 'alloc', alloc: { K: 50, Y: 900, S: 50 } }, rng0, 0), false);
});

test('戦いの流れ：直し2割超は捨てる・出した隊は出せない・2勝で終了・兵の移動', () => {
  const s = mk(2);
  const { a, d } = battleWith(s, null);
  act(s, a, { k: 'alloc', alloc: { K: 600, Y: 300, S: 100 } }, rng0, 0);
  act(s, d, { k: 'alloc', alloc: { K: 100, Y: 300, S: 600 } }, rng0, 0);
  assert.equal(s.phase, 'adjust');
  assert.equal(act(s, a, { k: 'adjust', alloc: { K: 801, Y: 100, S: 99 } }, rng0, 0), false);
  assert.ok(act(s, a, { k: 'adjust', alloc: { K: 800, Y: 100, S: 100 } }, rng0, 0));
  assert.ok(act(s, d, { k: 'adjust', alloc: null }, rng0, 0));
  assert.equal(s.phase, 'round');
  // 1回戦：a 騎800 vs d 弓300 → a勝ち
  assert.ok(act(s, a, { k: 'pick', unit: 'K' }, rng0, 0));
  assert.equal(act(s, a, { k: 'pick', unit: 'Y' }, rng0, 0), false); // 2回目
  assert.ok(act(s, d, { k: 'pick', unit: 'Y' }, rng0, 0));
  assert.equal(s.phase, 'roundResult');
  assert.equal(s.battle.rounds[0].win, 'a');
  tick(s, rng0, 10000);
  assert.equal(s.phase, 'round');
  assert.equal(act(s, a, { k: 'pick', unit: 'K' }, rng0, 10000), false); // 出した隊
  // 2回戦：a 弓100 vs d 騎100 → 騎が弓に勝つ → a は50 → d勝ち
  act(s, a, { k: 'pick', unit: 'Y' }, rng0, 10000);
  act(s, d, { k: 'pick', unit: 'K' }, rng0, 10000);
  assert.equal(s.battle.rounds[1].win, 'd');
  tick(s, rng0, 20000);
  // 3回戦：a 槍100 vs d 槍600 → d勝ち → d が2勝
  act(s, a, { k: 'pick', unit: 'S' }, rng0, 20000);
  act(s, d, { k: 'pick', unit: 'S' }, rng0, 20000);
  tick(s, rng0, 30000);
  assert.equal(s.phase, 'battleEnd');
  assert.equal(s.battle.result.winner, 'd');
  const amt = s.battle.result.amount;
  // 2人なら1割：上下1割のぶれ → 90〜110
  assert.ok(amt >= 90 && amt <= 110);
  assert.equal(s.players.find((p) => p.pid === d).troops, 1000 + amt);
  assert.equal(s.players.find((p) => p.pid === a).troops, 1000 - amt);
});

test('2回戦で決まったら3回戦はしない', () => {
  const s = mk(2);
  const { a, d } = battleWith(s, null);
  act(s, a, { k: 'alloc', alloc: { K: 400, Y: 300, S: 300 } }, rng0, 0);
  act(s, d, { k: 'alloc', alloc: { K: 300, Y: 400, S: 300 } }, rng0, 0);
  act(s, a, { k: 'adjust', alloc: null }, rng0, 0);
  act(s, d, { k: 'adjust', alloc: null }, rng0, 0);
  act(s, a, { k: 'pick', unit: 'S' }, rng0, 0);
  act(s, d, { k: 'pick', unit: 'S' }, rng0, 0); // 300 vs 300 あいこ → 引き分け
  tick(s, rng0, 99999);
  act(s, a, { k: 'pick', unit: 'Y' }, rng0, 99999);
  act(s, d, { k: 'pick', unit: 'K' }, rng0, 99999); // 騎が弓に勝つ → aは150 → d勝ち
  tick(s, rng0, 199999);
  assert.equal(s.phase, 'round'); // 1敗1分 → 3回戦
  act(s, a, { k: 'pick', unit: 'K' }, rng0, 199999);
  act(s, d, { k: 'pick', unit: 'Y' }, rng0, 199999); // 騎400 vs 弓400→200 → a勝ち
  tick(s, rng0, 299999);
  assert.equal(s.phase, 'battleEnd');
  assert.equal(s.battle.rounds.length, 3);
  assert.equal(s.battle.result.winner, 'a'); // 1勝1敗1分 → 合計 850 vs 800

  const s2 = mk(2);
  const r2 = battleWith(s2, null);
  act(s2, r2.a, { k: 'alloc', alloc: { K: 400, Y: 400, S: 200 } }, rng0, 0);
  act(s2, r2.d, { k: 'alloc', alloc: { K: 100, Y: 100, S: 800 } }, rng0, 0);
  act(s2, r2.a, { k: 'adjust', alloc: null }, rng0, 0);
  act(s2, r2.d, { k: 'adjust', alloc: null }, rng0, 0);
  act(s2, r2.a, { k: 'pick', unit: 'K' }, rng0, 0);
  act(s2, r2.d, { k: 'pick', unit: 'Y' }, rng0, 0);
  tick(s2, rng0, 99999);
  act(s2, r2.a, { k: 'pick', unit: 'Y' }, rng0, 99999);
  act(s2, r2.d, { k: 'pick', unit: 'K' }, rng0, 99999); // 弓400→200 vs 騎100 → a勝ち
  tick(s2, rng0, 199999);
  assert.equal(s2.phase, 'battleEnd');
  assert.equal(s2.battle.rounds.length, 2);
});

test('本人用の情報：相手の直した後の分け方・伏兵で隠した隊・未公開の選択が入っていない', () => {
  const s = mk(3);
  const { a, d } = battleWith(s, { holder: 'a', id: 'fukuhei' });
  const spec = pids(s).find((x) => x !== a && x !== d);
  act(s, a, { k: 'alloc', alloc: { K: 700, Y: 200, S: 100 }, show: 'Y' }, rng0, 0);
  // 分け方を決める段階：相手の分け方は届かない
  let vd = viewFor(s, d);
  assert.equal(vd.battle.opp.revealed, null);
  assert.ok(!JSON.stringify(vd).includes('700'));
  act(s, d, { k: 'alloc', alloc: { K: 300, Y: 300, S: 400 } }, rng0, 0);
  // 公開：伏兵なので a は弓兵だけ
  vd = viewFor(s, d);
  assert.deepEqual(vd.battle.opp.revealed, { K: null, Y: 200, S: null });
  assert.ok(!JSON.stringify(vd).includes('700'));
  assert.equal(vd.battle.full, undefined);
  // 直し：d が直す。a には直した後が届かない
  act(s, d, { k: 'adjust', alloc: { K: 123, Y: 300, S: 577 } }, rng0, 0);
  const va = viewFor(s, a);
  assert.deepEqual(va.battle.opp.revealed, { K: 300, Y: 300, S: 400 });
  assert.equal(va.battle.opp.final, null);
  assert.ok(!JSON.stringify(va).includes('577'));
  // 観戦者には全部
  const vs = viewFor(s, spec);
  assert.deepEqual(vs.battle.full.alloc.d, { K: 123, Y: 300, S: 577 });
  assert.deepEqual(vs.battle.full.alloc.a, { K: 700, Y: 200, S: 100 });
  assert.equal(vs.battle.full.show.a, 'Y');
  act(s, a, { k: 'adjust', alloc: null }, rng0, 0);
  // 未公開の選択
  act(s, a, { k: 'pick', unit: 'S' }, rng0, 0);
  const vd2 = viewFor(s, d);
  assert.equal(vd2.battle.mine.pick, null);
  assert.ok(!JSON.stringify(vd2.battle).includes('"S"') || !JSON.stringify(vd2.battle.rounds).includes('S'));
  assert.ok(!('picks' in vd2.battle));
  assert.equal(viewFor(s, spec).battle.mine, undefined);
  assert.ok(!JSON.stringify(viewFor(s, spec)).includes('"pick":"S"'));
  assert.equal(viewFor(s, a).battle.mine.pick, 'S');
  assert.equal(vd2.battle.submitted.a, true); // 出したことだけは分かる
});

test('軍師：相手が直した後に、相手の最終的な分け方を見て直せる', () => {
  const s = mk(2);
  const { a, d } = battleWith(s, { holder: 'd', id: 'gunshi' });
  act(s, a, { k: 'alloc', alloc: { K: 400, Y: 300, S: 300 } }, rng0, 0);
  act(s, d, { k: 'alloc', alloc: { K: 300, Y: 300, S: 400 } }, rng0, 0);
  assert.equal(act(s, d, { k: 'adjust', alloc: null }, rng0, 0), false); // 同時の直しには参加しない
  assert.deepEqual(pending(s), [a]);
  act(s, a, { k: 'adjust', alloc: { K: 600, Y: 200, S: 200 } }, rng0, 0);
  assert.equal(s.phase, 'gunshi');
  const vd = viewFor(s, d);
  assert.deepEqual(vd.battle.opp.final, { K: 600, Y: 200, S: 200 });
  assert.equal(viewFor(s, a).battle.opp.final, null);
  assert.equal(act(s, d, { k: 'adjust', alloc: { K: 0, Y: 300, S: 700 } }, rng0, 0), false); // 2割超
  assert.ok(act(s, d, { k: 'adjust', alloc: { K: 100, Y: 300, S: 600 } }, rng0, 0));
  assert.equal(s.phase, 'round');
});

test('天読み：分け方と同時に選び、公開まで相手には見えない。ランダムの障害を置き換える', () => {
  const s = mk(2);
  const { a, d } = battleWith(s, { holder: 'a', id: 'tenyomi' });
  s.battle.randomHazard = 'K';
  s.battle.hazard = 'K';
  assert.equal(act(s, a, { k: 'alloc', alloc: { K: 400, Y: 300, S: 300 } }, rng0, 0), false); // 兵種の選択が必要
  assert.ok(act(s, a, { k: 'alloc', alloc: { K: 400, Y: 300, S: 300 }, hazard: 'S' }, rng0, 0));
  assert.equal(viewFor(s, d).battle.hazard, 'K');
  assert.equal(viewFor(s, a).battle.mine.tenyomi, 'S');
  act(s, d, { k: 'alloc', alloc: { K: 300, Y: 300, S: 400 } }, rng0, 0);
  assert.equal(viewFor(s, d).battle.hazard, 'S');
  assert.equal(viewFor(s, d).battle.hazardBy, 'tenyomi');
  assert.equal(s.battle.hazard, 'S');
});

test('援軍：増えた兵で分け、戦いの後の増減には入らない', () => {
  const s = mk(2);
  startGame(s, rng0, 0);
  const a = attackerOf(s);
  const d = pids(s).find((x) => x !== a);
  s.players.find((p) => p.pid === a).troops = 600;
  s.players.find((p) => p.pid === d).troops = 1400;
  act(s, a, { k: 'target', target: d }, rng0, 0);
  // 600 は最下位なので豪傑になる。援軍を試すため札を差し替えて、合計を計算し直す
  s.battle.card = { holder: 'a', id: 'engun' };
  s.battle.totals.a = 600 + 400;
  assert.equal(act(s, a, { k: 'alloc', alloc: { K: 200, Y: 200, S: 200 } }, rng0, 0), false);
  assert.ok(act(s, a, { k: 'alloc', alloc: { K: 900, Y: 50, S: 50 } }, rng0, 0));
  assert.ok(act(s, d, { k: 'alloc', alloc: { K: 70, Y: 1260, S: 70 } }, rng0, 0));
  // 直しの2割は増えた後の合計（1000）で計算 → 200まで
  assert.equal(act(s, a, { k: 'adjust', alloc: { K: 690, Y: 50, S: 260 } }, rng0, 0), false);
  assert.ok(act(s, a, { k: 'adjust', alloc: { K: 700, Y: 50, S: 250 } }, rng0, 0));
  act(s, d, { k: 'adjust', alloc: null }, rng0, 0);
  act(s, a, { k: 'pick', unit: 'K' }, rng0, 0);
  act(s, d, { k: 'pick', unit: 'Y' }, rng0, 0); // 騎700 vs 弓1260→630 → a
  tick(s, rng0, 1e6);
  act(s, a, { k: 'pick', unit: 'S' }, rng0, 1e6);
  act(s, d, { k: 'pick', unit: 'K' }, rng0, 1e6); // 槍250 vs 騎70→35 → a
  tick(s, rng0, 2e6);
  assert.equal(s.battle.result.winner, 'a');
  const amt = s.battle.result.amount;
  assert.ok(amt >= 126 && amt <= 154); // 1400 の 1割 ±1割
  assert.equal(s.players.find((p) => p.pid === a).troops, 600 + amt); // 援軍の400は残らない
});

test('戦いの中の札：豪傑の配布が実際に起きる', () => {
  const s = mk(3);
  startGame(s, rng0, 0);
  const a = attackerOf(s);
  const [d, c] = pids(s).filter((x) => x !== a);
  s.players.find((p) => p.pid === a).troops = 800;
  s.players.find((p) => p.pid === c).troops = 1200;
  act(s, a, { k: 'target', target: d }, rng0, 0);
  assert.deepEqual(s.battle.card, { holder: 'a', id: 'gouketsu' });
  assert.equal(viewFor(s, c).battle.card.id, 'gouketsu');
});

test('全員が攻め終えたら終了。もう一度で最初の人がずれる', () => {
  const s = mk(3);
  updateSettings(s, { attacks: 1, timer: 'fast' });
  startGame(s, rng0, 0);
  const first = attackerOf(s);
  let now = 0;
  let guard = 0;
  while (s.phase !== 'gameEnd' && guard++ < 1000) {
    now += 31000;
    tick(s, Math.random, now);
  }
  assert.equal(s.phase, 'gameEnd');
  assert.equal(s.game.turn, 3);
  assert.equal(s.final.players.length, 3);
  for (const p of s.players) assert.equal(s.game.done[p.pid], 1);
  assert.equal(s.players.reduce((x, p) => x + p.troops, 0), 3000);
  assert.ok(again(s, rng0, now));
  assert.notEqual(attackerOf(s), first);
});

test('切断：15秒待ってから自動。攻める相手は兵が一番多い人', () => {
  const s = mk(3);
  updateSettings(s, { timer: 'none' });
  s.startOffset = 1; // ホスト以外から始める
  startGame(s, rng0, 0);
  const a = attackerOf(s);
  assert.notEqual(a, 'host');
  const others = pids(s).filter((x) => x !== a);
  s.players.find((p) => p.pid === others[1]).troops = 1500;
  setConnected(s, a, false, 1000);
  tick(s, rng0, 15000);
  assert.equal(s.phase, 'choose');
  tick(s, rng0, 16001);
  assert.equal(s.phase, 'alloc');
  assert.equal(s.battle.d, others[1]);
});

test('途中参加は観戦者。次の試合からプレイヤー', () => {
  const s = mk(2);
  startGame(s, rng0, 0);
  assert.equal(join(s, 'late-1234', '遅刻', 0), 'watcher');
  assert.equal(viewFor(s, 'late-1234').seat, 'watcher');
  // 予想はできる
  const a = attackerOf(s);
  const d = pids(s).find((x) => x !== a);
  act(s, a, { k: 'target', target: d }, rng0, 0);
  act(s, a, { k: 'alloc', alloc: { K: 900, Y: 50, S: 50 } }, rng0, 0);
  act(s, d, { k: 'alloc', alloc: { K: 900, Y: 50, S: 50 } }, rng0, 0);
  assert.ok(act(s, 'late-1234', { k: 'predict', pick: 'a' }, rng0, 0));
  assert.equal(act(s, a, { k: 'predict', pick: 'a' }, rng0, 0), false); // 戦う人は予想できない
  s.phase = 'gameEnd';
  again(s, rng0, 0);
  assert.equal(s.players.length, 3);
  // 再接続：同じIDで元の席
  assert.equal(join(s, d, '名前変更', 0), 'player');
  assert.equal(s.players.length, 3);
});

test('ホストの開き直し：保存した状態から、その段階で続ける', () => {
  const s = mk(2);
  const { a, d } = battleWith(s, null);
  act(s, a, { k: 'alloc', alloc: { K: 900, Y: 50, S: 50 } }, rng0, 0);
  const saved = JSON.parse(JSON.stringify(s));
  resume(saved, 50000);
  assert.equal(saved.phase, 'alloc');
  assert.ok(saved.deadline > 50000);
  assert.equal(saved.players.find((p) => p.pid !== 'host').connected, false);
  assert.ok(act(saved, d, { k: 'alloc', alloc: { K: 50, Y: 50, S: 900 } }, rng0, 50000));
  assert.equal(saved.phase, 'adjust');
});

test('参加者：古い番号・形が変なデータを捨てる', () => {
  const s = mk(2);
  const v = viewFor(s, 'host');
  assert.ok(acceptView(0, { t: 'view', v }));
  assert.equal(acceptView(v.seq, { t: 'view', v }), false);
  assert.equal(acceptView(v.seq + 1, { t: 'view', v }), false);
  assert.equal(acceptView(0, { t: 'view', v: { ...v, players: 'x' } }), false);
  assert.equal(acceptView(0, { t: 'view', v: { ...v, seq: '9' } }), false);
  assert.equal(acceptView(0, null), false);
  assert.equal(acceptView(0, { t: 'other', v }), false);
  assert.equal(acceptView(0, { t: 'view', v: { ...v, players: [{ pid: 1 }] } }), false);
});

test('設定の検査', () => {
  const s = mk(2);
  assert.ok(updateSettings(s, { attacks: 9, rate: 5 }));
  assert.equal(updateSettings(s, { attacks: 10 }), false);
  assert.equal(updateSettings(s, { rate: 31 }), false);
  assert.equal(updateSettings(s, { timer: 'warp' }), false);
  assert.equal(updateSettings(s, { hazards: 'yes' }), false);
});

test('予想が当たった観戦者（プレイヤー）は兵が1%増える。途中参加の観戦者は回数だけ', () => {
  const s = mk(3);
  const { a, d } = battleWith(s, null);
  const spec = pids(s).find((x) => x !== a && x !== d);
  join(s, 'late-9999', '遅刻', 0);
  act(s, a, { k: 'alloc', alloc: { K: 800, Y: 100, S: 100 } }, rng0, 0);
  act(s, d, { k: 'alloc', alloc: { K: 100, Y: 100, S: 800 } }, rng0, 0);
  assert.ok(act(s, spec, { k: 'predict', pick: 'a' }, rng0, 0));
  assert.ok(act(s, 'late-9999', { k: 'predict', pick: 'a' }, rng0, 0));
  act(s, a, { k: 'adjust', alloc: null }, rng0, 0);
  act(s, d, { k: 'adjust', alloc: null }, rng0, 0);
  act(s, a, { k: 'pick', unit: 'K' }, rng0, 0);
  act(s, d, { k: 'pick', unit: 'Y' }, rng0, 0); // 騎800 vs 弓100 → a
  tick(s, rng0, 1e6);
  act(s, a, { k: 'pick', unit: 'Y' }, rng0, 1e6);
  act(s, d, { k: 'pick', unit: 'S' }, rng0, 1e6); // 弓100 vs 槍800→400 … 槍が負けて400、100<400 → d
  tick(s, rng0, 2e6);
  act(s, a, { k: 'pick', unit: 'S' }, rng0, 2e6);
  act(s, d, { k: 'pick', unit: 'K' }, rng0, 2e6); // 槍100 vs 騎100→50 → a
  tick(s, rng0, 3e6);
  assert.equal(s.battle.result.winner, 'a');
  assert.equal(s.players.find((p) => p.pid === spec).troops, 1010);
  assert.deepEqual(s.battle.result.bonus, { [spec]: 10 });
  assert.equal(s.hits['late-9999'], 1);
  assert.equal(s.watchers.find((p) => p.pid === 'late-9999').troops, 1000); // 兵は増えない（まだ参加していない）
  const total = s.players.reduce((x, p) => x + p.troops, 0);
  assert.equal(total, 3000 + s.game.bonusTotal);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  beats, relation, resolveRound, battleWinner, validateAlloc, validateAdjust, adjustLimit,
  stealAmount, dealCard, ranks, rollHazard, engunBonus, evenAlloc, sanitizeName, NORMAL_CARDS,
  defaultAttacks, defaultRate, minUnit, predictBonus,
} from '../src/logic.js';

const seq = (...xs) => { let i = 0; return () => xs[i++ % xs.length]; };

test('三すくみの相性', () => {
  assert.ok(beats('K', 'Y'));
  assert.ok(beats('Y', 'S'));
  assert.ok(beats('S', 'K'));
  assert.ok(!beats('Y', 'K'));
  assert.equal(relation('K', 'Y', null), 'a');
  assert.equal(relation('Y', 'K', null), 'd');
  assert.equal(relation('S', 'S', null), 'tie');
});

test('相性で負けた隊は半分（切り捨て）、その後に兵の数で勝敗', () => {
  // 騎兵301 vs 弓兵200 → 弓兵が100
  let r = resolveRound({ ua: 'K', ud: 'Y', ta: 301, td: 200 });
  assert.deepEqual([r.rel, r.aa, r.ad, r.win], ['a', 301, 100, 'a']);
  // 相性で負けても数で勝てる：弓兵 999 vs 槍兵? 槍兵は弓兵に負ける側
  r = resolveRound({ ua: 'Y', ud: 'K', ta: 501, td: 200 }); // 弓兵が騎兵に負けて250
  assert.deepEqual([r.rel, r.aa, r.ad, r.win], ['d', 250, 200, 'a']);
  r = resolveRound({ ua: 'Y', ud: 'K', ta: 401, td: 200 }); // 200 vs 200
  assert.deepEqual([r.aa, r.ad, r.win], [200, 200, null]);
});

test('あいこは減らない、同数は引き分け', () => {
  const r = resolveRound({ ua: 'K', ud: 'K', ta: 300, td: 300 });
  assert.deepEqual([r.rel, r.aa, r.ad, r.win], ['tie', 300, 300, null]);
  const r2 = resolveRound({ ua: 'S', ud: 'S', ta: 301, td: 300 });
  assert.equal(r2.win, 'a');
});

test('障害：障害の兵種はどれにも負ける。両方ならあいこ', () => {
  let r = resolveRound({ ua: 'K', ud: 'S', ta: 400, td: 300, hazard: 'S' }); // 本来は槍が騎に勝つ
  assert.equal(r.rel, 'a');
  assert.equal(r.ad, 150);
  r = resolveRound({ ua: 'K', ud: 'K', ta: 400, td: 300, hazard: 'K' });
  assert.equal(r.rel, 'tie');
  assert.equal(r.aa, 400);
  assert.equal(r.ad, 300);
  r = resolveRound({ ua: 'K', ud: 'Y', ta: 400, td: 300, hazard: 'K' }); // 本来は騎が勝つが障害
  assert.equal(r.rel, 'd');
  assert.equal(r.aa, 200);
});

test('2勝で戦いが終わる', () => {
  assert.equal(battleWinner([{ win: 'a', aa: 1, ad: 0 }]), null);
  assert.equal(battleWinner([{ win: 'a', aa: 1, ad: 0 }, { win: 'a', aa: 1, ad: 0 }]), 'a');
  assert.equal(battleWinner([{ win: 'd', aa: 0, ad: 1 }, { win: 'a', aa: 1, ad: 0 }]), null);
  assert.equal(battleWinner([{ win: 'd', aa: 0, ad: 1 }, { win: 'a', aa: 1, ad: 0 }, { win: 'd', aa: 0, ad: 1 }]), 'd');
});

test('引き分けがあるときの決め方：勝ち数→兵の合計→守る側', () => {
  // 1勝0敗2分
  assert.equal(battleWinner([{ win: null, aa: 100, ad: 100 }, { win: 'a', aa: 5, ad: 1 }, { win: null, aa: 50, ad: 50 }]), 'a');
  // 1勝1敗1分 → 合計
  assert.equal(battleWinner([{ win: null, aa: 100, ad: 100 }, { win: 'a', aa: 300, ad: 100 }, { win: 'd', aa: 100, ad: 250 }]), 'a');
  assert.equal(battleWinner([{ win: null, aa: 100, ad: 100 }, { win: 'a', aa: 300, ad: 100 }, { win: 'd', aa: 100, ad: 350 }]), 'd');
  // 全部引き分けで合計も同じ → 守る側
  assert.equal(battleWinner([{ win: null, aa: 10, ad: 10 }, { win: null, aa: 10, ad: 10 }, { win: null, aa: 10, ad: 10 }]), 'd');
});

test('分け方の検査：合計・整数・負の数・最低5%', () => {
  assert.ok(validateAlloc({ K: 500, Y: 450, S: 50 }, 1000));
  assert.ok(!validateAlloc({ K: 500, Y: 500, S: 0 }, 1000)); // 0の隊はだめ
  assert.ok(!validateAlloc({ K: 500, Y: 451, S: 49 }, 1000)); // 5%未満
  assert.equal(minUnit(1000), 50);
  assert.equal(minUnit(1234), 61);
  assert.equal(minUnit(10), 1);
  assert.ok(!validateAlloc({ K: 500, Y: 499, S: 0 }, 1000));
  assert.ok(!validateAlloc({ K: 500.5, Y: 499.5, S: 0 }, 1000));
  assert.ok(!validateAlloc({ K: 1100, Y: -100, S: 0 }, 1000));
  assert.ok(!validateAlloc({ K: 500, Y: 500 }, 1000));
  assert.ok(!validateAlloc({ K: 500, Y: 500, S: 0, X: 0 }, 1000));
  assert.ok(!validateAlloc(null, 1000));
  assert.ok(!validateAlloc([1, 2, 3], 6));
  assert.ok(!validateAlloc({ K: '500', Y: 500, S: 0 }, 1000));
});

test('直しの検査：2割まで、超えたら捨てる', () => {
  const prev = { K: 400, Y: 300, S: 300 };
  assert.equal(adjustLimit(1000), 200);
  assert.equal(adjustLimit(1234), 246);
  assert.ok(validateAdjust(prev, { K: 600, Y: 200, S: 200 }, 1000)); // +200
  assert.ok(validateAdjust(prev, { K: 500, Y: 400, S: 100 }, 1000)); // +100 +100
  // 直した後も5%以上（動かす量は2割以内でも、40の隊はだめ）
  assert.ok(validateAdjust({ K: 400, Y: 400, S: 200 }, { K: 540, Y: 410, S: 50 }, 1000));
  assert.ok(!validateAdjust({ K: 400, Y: 400, S: 200 }, { K: 550, Y: 410, S: 40 }, 1000));
  assert.ok(!validateAdjust(prev, { K: 601, Y: 200, S: 199 }, 1000)); // +201
  assert.ok(!validateAdjust(prev, { K: 500, Y: 401, S: 100 }, 1000)); // 合計が違う
  assert.ok(validateAdjust(prev, prev, 1000));
});

test('豪傑：相性勝ちで1/3、あいこで2/3、相性負けは普通に半分', () => {
  const card = { holder: 'a', id: 'gouketsu' };
  let r = resolveRound({ ua: 'K', ud: 'Y', ta: 100, td: 301, card });
  assert.equal(r.ad, 100); // 301/3=100.33→100
  r = resolveRound({ ua: 'K', ud: 'K', ta: 100, td: 301, card });
  assert.equal(r.ad, 200); // 301*2/3=200.67→200
  assert.equal(r.aa, 100);
  r = resolveRound({ ua: 'Y', ud: 'K', ta: 101, td: 10, card });
  assert.equal(r.aa, 50);
});

test('奇襲：1回戦目の相性勝ちだけ1/3', () => {
  const card = { holder: 'd', id: 'kishu' };
  let r = resolveRound({ ua: 'Y', ud: 'K', ta: 100, td: 50, card, roundIndex: 0 });
  assert.equal(r.aa, 33);
  r = resolveRound({ ua: 'Y', ud: 'K', ta: 100, td: 50, card, roundIndex: 1 });
  assert.equal(r.aa, 50);
});

test('背水：最初のあいこ1回だけ相性勝ち', () => {
  const card = { holder: 'a', id: 'haisui' };
  let r = resolveRound({ ua: 'S', ud: 'S', ta: 100, td: 151, card });
  assert.equal(r.rel, 'a');
  assert.equal(r.ad, 75);
  assert.equal(r.win, 'a');
  assert.ok(r.flags.haisui);
  r = resolveRound({ ua: 'S', ud: 'S', ta: 100, td: 151, card, flags: r.flags });
  assert.equal(r.rel, 'tie');
  assert.equal(r.ad, 151);
  // 障害どうしのあいこにも効く
  r = resolveRound({ ua: 'K', ud: 'K', ta: 10, td: 11, card, hazard: 'K' });
  assert.equal(r.rel, 'a');
  assert.equal(r.ad, 5);
});

test('鉄壁：最初に相性で負けたとき1回だけ減らない（障害の負けにも効く）', () => {
  const card = { holder: 'd', id: 'teppeki' };
  let r = resolveRound({ ua: 'K', ud: 'Y', ta: 100, td: 99, card });
  assert.equal(r.ad, 99);
  assert.ok(r.flags.teppeki);
  r = resolveRound({ ua: 'K', ud: 'Y', ta: 100, td: 99, card, flags: r.flags });
  assert.equal(r.ad, 49);
  r = resolveRound({ ua: 'K', ud: 'S', ta: 100, td: 99, card, hazard: 'S' });
  assert.equal(r.ad, 99);
});

test('援軍：差の半分（切り捨て）', () => {
  assert.equal(engunBonus(700, 1001), 150);
  assert.equal(engunBonus(1001, 700), 0);
});

test('札の配布：1割の条件、最下位なら豪傑、複数最下位、それ以外は7枚から', () => {
  // 900 は 1000*0.9 と同じ → もらえない
  assert.equal(dealCard(900, 1000, [900, 1000]), null);
  assert.equal(dealCard(1000, 1000, [1000, 1000]), null);
  // 899 < 900 → 攻める側に。最下位なので豪傑
  assert.deepEqual(dealCard(899, 1000, [899, 1000, 1200]), { holder: 'a', id: 'gouketsu' });
  // 守る側が少ない
  assert.deepEqual(dealCard(1000, 800, [800, 1000, 800]), { holder: 'd', id: 'gouketsu' }); // 最下位が複数
  // 最下位でない → 7枚から
  const c = dealCard(800, 1000, [700, 800, 1000], seq(0));
  assert.equal(c.holder, 'a');
  assert.equal(c.id, NORMAL_CARDS[0]);
  for (let i = 0; i < 7; i++) {
    const x = dealCard(800, 1000, [700, 800, 1000], seq(i / 7 + 0.001));
    assert.equal(x.id, NORMAL_CARDS[i]);
    assert.notEqual(x.id, 'gouketsu');
  }
  // 障害なしの設定では天読みは出ない
  for (let i = 0; i < 50; i++) {
    const x = dealCard(800, 1000, [700, 800, 1000], seq(i / 50), false);
    assert.notEqual(x.id, 'tenyomi');
  }
});

test('奪う量：決めた割合の上下1割に収まる', () => {
  for (const total of [1000, 1234, 5000, 333]) {
    for (const rate of [5, 10, 20, 30]) {
      for (let i = 0; i <= 20; i++) {
        const amt = stealAmount(total, rate, () => i / 20.0001);
        const lo = Math.round(total * (rate / 100) * 0.9);
        const hi = Math.round(total * (rate / 100) * 1.1);
        assert.ok(amt >= Math.max(1, lo) && amt <= hi, `${total} ${rate} ${amt}`);
      }
    }
  }
  assert.equal(stealAmount(1000, 20, () => 0), 180);
  assert.equal(stealAmount(1000, 20, () => 0.99999), 220);
  assert.equal(stealAmount(3, 5, () => 0), 1); // 最低1
  assert.equal(stealAmount(1, 30, () => 0.5), 0); // 0にはしない
});

test('障害の抽選', () => {
  assert.equal(rollHazard(false, () => 0), null);
  assert.equal(rollHazard(true, seq(0.5)), null);
  assert.equal(rollHazard(true, seq(0.1, 0.9)), 'S');
});

test('予想のご褒美：自分の兵の1%（切り捨て・最低1）', () => {
  assert.equal(predictBonus(1000), 10);
  assert.equal(predictBonus(1299), 12);
  assert.equal(predictBonus(50), 1);
});

test('順位（同率）', () => {
  assert.deepEqual(ranks([{ pid: 'x', troops: 10 }, { pid: 'y', troops: 20 }, { pid: 'z', troops: 10 }]), { x: 2, y: 1, z: 2 });
});

test('その他：均等割り、名前の切り詰め、初期値', () => {
  assert.deepEqual(evenAlloc(1000), { K: 334, Y: 333, S: 333 });
  assert.deepEqual(evenAlloc(1001), { K: 334, Y: 334, S: 333 });
  assert.equal(sanitizeName('あ'.repeat(30)).length, 20);
  assert.equal(sanitizeName('  '), '名無し');
  assert.equal(sanitizeName(5), '名無し');
  assert.deepEqual([2, 3, 4, 5, 6].map(defaultAttacks), [3, 2, 2, 1, 1]);
  assert.deepEqual([2, 3, 6].map(defaultRate), [10, 20, 20]);
});

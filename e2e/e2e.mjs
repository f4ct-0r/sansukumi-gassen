// 通しテスト：ローカル通信モード（BroadcastChannel）で、ホスト1人＋参加者を同時に動かす。
// 使い方：node build-web.js && node e2e/e2e.mjs
// Playwright が見つからない場合は PLAYWRIGHT_PATH に playwright のパッケージの場所を入れる。
import { serve } from './server.mjs';
import assert from 'node:assert/strict';

const pwPath = process.env.PLAYWRIGHT_PATH || 'playwright';
const { chromium } = await import(pwPath);

const srv = await serve(0);
const BASE = `http://127.0.0.1:${srv.address().port}/`;
const browser = await chromium.launch();
// iPhone 相当の縦画面
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const results = [];
const ok = (name) => { results.push(name); console.log('  ✓ ' + name); };
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(who, query = '', hash = '') {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${who} console: ${m.text()}`); });
  await p.goto(`${BASE}?net=local&who=${who}${query}${hash ? '#' + hash : ''}`);
  p.who = who;
  return p;
}
const getView = (p) => p.evaluate(() => window.__getView());
async function waitView(p, pred, ms = 15000, label = '') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await getView(p).catch(() => null);
    if (v && pred(v)) return v;
    await sleep(100);
  }
  throw new Error(`timeout waiting (${p.who}) ${label}`);
}
async function checkLayout(p, tag) {
  const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) throw new Error(`横にはみ出し ${over}px (${p.who} ${tag})`);
}

// ---------- 自動で遊ぶ人（画面のボタンを押す） ----------
const stats = { dragged: 0, minChecked: false, focusChecked: false, gunshiUI: false, fukuheiUI: false, fukuheiHidden: false, tenyomiUI: false, tenyomiShown: false, predicted: 0, sliders: 0, phases: new Set() };
async function playStep(p) {
  const v = await getView(p);
  if (!v) return;
  const key = `${v.seq}`;
  if (p.lastKey === key) return;
  stats.phases.add(v.phase);
  const b = v.battle;
  if (v.phase === 'choose' && v.turn.attacker === v.me) {
    const btns = p.locator('[data-test=target]');
    const n = await btns.count();
    if (n) {
      await btns.nth(Math.floor(Math.random() * n)).click();
      p.lastKey = key;
    }
    return;
  }
  if (!b) return;
  if (b.role === 'spec') {
    if ((v.phase === 'adjust' || v.phase === 'gunshi') && !b.myPred) {
      await p.click('[data-test=predict-a]');
      stats.predicted++;
      p.lastKey = key;
    }
    return;
  }
  if (v.phase === 'alloc' && !b.mine.alloc) {
    await p.waitForSelector('[data-test=editor]');
    const total = b.totals[b.role];
    if (!stats.minChecked) {
      // 仕切りを左端まで引っぱっても、1隊は最低5%
      const m = await p.locator('[data-test=meter]').boundingBox();
      const hb = await p.locator('[data-test=h1]').boundingBox();
      await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await p.mouse.down();
      await p.mouse.move(m.x - 30, hb.y + hb.height / 2, { steps: 6 });
      await p.mouse.up();
      assert.equal(Number(await p.textContent('[data-test=num-K]')), Math.floor(total * 0.05));
      stats.minChecked = true;
      stats.dragged++;
      await p.click('[data-test=even]');
    }
    const times = Math.floor(Math.random() * 6);
    for (let i = 0; i < times; i++) await p.click('[data-test=h1-r]');
    if (Math.random() < 0.5) {
      // 仕切り（弓｜槍）を指でドラッグ
      const hb = await p.locator('[data-test=h2]').boundingBox();
      await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await p.mouse.down();
      await p.mouse.move(hb.x + hb.width / 2 + (Math.random() < 0.5 ? -50 : 40), hb.y + hb.height / 2, { steps: 5 });
      await p.mouse.up();
      stats.dragged++;
    }
    const mine = b.card && b.card.holder === b.role ? b.card.id : null;
    if (mine === 'fukuhei') { await p.click('[data-test=show-Y]'); stats.fukuheiUI = true; }
    if (mine === 'tenyomi') { await p.click('[data-test=hazard-S]'); stats.tenyomiUI = true; }
    // 合計が保たれ、どの隊も5%以上であること（画面の数字）
    const nums = (await Promise.all(['K', 'Y', 'S'].map((u) => p.textContent(`[data-test=num-${u}]`)))).map(Number);
    assert.equal(nums.reduce((s, x) => s + x, 0), total);
    assert.ok(nums.every((x) => x >= Math.floor(total * 0.05)));
    await p.click('[data-test=submit]');
    p.lastKey = key;
    return;
  }
  if (v.phase === 'adjust') {
    const oppCard = b.card && b.card.holder !== b.role ? b.card.id : null;
    if (oppCard === 'fukuhei' && b.opp.revealed) {
      const t = await p.textContent('[data-test=opp-meter]');
      if (t.includes('？（2隊）')) stats.fukuheiHidden = true;
    }
    if (b.card && b.card.id === 'tenyomi' && b.hazard === 'S' && b.hazardBy === 'tenyomi') {
      const t = await p.textContent('[data-test=hazard]');
      if (t.includes('槍兵')) stats.tenyomiShown = true;
    }
    const isG = b.card && b.card.id === 'gunshi' && b.card.holder === b.role;
    if (!isG && !b.mine.adjusted) {
      await p.waitForSelector('[data-test=editor]');
      if (Math.random() < 0.5) {
        for (let i = 0; i < 30; i++) await p.click('[data-test=h1-r]'); // 2割を超えようとしても止まる
        const left = Number(await p.textContent('.budget'));
        assert.ok(left >= 0);
        await p.click('[data-test=submit]');
      } else {
        await p.click('[data-test=skip]');
      }
      p.lastKey = key;
    }
    return;
  }
  if (v.phase === 'gunshi' && b.card.holder === b.role) {
    await p.waitForSelector('[data-test=editor]');
    const t = await p.textContent('[data-test=editor]');
    assert.ok(t.includes('軍師で見えています'));
    stats.gunshiUI = true;
    await p.click('[data-test=h2-l]');
    await p.click('[data-test=submit]');
    p.lastKey = key;
    return;
  }
  if (v.phase === 'round' && !b.mine.pick) {
    const free = ['K', 'Y', 'S'].filter((u) => !b.used[b.role].includes(u));
    const u = free[Math.floor(Math.random() * free.length)];
    await p.click(`[data-test=pick-${u}]`);
    p.lastKey = key;
    if (!stats.focusChecked) {
      // 隊を出したら、比べ合いの画面だけになる
      await p.waitForSelector('[data-test=stage]');
      const sc = await p.locator('[data-test=score]').count();
      if (sc === 0) stats.focusChecked = true;
    }
  }
}
async function playUntil(pages, cond, ms = 240000, hooks = null) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (const p of pages) {
      try {
        await playStep(p);
        if (Math.random() < 0.05) await checkLayout(p, 'play');
      } catch (e) {
        if (String(e).includes('はみ出し')) throw e;
        if (String(e).includes('AssertionError') || e.code === 'ERR_ASSERTION') throw e;
        // 画面が切り替わった直後などはやり直す
      }
    }
    if (hooks) await hooks();
    if (await cond()) return;
    await sleep(80);
  }
  throw new Error('playUntil timeout');
}

// ---------- 見てはいけない情報の検査 ----------
function mask(alloc, show) {
  if (!show) return alloc;
  const m = { K: null, Y: null, S: null };
  m[show] = alloc[show];
  return m;
}
async function checkLeaks(pages) {
  const all = {};
  for (const p of pages) all[p.who] = await p.evaluate(() => window.__views);
  // 観戦者が見た「直す前」「直した後」を戦いごとに集める
  const truth = {};
  for (const views of Object.values(all)) {
    for (const v of views) {
      const b = v.battle;
      if (!b || b.role !== 'spec' || !b.full) continue;
      const k = `${v.code}:${v.final ? 'end' : ''}:${b.a}:${b.d}:${v.turn && v.turn.no}`;
      truth[k] = truth[k] || {};
      if (b.full.orig.a) truth[k].orig = b.full.orig;
      if (b.full.alloc.a && b.full.alloc.d && v.phase === 'round') truth[k].fin = b.full.alloc;
      truth[k].show = b.full.show;
    }
  }
  let checked = 0;
  let hiddenAdjust = 0;
  for (const [who, views] of Object.entries(all)) {
    for (const v of views) {
      const s = JSON.stringify(v);
      assert.ok(!s.includes('"picks"'), `${who}: 未公開の選択が含まれている`);
      assert.ok(!s.includes('"preds"'), `${who}: 他人の予想が含まれている`);
      const b = v.battle;
      if (!b) continue;
      if (b.role === 'spec') {
        assert.equal(b.mine, undefined);
        assert.equal(b.opp, undefined);
        continue;
      }
      assert.equal(b.full, undefined, `${who}: 戦う人に観戦者用の情報`);
      assert.deepEqual(Object.keys(b.opp).sort(), ['final', 'revealed']);
      const o = b.role === 'a' ? 'd' : 'a';
      if (v.phase === 'alloc') assert.equal(b.opp.revealed, null, `${who}: 公開前に相手の分け方`);
      const isG = b.card && b.card.id === 'gunshi' && b.card.holder === b.role;
      if (!isG) assert.equal(b.opp.final, null, `${who}: 軍師でないのに相手の最終的な分け方`);
      const k = `${v.code}::${b.a}:${b.d}:${v.turn && v.turn.no}`;
      const t = truth[k];
      if (t && t.orig && b.opp.revealed) {
        assert.deepEqual(b.opp.revealed, mask(t.orig[o], t.show[o]), `${who}: 公開された分け方が「直す前（伏兵は1隊）」と違う`);
        checked++;
        if (t.fin && JSON.stringify(t.fin[o]) !== JSON.stringify(t.orig[o]) && !isG) {
          // 相手が直した後の数字の組み合わせが届いていない
          assert.ok(!s.includes(JSON.stringify(t.fin[o])), `${who}: 相手の直した後の分け方が届いている`);
          hiddenAdjust++;
        }
      }
    }
  }
  return { checked, hiddenAdjust };
}

try {
  console.log('三す組合戦 通しテスト');
  // ---------- 部屋を作る → 参加 ----------
  const host = await openPage('a', '&tscale=0.05&dscale=0.15&testcards=gunshi,fukuhei,tenyomi');
  await host.fill('[data-test=name]', 'ホスト<b>太郎</b>');
  await host.click('[data-test=create]');
  await host.waitForSelector('[data-test=roomcode]');
  const code = (await host.textContent('[data-test=roomcode]')).trim();
  const invite = await host.inputValue('[data-test=invite]');
  assert.ok(invite.endsWith('#' + code) && !invite.includes('who='));
  ok('部屋を作る（コード ' + code + '・招待リンク）');
  await host.click('[data-test=sound]');
  assert.equal((await host.textContent('[data-test=sound]')).trim(), '音：オン');
  await host.click('[data-test=sound]');
  assert.equal((await host.textContent('[data-test=sound]')).trim(), '音：オフ');
  ok('部屋の画面で、音のボタンの表示がオン／オフで切り替わる');

  const pb = await openPage('b', '', code);
  await pb.fill('[data-test=name]', 'ビーさん名前がとても長い人の名前ですよ二十文字以上');
  await pb.click('[data-test=join]');
  const pc = await openPage('c', '', code);
  await pc.fill('[data-test=name]', 'シー');
  await pc.click('[data-test=join]');
  await waitView(host, (v) => v.players.length === 3, 10000, '3人');
  const hv = await getView(host);
  assert.ok(hv.players.every((p) => p.name.length <= 20));
  // 名前は文字として表示される（タグにならない）
  assert.equal(await host.locator('#app b:text("太郎")').count(), 0);
  assert.ok((await host.textContent('[data-test=lobby-players]')).includes('ホスト<b>太郎</b>'));
  ok('参加（3人）・名前は20文字まで・名前は文字として表示');
  await checkLayout(host, 'lobby');
  await host.screenshot({ path: 'e2e/shots/lobby.png', fullPage: true });

  // ---------- 設定 ----------
  assert.ok((await host.textContent('[data-test=set-attacks]')).includes('自動（2回）')); // 3人なら2回
  await host.selectOption('[data-test=set-attacks]', '2');
  await host.selectOption('[data-test=set-timer]', 'none');
  await host.selectOption('[data-test=set-rate]', '25');
  await waitView(pb, (v) => v.settings.attacks === 2 && v.settings.timer === 'none' && v.settings.rate === 25, 5000, '設定');
  assert.equal(await pb.locator('[data-test=set-attacks]').isDisabled(), true);
  ok('設定（ホストだけ変更できる・参加者に反映）');

  // ---------- 開始 → 全員が攻め終える ----------
  await host.click('[data-test=start]');
  await waitView(pc, (v) => v.phase === 'choose', 5000, '開始');
  const firstAttacker1 = (await getView(host)).turn.attacker;
  ok('開始');

  let joinedLate = false;
  let reconnected = false;
  let hostReloaded = false;
  let shots = 0;
  let pd = null;
  let pages = [host, pb, pc];
  const hooks = async () => {
    const v = await getView(pages[0]).catch(() => null);
    if (!v || !v.turn) return;
    if (shots < 6 && v.battle && ['alloc', 'adjust', 'round', 'roundResult', 'battleEnd'].includes(v.phase)) {
      const tag = `${v.phase}-${shots}`;
      if (!stats['shot-' + v.phase]) {
        stats['shot-' + v.phase] = true;
        const target = v.battle.role === 'spec' ? pages[0] : pages.find((p) => p !== pages[0]) || pages[0];
        await target.screenshot({ path: `e2e/shots/${tag}.png`, fullPage: true }).catch(() => {});
        await checkLayout(target, tag);
        shots++;
      }
    }
    // 途中参加：2戦目に入ったら
    if (!joinedLate && v.turn.no >= 2) {
      joinedLate = true;
      pd = await openPage('d', '', code);
      await pd.fill('[data-test=name]', 'ディー（途中）');
      await pd.click('[data-test=join]');
      const dv = await waitView(pd, (x) => x.seat === 'watcher', 8000, '途中参加');
      assert.equal(dv.seat, 'watcher');
      pages.push(pd);
      ok('途中参加は観戦者になる');
    }
    // 参加者の開き直し：3戦目の分け方の段階で
    if (!reconnected && v.turn.no >= 3 && v.phase === 'alloc') {
      reconnected = true;
      await pb.reload();
      const bv = await waitView(pb, (x) => x.seat === 'player', 10000, '再接続');
      assert.equal(bv.me, (await pb.evaluate(() => window.__pid)));
      ok('参加者のページを開き直して、元の席に戻れる');
    }
    // ホストの開き直し：4戦目の直しの段階で
    if (!hostReloaded && v.turn.no >= 4 && v.phase === 'adjust') {
      hostReloaded = true;
      const before = await getView(host);
      await host.reload();
      await host.waitForSelector('[data-test=resume]');
      await host.click('[data-test=resume]');
      const after = await waitView(host, (x) => x.phase !== 'lobby', 8000, 'ホスト再開');
      assert.equal(after.turn.no, before.turn.no);
      assert.equal(after.phase, before.phase);
      await waitView(pc, (x) => x.seq >= after.seq, 15000, 'ホスト再開後に参加者へ届く');
      ok('ホストを開き直して「部屋を再開」、その段階から続く');
    }
  };
  await playUntil(pages, async () => (await getView(host)).phase === 'gameEnd', 300000, hooks);
  await waitView(pb, (v) => v.phase === 'gameEnd', 8000, '結果');
  const fin = (await getView(host)).final;
  assert.equal(fin.players.length, 3);
  const total = fin.players.reduce((s, p) => s + p.troops, 0);
  const bonusTotal = await host.evaluate(() => JSON.parse(localStorage.getItem('sante:a:host:' + location.hash.slice(1))).game.bonusTotal || 0);
  assert.equal(total, 3000 + bonusTotal);
  assert.ok(bonusTotal > 0, '予想が1回も当たらなかった');
  ok(`予想が当たった観戦者の兵が増える（合計 +${bonusTotal}）`);
  const g1 = await getView(host);
  for (const p of g1.players) assert.equal(p.left, 0);
  ok(`全員が2回ずつ攻め終えて結果（兵の合計 ${total}）`);
  await host.screenshot({ path: 'e2e/shots/result.png', fullPage: true });
  await checkLayout(host, 'result');

  assert.ok(stats.minChecked && stats.dragged > 1);
  ok(`陣形の入力：1本のメーターの仕切りをドラッグ（${stats.dragged}回）・1隊は最低5%・合計は保たれる`);
  assert.ok(stats.focusChecked);
  ok('隊を出したら、比べ合いの画面だけになる');
  const rpsText = await pb.textContent('body');
  assert.ok(rpsText.includes('✊'));
  assert.ok(stats.gunshiUI, '軍師の後出しが画面に出た');
  ok('札：軍師（相手の最終的な分け方を見て直す）');
  assert.ok(stats.fukuheiUI && stats.fukuheiHidden, '伏兵');
  ok('札：伏兵（選んだ1隊だけ公開、相手の画面では2隊が「？」）');
  assert.ok(stats.tenyomiUI && stats.tenyomiShown, '天読み');
  ok('札：天読み（選んだ兵種が障害として公開）');
  assert.ok(stats.predicted > 0);
  ok(`観戦者の予想（${stats.predicted}回）と表彰の表示`);

  // 記録
  const rec = await pb.evaluate(() => JSON.parse(localStorage.getItem('sante:b:records') || '[]'));
  assert.equal(rec.length, 1);
  assert.ok(Number.isInteger(rec[0].hits) && Number.isInteger(rec[0].wins));
  ok('試合の記録を保存');

  // 見てはいけない情報
  const leak = await checkLeaks(pages);
  assert.ok(leak.checked > 10);
  ok(`受け取ったデータの検査（公開された分け方 ${leak.checked}件・直した後が届かない ${leak.hiddenAdjust}件・未公開の選択なし）`);

  // ---------- ロビーへ → 制限時間切れで自動 ----------
  await host.click('[data-test=tolobby]');
  await waitView(pd, (v) => v.phase === 'lobby' && v.seat === 'player', 5000, '途中参加者がプレイヤーに');
  ok('ロビーに戻ると、途中参加の人もプレイヤーになる（4人）');
  await host.selectOption('[data-test=set-attacks]', '1');
  await host.selectOption('[data-test=set-timer]', 'fast');
  await waitView(pb, (v) => v.settings.timer === 'fast' && v.settings.attacks === 1, 5000);
  await host.click('[data-test=start]');
  const v2 = await waitView(host, (v) => v.phase === 'choose', 5000);
  const firstAttacker2 = v2.turn.attacker;
  assert.notEqual(firstAttacker2, firstAttacker1);
  const tText = await host.textContent('[data-test=timer]');
  assert.ok(/残り\d+秒/.test(tText));
  // だれも操作しない
  const t0 = Date.now();
  await waitView(host, (v) => v.phase === 'gameEnd', 120000, '自動で最後まで');
  const autoFin = (await getView(host)).final;
  assert.equal(autoFin.players.length, 4);
  ok(`制限時間切れで自動で動く（4戦を ${Math.round((Date.now() - t0) / 1000)}秒で自動進行・最初の人がずれた）`);

  // ---------- もう一度 ----------
  await host.click('[data-test=again]');
  const v3 = await waitView(pb, (v) => v.phase === 'choose', 5000, 'もう一度');
  assert.notEqual(v3.turn.attacker, firstAttacker2);
  ok('もう一度（最初に攻める人が1人ずれる）');

  // 画面の大きさ
  for (const p of pages) await checkLayout(p, 'final');
  await pb.screenshot({ path: 'e2e/shots/choose-player.png', fullPage: true });
  ok('iPhone相当（390×844）で横にはみ出さない');

  assert.deepEqual(errors, []);
  ok('ページのエラーなし');
  console.log(`\n${results.length}項目すべて成功`);
} catch (e) {
  console.error('\n失敗:', e);
  console.error('ページのエラー:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  srv.close();
}

// 三す組合戦：画面と通信のつなぎ込み
// 表示はすべて textContent / createTextNode で行い、innerHTML は使わない。
import './polyfill.js';
import * as L from './logic.js';
import * as E from './engine.js';
import { createNet } from './net.js';

const { UNITS, UNIT_NAME, UNIT_CHAR, CARDS } = L;

// ---------------- 設定・保存 ----------------
const params = new URLSearchParams(location.search);
const NET = params.get('net') === 'local' ? 'local' : 'p2p';
const WHO = (params.get('who') || '').replace(/[^a-z0-9]/gi, '').slice(0, 12);
const PFX = 'sante:' + (WHO ? WHO + ':' : '');

const store = {
  get(k, d = null) {
    try {
      const raw = localStorage.getItem(PFX + k);
      return raw == null ? d : JSON.parse(raw);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(PFX + k, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  },
  del(k) {
    try {
      localStorage.removeItem(PFX + k);
    } catch { /* 保存できない環境 */ }
  },
};

function randId(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
}
let PID = store.get('pid');
if (typeof PID !== 'string' || PID.length < 8) {
  PID = 'p' + randId(8);
  store.set('pid', PID);
}
const myName = () => L.sanitizeName(store.get('name', '') || '');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}
const cleanCode = (s) => (typeof s === 'string' ? s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) : '');
const hashCode = () => cleanCode(decodeURIComponent(location.hash.replace(/^#/, '')));

// ---------------- DOM 補助 ----------------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else if (k === 'disabled' || k === 'checked' || k === 'selected') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  if (!Array.isArray(kids)) kids = [kids];
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
  }
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function sv(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
  for (const k of kids.flat()) {
    if (k == null) continue;
    el.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
  }
  return el;
}
const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

// ---------------- 効果音（Web Audio で作る。音のファイルは使わない） ----------------
let soundOn = !!store.get('sound', false);
let actx = null;
let noiseBuf = null;
function tone(freq, start, dur, type = 'sine', vol = 0.12, endFreq = null, filter = null) {
  const t0 = actx.currentTime + start;
  const o = actx.createOscillator();
  const g = actx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + Math.min(0.03, dur / 3));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node = o;
  if (filter) {
    const f = actx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = filter;
    o.connect(f);
    node = f;
  }
  node.connect(g).connect(actx.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}
function noise(start, dur, vol, type, freq) {
  if (!noiseBuf) {
    noiseBuf = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t0 = actx.currentTime + start;
  const src = actx.createBufferSource();
  src.buffer = noiseBuf;
  const f = actx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  const g = actx.createGain();
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f).connect(g).connect(actx.destination);
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}
// 太鼓
function drum(start, vol = 0.5) {
  tone(110, start, 0.45, 'sine', vol, 45);
  noise(start, 0.12, vol * 0.5, 'lowpass', 400);
}
function sfx(kind) {
  if (!soundOn) return;
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    switch (kind) {
      case 'click': tone(660, 0, 0.05, 'triangle', 0.06); break;
      case 'submit': drum(0, 0.3); tone(780, 0.02, 0.08, 'triangle', 0.05); break;
      case 'turn': drum(0, 0.35); drum(0.22, 0.35); break;
      case 'horn': // 法螺貝ふうの合図
        tone(196, 0, 1.1, 'sawtooth', 0.09, 186, 900);
        tone(294, 0.05, 1.0, 'sawtooth', 0.04, 280, 900);
        drum(0, 0.4); drum(0.5, 0.4); break;
      case 'drum': drum(0, 0.45); break;
      case 'clash': noise(0, 0.18, 0.35, 'highpass', 2200); tone(1400, 0, 0.12, 'square', 0.05, 700); drum(0, 0.4); break;
      case 'shrink': tone(520, 0, 1.4, 'triangle', 0.06, 130); break;
      case 'win': drum(0, 0.45); tone(523, 0.05, 0.16, 'triangle', 0.1); tone(659, 0.18, 0.16, 'triangle', 0.1); tone(784, 0.31, 0.4, 'triangle', 0.12); break;
      case 'lose': drum(0, 0.3); tone(330, 0.05, 0.25, 'triangle', 0.08); tone(247, 0.3, 0.45, 'triangle', 0.08); break;
      case 'kachidoki': // 勝鬨（太鼓3つ＋和音）
        drum(0); drum(0.25); drum(0.5);
        tone(392, 0.55, 0.7, 'sawtooth', 0.05, null, 1200); tone(523, 0.55, 0.7, 'sawtooth', 0.05, null, 1200); tone(659, 0.55, 0.7, 'sawtooth', 0.04, null, 1200);
        break;
    }
  } catch { /* 音が出せない環境 */ }
}

// ---------------- 状態 ----------------
let session = null; // {kind, act(a), ...}
let view = null;
let viewAt = 0;
let banner = '';
let prevPhaseKey = '';
const animDone = new Set();
const app = document.getElementById('app');

function setView(v) {
  if (window.__recordView) window.__recordView(v);
  view = v;
  viewAt = Date.now();
  saveRecordIfEnded(v);
  render();
}

// ---------------- 記録 ----------------
function records() {
  const r = store.get('records', []);
  return Array.isArray(r) ? r : [];
}
function saveRecordIfEnded(v) {
  if (!v || v.phase !== 'gameEnd' || !v.final) return;
  const me = v.final.players.find((p) => p.pid === PID);
  if (!me) return;
  const id = `${v.code}-${v.final.gameNo}-${v.final.at}`;
  const list = records();
  if (list.some((r) => r.id === id)) return;
  list.unshift({
    id,
    at: new Date().toISOString(),
    players: v.final.players.length,
    rank: me.rank,
    troops: me.troops,
    wins: me.w,
    losses: me.l,
    hits: me.hits,
  });
  store.set('records', list.slice(0, 200));
}
function exportRecords() {
  const data = JSON.stringify({ app: 'sansukumi-gassen', records: records() }, null, 2);
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const a = h('a', { href: url, download: 'sansukumi-gassen-records.json' });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function importRecords(file) {
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const obj = JSON.parse(String(fr.result));
      const incoming = Array.isArray(obj) ? obj : obj && Array.isArray(obj.records) ? obj.records : null;
      if (!incoming) throw new Error('bad');
      const ok = incoming.filter((r) => r && typeof r.id === 'string' && Number.isInteger(r.rank) && Number.isInteger(r.troops));
      const list = records();
      const ids = new Set(list.map((r) => r.id));
      for (const r of ok) {
        if (ids.has(r.id)) continue;
        list.push({
          id: r.id.slice(0, 80), at: String(r.at || '').slice(0, 40), players: r.players | 0, rank: r.rank, troops: r.troops,
          wins: r.wins | 0, losses: r.losses | 0, hits: r.hits | 0,
        });
      }
      list.sort((x, y) => String(y.at).localeCompare(String(x.at)));
      store.set('records', list.slice(0, 200));
      banner = `${ok.length}件の記録を読み込みました`;
    } catch {
      banner = '読み込めませんでした（JSONの形が違います）';
    }
    render();
  };
  fr.readAsText(file);
}

// ---------------- 通信：ホスト ----------------
function numParam(k) {
  const x = parseFloat(params.get(k));
  return Number.isFinite(x) && x > 0 && x <= 1 ? x : 1;
}
function startHost(state, resumed) {
  const s = state;
  const keep = s.debug && Array.isArray(s.debug.forceCards) ? s.debug.forceCards : null;
  s.debug = { tscale: numParam('tscale'), dscale: numParam('dscale') };
  if (NET === 'local') {
    const fc = (params.get('testcards') || '').split(',').filter((c) => c in CARDS);
    s.debug.forceCards = resumed && keep ? keep : fc;
  }
  const peers = new Map(); // peerId → pid
  let lastBroadcast = -1;
  const now = () => Date.now();
  if (resumed) E.resume(s, now());

  const net = createNet(NET, {
    code: s.code,
    onJoin() { /* hello を待つ */ },
    onLeave(peer) {
      const pid = peers.get(peer);
      peers.delete(peer);
      if (pid && ![...peers.values()].includes(pid) && E.setConnected(s, pid, false, now())) changed();
    },
    onMsg(peer, m) {
      if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
      const t = now();
      if (m.t === 'hello') {
        if (typeof m.pid !== 'string' || m.pid === s.hostPid) return;
        for (const [p, q] of peers) if (q === m.pid && p !== peer) peers.delete(p);
        peers.set(peer, m.pid);
        if (E.join(s, m.pid, m.name, t)) changed(true);
        return;
      }
      const pid = peers.get(peer);
      if (!pid) {
        net.send({ t: 'who' }, peer);
        return;
      }
      if (E.setConnected(s, pid, true, t)) changed();
      if (m.t === 'ping') {
        if (!Number.isInteger(m.seq) || m.seq < s.seq) sendTo(peer, pid);
      } else if (m.t === 'act') {
        if (E.act(s, pid, m.a, Math.random, t)) changed();
      }
    },
    onError() { banner = '通信でエラーが起きました。つながらない場合は回線を変えてください'; render(); },
  });

  function sendTo(peer, pid) {
    net.send({ t: 'view', v: E.viewFor(s, pid, now()) }, peer);
  }
  function save() {
    store.set('host:' + s.code, s);
    store.set('hostLast', s.code);
  }
  function changed(force = false) {
    save();
    if (force || s.seq !== lastBroadcast) {
      lastBroadcast = s.seq;
      for (const [peer, pid] of peers) sendTo(peer, pid);
    }
    setView(E.viewFor(s, s.hostPid, now()));
  }
  const timer = setInterval(() => {
    const t = now();
    for (const p of s.players.concat(s.watchers)) {
      if (p.pid !== s.hostPid && p.connected && t - p.lastSeen > 9000) E.setConnected(s, p.pid, false, t);
    }
    E.tick(s, Math.random, t);
    if (s.seq !== lastBroadcast) changed();
  }, 400);

  session = {
    kind: 'host',
    code: s.code,
    act(a) {
      if (E.act(s, s.hostPid, a, Math.random, now())) changed();
    },
    settings(patch) {
      if (E.updateSettings(s, patch)) {
        store.set('hostSettings', s.settings);
        changed();
      }
    },
    start() { if (E.startGame(s, Math.random, now())) changed(); },
    again() { if (E.again(s, Math.random, now())) changed(); },
    lobby() { if (E.backToLobby(s, now())) changed(); },
    close() { clearInterval(timer); net.close(); },
  };
  changed(true);
}

function createRoom() {
  const code = newCode();
  const s = E.createState(code, PID, myName(), Date.now());
  const saved = store.get('hostSettings');
  if (saved && typeof saved === 'object') E.updateSettings(s, saved);
  location.hash = code;
  store.set('lastJoin', null);
  startHost(s, false);
}
function resumeRoom(code) {
  const s = store.get('host:' + code);
  if (!s || s.code !== code) return;
  location.hash = code;
  startHost(s, true);
}

// ---------------- 通信：参加者 ----------------
function startClient(code) {
  let hostPeer = null;
  let lastSeq = 0;
  let lastHeard = Date.now();
  const hello = (to = null) => net.send({ t: 'hello', pid: PID, name: myName() }, to);
  const net = createNet(NET, {
    code,
    onJoin(peer) { hello(peer); },
    onLeave(peer) {
      if (peer === hostPeer) {
        hostPeer = null;
        banner = 'ホストとの接続が切れました。再接続を待っています…';
        render();
      }
    },
    onMsg(peer, m) {
      if (m && m.t === 'who') { hello(peer); return; }
      if (!E.acceptView(lastSeq, m) || m.v.me !== PID || m.v.code !== code) return;
      hostPeer = peer;
      lastSeq = m.v.seq;
      lastHeard = Date.now();
      if (banner.startsWith('ホスト')) banner = '';
      setView(m.v);
    },
    onError() { banner = '通信でエラーが起きました。つながらない場合は回線を変えてください'; render(); },
  });
  store.set('lastJoin', code);
  hello();
  const timer = setInterval(() => {
    if (hostPeer) net.send({ t: 'ping', seq: lastSeq }, hostPeer);
    if (Date.now() - lastHeard > 9000) {
      hostPeer = null;
      banner = view ? 'ホストとの接続を待っています…' : '部屋を探しています…（ホストがページを開いているか確認してください）';
      render();
      hello();
      lastHeard = Date.now() - 6000;
    }
  }, 3000);
  session = {
    kind: 'client',
    code,
    act(a) {
      if (!hostPeer) {
        banner = 'ホストとつながっていません。少し待ってからもう一度押してください';
        render();
        return;
      }
      net.send({ t: 'act', a }, hostPeer);
    },
    close() { clearInterval(timer); net.close(); },
  };
  render();
}

// ---------------- 共通の部品 ----------------
// 三すくみは、じゃんけんと同じ：騎兵＝グー、弓兵＝チョキ、槍兵＝パー
const HAND = { K: '✊', Y: '✌️', S: '✋' };
const HAND_NAME = { K: 'グー', Y: 'チョキ', S: 'パー' };
const KANSUJI = ['一', '二', '三'];

function unitBadge(u, opts = {}) {
  const size = opts.xl ? ' xl' : opts.lg ? ' lg' : '';
  return h('span', { class: `u ${u}${size}${opts.haz ? ' haz' : ''}`, title: `${UNIT_NAME[u]}（${HAND_NAME[u]}）` },
    UNIT_CHAR[u], h('span', { class: 'hd' }, HAND[u]));
}
const nameOf = (v, pid) => {
  const p = v.players.find((x) => x.pid === pid) || v.watchers.find((x) => x.pid === pid);
  return p ? p.name : '？';
};

// 相性の小さな図：騎✊ → 弓✌ → 槍✋ → 騎✊（矢印の先に強い）
function rpsLine(hazard) {
  const it = (u) => h('span', { class: 'it' + (hazard === u ? ' haz' : '') }, unitBadge(u, { haz: hazard === u }), h('span', null, UNIT_NAME[u]));
  const ar = () => h('span', { class: 'ar' }, '→');
  return h('div', null,
    h('div', { class: 'rps', 'data-test': 'rps' }, it('K'), ar(), it('Y'), ar(), it('S'), ar(), it('K')),
    h('div', { class: 'small muted center' }, '騎✊グー・弓✌️チョキ・槍✋パー（じゃんけんと同じ。矢印の先に強い）'));
}

function cardPill(card, v) {
  if (!card) return null;
  return h('span', { class: 'pill card', title: CARDS[card.id].short }, `札「${CARDS[card.id].name}」${nameOf(v, v.battle[card.holder])}`);
}
function cardView(card, v) {
  if (!card) return null;
  const c = CARDS[card.id];
  return h('div', { class: 'card' },
    h('div', { class: 'cn' }, c.name),
    h('div', { class: 'grow' },
      h('div', { class: 'small muted' }, `${nameOf(v, v.battle[card.holder])}の札（この戦いだけ）`),
      h('div', { class: 'ce' }, c.short)));
}

// 1本のメーター（読むだけ）。alloc の値が null の隊は伏兵で隠れている。
function meterView({ alloc, total, used = [], ghost = null, hazard = null, onPick = null, testId = null }) {
  const max = Math.max(1, total);
  const known = UNITS.filter((u) => alloc && alloc[u] != null);
  const unknown = alloc ? total - known.reduce((s, u) => s + alloc[u], 0) : total;
  const m = h('div', { class: 'meter' + (onPick ? ' pick' : ''), 'data-test': testId });
  for (const u of known) {
    const w = (100 * alloc[u]) / max;
    const isUsed = used.includes(u);
    const kids = [h('span', { class: 'ch' }, UNIT_CHAR[u]), h('span', { class: 'ic' }, HAND[u]), h('span', { class: 'nm', 'data-test': testId ? `${testId}-${u}` : null }, String(alloc[u]))];
    const cls = `seg ${u}${isUsed ? ' used' : ''}${w < 17 ? ' narrow' : ''}`;
    const seg = onPick
      ? h('button', { class: cls, style: `width:${w}%`, disabled: isUsed, 'data-test': 'pick-' + u, 'aria-label': `${UNIT_NAME[u]}を出す`, on: { click: () => onPick(u) } }, kids)
      : h('div', { class: cls, style: `width:${w}%`, title: `${UNIT_NAME[u]}${hazard === u ? '（障害）' : ''}` }, kids);
    m.appendChild(seg);
  }
  if (unknown > 0 && known.length < 3) {
    m.appendChild(h('div', { class: 'seg unk', style: `width:${(100 * unknown) / max}%` }, alloc ? `？（${3 - known.length}隊）` : '？'));
  }
  if (ghost) addGhosts(m, ghost, max);
  return m;
}
function addGhosts(m, ghost, max) {
  for (const x of [ghost.K, ghost.K + ghost.Y]) m.appendChild(h('i', { class: 'ghost', style: `left:${(100 * x) / max}%`, title: '直す前の仕切り' }));
}

// ---------------- 分け方の入力：1本のメーターと仕切り2個 ----------------
function makeEditor(o) {
  // o: {title, total, start, orig, limit, submitLabel, onSubmit(alloc|null, extra), skip, extras:[{key,label}], before:[nodes]}
  let cur = { ...o.start };
  let step = 10;
  const extra = {};
  const min = L.minUnit(o.total);
  const moved = (a) => (o.orig ? L.movedAmount(o.orig, a) : 0);
  const valid = (a) => UNITS.every((u) => a[u] >= min) && (o.limit == null || moved(a) <= o.limit);
  // 仕切りの位置 b1 = 騎, b2 = 騎+弓
  const fromBounds = (b1, b2) => ({ K: b1, Y: b2 - b1, S: o.total - b2 });
  function moveHandle(which, target) {
    let b1 = cur.K;
    let b2 = cur.K + cur.Y;
    const from = which === 1 ? b1 : b2;
    target = Math.round(target);
    const dir = Math.sign(target - from);
    let best = from;
    for (let x = from + dir; dir !== 0 && (dir > 0 ? x <= target : x >= target); x += dir) {
      const a = which === 1 ? fromBounds(x, b2) : fromBounds(b1, x);
      if (!valid(a)) break;
      best = x;
    }
    if (which === 1) b1 = best; else b2 = best;
    cur = fromBounds(b1, b2);
    update();
  }

  const segs = {};
  const nums = {};
  const meter = h('div', { class: 'meter', 'data-test': 'meter' });
  for (const u of UNITS) {
    nums[u] = h('span', { class: 'nm', 'data-test': 'num-' + u });
    segs[u] = h('div', { class: 'seg ' + u }, h('span', { class: 'ch' }, UNIT_CHAR[u]), h('span', { class: 'ic' }, HAND[u]), nums[u]);
    meter.appendChild(segs[u]);
  }
  if (o.orig) addGhosts(meter, o.orig, o.total);
  const hd1 = h('div', { class: 'handle', 'data-test': 'h1', role: 'slider', 'aria-label': '騎兵と弓兵の仕切り' });
  const hd2 = h('div', { class: 'handle', 'data-test': 'h2', role: 'slider', 'aria-label': '弓兵と槍兵の仕切り' });
  meter.append(hd1, hd2);
  const valueAt = (clientX) => {
    const r = meter.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * o.total;
  };
  for (const [hd, which] of [[hd1, 1], [hd2, 2]]) {
    hd.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hd.setPointerCapture(e.pointerId);
      const mv = (ev) => moveHandle(which, valueAt(ev.clientX));
      const up = () => { hd.removeEventListener('pointermove', mv); hd.removeEventListener('pointerup', up); hd.removeEventListener('pointercancel', up); };
      hd.addEventListener('pointermove', mv);
      hd.addEventListener('pointerup', up);
      hd.addEventListener('pointercancel', up);
    });
  }
  // メーターのどこかを押すと、近い方の仕切りがそこへ動く
  meter.addEventListener('pointerdown', (e) => {
    if (e.target === hd1 || e.target === hd2) return;
    const x = valueAt(e.clientX);
    const b1 = cur.K;
    const b2 = cur.K + cur.Y;
    moveHandle(Math.abs(x - b1) <= Math.abs(x - b2) ? 1 : 2, x);
  });

  const nudge = (which, label) => h('div', { class: 'nudge' },
    h('button', { 'data-test': `h${which}-l`, 'aria-label': label + 'を左へ', on: { click: () => { sfx('click'); moveHandle(which, (which === 1 ? cur.K : cur.K + cur.Y) - step); } } }, '◀'),
    h('span', null, label),
    h('button', { 'data-test': `h${which}-r`, 'aria-label': label + 'を右へ', on: { click: () => { sfx('click'); moveHandle(which, (which === 1 ? cur.K : cur.K + cur.Y) + step); } } }, '▶'));

  const budgetEl = h('span', { class: 'budget' });
  const sumEl = h('div', { class: 'small muted' });
  const stepChips = {};
  const extraChips = {};
  const submitBtn = h('button', { class: 'primary big', 'data-test': 'submit', on: { click: () => {
    if ((o.extras || []).some((x) => !extra[x.key])) return;
    sfx('submit');
    o.onSubmit({ ...cur }, { ...extra });
  } } }, o.submitLabel || 'この陣形で決定');

  const root = h('div', { class: 'panel editor', 'data-test': 'editor' },
    h('h2', null, o.title),
    o.before || null,
    o.limit != null ? h('div', null, '動かせる兵：残り ', budgetEl, ` / ${o.limit}`) : null,
    h('div', { class: 'meter-wrap' }, meter),
    h('div', { class: 'nudges' }, nudge(1, '騎｜弓'), nudge(2, '弓｜槍')),
    h('div', { class: 'row small', style: 'margin-top:6px' }, '刻み：', [1, 10, 50].map((n) => {
      stepChips[n] = h('button', { class: 'chip', on: { click: () => { step = n; update(); } } }, String(n));
      return stepChips[n];
    }),
    h('span', { class: 'grow' }),
    o.orig
      ? h('button', { class: 'chip', on: { click: () => { cur = { ...o.orig }; update(); } } }, '元に戻す')
      : h('button', { class: 'chip', 'data-test': 'even', on: { click: () => { cur = L.evenAlloc(o.total); update(); } } }, '均等')),
    sumEl,
    (o.extras || []).map((x) => h('div', { class: 'row', style: 'margin-top:8px' },
      h('b', { class: 'small' }, x.label),
      UNITS.map((u) => {
        extraChips[x.key + u] = h('button', { class: 'chip', 'data-test': `${x.key}-${u}`, on: { click: () => { extra[x.key] = u; update(); } } }, `${HAND[u]}${UNIT_NAME[u]}`);
        return extraChips[x.key + u];
      }))),
    h('div', { style: 'margin-top:10px' }, submitBtn),
    o.skip ? h('div', { style: 'margin-top:6px' }, h('button', { class: 'big', 'data-test': 'skip', on: { click: () => { sfx('submit'); o.onSubmit(null, {}); } } }, '直さない')) : null);

  function update() {
    for (const u of UNITS) {
      const w = (100 * cur[u]) / Math.max(1, o.total);
      segs[u].style.width = `${w}%`;
      segs[u].classList.toggle('narrow', w < 17);
      nums[u].textContent = String(cur[u]);
    }
    hd1.style.left = `${(100 * cur.K) / o.total}%`;
    hd2.style.left = `${(100 * (cur.K + cur.Y)) / o.total}%`;
    hd1.setAttribute('aria-valuenow', String(cur.K));
    hd2.setAttribute('aria-valuenow', String(cur.K + cur.Y));
    for (const n of [1, 10, 50]) stepChips[n].classList.toggle('on', step === n);
    for (const x of o.extras || []) for (const u of UNITS) extraChips[x.key + u].classList.toggle('on', extra[x.key] === u);
    if (o.limit != null) {
      const left = o.limit - moved(cur);
      budgetEl.textContent = String(left);
      budgetEl.classList.toggle('zero', left <= 0);
    }
    sumEl.textContent = `仕切り（⇔）を左右に動かして分けます。合計${o.total}はいつも同じ。1隊は最低${min}（5%）。${o.orig ? '▼は直す前の仕切り。' : ''}`;
    submitBtn.disabled = (o.extras || []).some((x) => !extra[x.key]);
  }
  update();
  return root;
}

// ---------------- 画面：ホーム ----------------
function topBar() {
  return h('header', { class: 'top' },
    h('h1', null, '三す組合戦', h('small', null, 'さんすくみがっせん')),
    h('button', { class: 'chip' + (soundOn ? ' on' : ''), 'data-test': 'sound', on: { click: (e) => {
      soundOn = !soundOn;
      store.set('sound', soundOn);
      if (soundOn) sfx('submit');
      // 部屋の画面では上の帯を作り直さないので、ボタン自身の表示を書き換える
      const btn = e.currentTarget;
      btn.textContent = soundOn ? '音：オン' : '音：オフ';
      btn.classList.toggle('on', soundOn);
    } } }, soundOn ? '音：オン' : '音：オフ'));
}

function rulesBox() {
  return h('details', { class: 'panel' },
    h('summary', null, 'かんたんなルール'),
    h('ul', null,
      h('li', null, '全員が兵1000で始めます。手番の人が攻める相手を1人選び、2人で戦います。'),
      h('li', null, '兵を騎兵・弓兵・槍兵の3隊に分けます（1隊は最低5%）。陣形はお互いに公開され、その後1回だけ2割まで直せます（直した後は相手に見えません）。'),
      h('li', null, '3回戦（第一陣〜第三陣）。毎回まだ出していない隊を1つ同時に出します。相性はじゃんけんと同じ：騎兵✊グー・弓兵✌️チョキ・槍兵✋パー。相性で負けた隊は半分、そのあと兵が多い方の勝ち。'),
      h('li', null, '先に2回勝った方が戦いの勝ち。勝つと相手の兵の一部を奪えます。'),
      h('li', null, '兵が相手より1割以上少ない人は札を1枚もらえます。全体の最下位なら「豪傑」。'),
      h('li', null, '全員が決められた回数ずつ攻めたら終わり。兵が一番多い人の勝ち。')),
    h('div', { class: 'small muted' }, '観戦者には分け方が全部見えます。通話で教えないのがマナーです。'));
}

function recordsPanel() {
  const list = records();
  const file = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none', on: { change: (e) => { if (e.target.files[0]) importRecords(e.target.files[0]); } } });
  const wins = list.filter((r) => r.rank === 1).length;
  return h('div', { class: 'panel' },
    h('h2', null, '記録'),
    list.length
      ? h('div', null,
        h('div', { class: 'small' }, `${list.length}試合・1位 ${wins}回`),
        h('table', { class: 'res' },
          h('tr', null, h('th', null, '日時'), h('th', null, '順位'), h('th', null, '兵'), h('th', null, '勝敗'), h('th', null, '予想')),
          list.slice(0, 8).map((r) => h('tr', null,
            h('td', { class: 'small' }, String(r.at).slice(5, 16).replace('T', ' ')),
            h('td', null, `${r.rank}/${r.players}`),
            h('td', { class: 'n' }, String(r.troops)),
            h('td', null, `${r.wins}勝${r.losses}敗`),
            h('td', { class: 'n' }, String(r.hits))))))
      : h('div', { class: 'muted small' }, 'まだ記録はありません'),
    h('div', { class: 'row', style: 'margin-top:6px' },
      h('button', { class: 'chip', on: { click: exportRecords } }, '書き出し'),
      h('button', { class: 'chip', on: { click: () => file.click() } }, '読み込み'),
      file),
    h('div', { class: 'small muted' }, '公開アドレスが変わると、記録は引き継がれません。必要なら書き出してください。'));
}

function renderHome() {
  clear(app);
  const code = hashCode();
  const hostCode = store.get('hostLast');
  const canResume = hostCode && store.get('host:' + hostCode) ? hostCode : null;
  const nameIn = h('input', { type: 'text', maxlength: 20, value: store.get('name', '') || '', placeholder: '名前（20文字まで）', 'data-test': 'name',
    on: { input: (e) => store.set('name', e.target.value.slice(0, 20)) } });
  const codeIn = h('input', { type: 'text', maxlength: 6, value: code, placeholder: '部屋コード（6文字）', 'data-test': 'code', autocapitalize: 'characters' });
  const needName = () => {
    if (!myName() || myName() === '名無し') {
      banner = '名前を入れてください';
      render();
      nameIn.focus();
      return true;
    }
    return false;
  };
  add(app, [
    topBar(),
    banner ? h('div', { class: 'banner' }, banner) : null,
    h('div', { class: 'panel' },
      h('div', null, '兵を騎兵・弓兵・槍兵の3隊に分けて、相性で戦う国取り合戦。2〜6人・10〜15分。'),
      h('label', { class: 'field' }, h('span', null, 'あなたの名前'), nameIn)),
    canResume && canResume === code ? h('div', { class: 'panel' },
      h('button', { class: 'primary big', 'data-test': 'resume', on: { click: () => { if (!needName()) { banner = ''; resumeRoom(canResume); } } } }, `部屋を再開（${canResume}）`),
      h('div', { class: 'small muted' }, 'あなたがホストの部屋です。保存した状態から続けます。')) : null,
    h('div', { class: 'panel' },
      h('h2', null, '部屋に入る'),
      codeIn,
      h('div', { style: 'margin-top:8px' }, h('button', { class: code ? 'primary big' : 'big', 'data-test': 'join', on: { click: () => {
        const c = cleanCode(codeIn.value);
        if (needName()) return;
        if (c.length !== 6) { banner = '部屋コードは6文字です'; render(); return; }
        banner = '';
        location.hash = c;
        startClient(c);
      } } }, '参加する'))),
    h('div', { class: 'panel' },
      h('h2', null, '部屋を作る（ホスト）'),
      h('button', { class: code ? 'big' : 'primary big', 'data-test': 'create', on: { click: () => { if (!needName()) { banner = ''; createRoom(); } } } }, '部屋を作る'),
      canResume && canResume !== code ? h('div', { style: 'margin-top:6px' },
        h('button', { class: 'big', 'data-test': 'resume', on: { click: () => { if (!needName()) { banner = ''; resumeRoom(canResume); } } } }, `前の部屋を再開（${canResume}）`)) : null),
    rulesBox(),
    recordsPanel(),
  ]);
}

// ---------------- 画面：部屋 ----------------
let roomEls = null;
let editorKey = '';

function buildRoom() {
  clear(app);
  roomEls = {
    banner: h('div'),
    score: h('div'),
    status: h('div', { class: 'panel status' }),
    info: h('div'),
    editor: h('div'),
    extra: h('div'),
    foot: h('div'),
  };
  editorKey = '';
  add(app, [topBar(), roomEls.banner, roomEls.status, roomEls.score, roomEls.info, roomEls.editor, roomEls.extra, roomEls.foot]);
}

function inviteLink(code) {
  const u = new URL(location.href);
  u.searchParams.delete('who');
  u.searchParams.delete('tscale');
  u.searchParams.delete('dscale');
  u.hash = code;
  return u.toString();
}

function copyText(text, btn) {
  const done = () => { btn.textContent = 'コピーしました'; setTimeout(() => { btn.textContent = 'リンクをコピー'; }, 1500); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const t = h('textarea', { style: 'position:fixed;left:-999px' });
  t.value = text;
  document.body.appendChild(t);
  t.select();
  try { document.execCommand('copy'); done(); } catch { /* 手でコピー */ }
  t.remove();
}

function lobbyPanel(v) {
  const isHost = session.kind === 'host';
  const link = inviteLink(v.code);
  const linkBox = h('input', { type: 'text', readonly: true, value: link, 'data-test': 'invite', on: { focus: (e) => e.target.select() } });
  const copyBtn = h('button', { class: 'primary', 'data-test': 'copy' }, 'リンクをコピー');
  copyBtn.addEventListener('click', () => copyText(link, copyBtn));
  const n = v.players.length;
  const sel = (key, options, cur) => h('select', { 'data-test': 'set-' + key, disabled: !isHost, on: { change: (e) => {
    const raw = e.target.value;
    let val = raw;
    if (key === 'attacks' || key === 'rate') val = raw === '' ? null : parseInt(raw, 10);
    if (key === 'hazards') val = raw === '1';
    session.settings({ [key]: val });
  } } }, options.map(([val, label]) => h('option', { value: val, selected: String(cur) === String(val) }, label)));
  const st = v.settings;
  return [
    h('div', { class: 'panel' },
      h('div', { class: 'muted small' }, '部屋コード'),
      h('div', { class: 'code', 'data-test': 'roomcode' }, v.code),
      h('div', { class: 'row', style: 'margin-top:6px' }, h('div', { class: 'grow' }, linkBox), copyBtn),
      h('div', { class: 'small muted' }, 'リンクは友達に直接送ってください（SNSには載せない）。')),
    h('div', { class: 'panel' },
      h('h2', null, `参加者（${n}/6）`),
      h('div', { class: 'score', 'data-test': 'lobby-players' }, v.players.map((p, i) => h('div', { class: 'p' + (p.connected ? '' : ' off') },
        h('span', { class: 'rk' }, String(i + 1)),
        h('span', { class: 'nm' }, p.name, p.pid === v.host ? h('span', { class: 'tag' }, 'ホスト') : null, p.pid === PID ? h('span', { class: 'tag me' }, 'あなた') : null),
        h('span', { class: 'muted small' }, p.connected ? '' : '切断中'),
        h('span')))),
      v.watchers.length ? h('div', { class: 'small muted' }, '観戦：', v.watchers.map((w) => w.name).join('、')) : null),
    h('div', { class: 'panel' },
      h('h2', null, isHost ? '設定（ホスト）' : '設定'),
      h('label', { class: 'field' }, h('span', null, '1人が攻める回数'),
        sel('attacks', [['', `自動（${L.defaultAttacks(Math.max(2, n))}回）`], ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((x) => [x, `${x}回`])], st.attacks ?? '')),
      h('label', { class: 'field' }, h('span', null, '奪う割合'),
        sel('rate', [['', `自動（${L.defaultRate(Math.max(2, n))}%）`], ...[5, 10, 15, 20, 25, 30].map((x) => [x, `${x}%`])], st.rate ?? '')),
      h('label', { class: 'field' }, h('span', null, '制限時間（分け方・直し／1回戦ごと）'),
        sel('timer', [['none', 'なし'], ['slow', 'ゆっくり（90秒／30秒）'], ['normal', 'ふつう（60秒／20秒）'], ['fast', 'はやい（30秒／10秒）']], st.timer)),
      h('label', { class: 'field' }, h('span', null, '障害'), sel('hazards', [['1', 'あり（3割で起きる）'], ['0', 'なし']], st.hazards ? '1' : '0'))),
    isHost
      ? h('div', { class: 'panel' },
        h('button', { class: 'primary big', 'data-test': 'start', disabled: n < 2, on: { click: () => { sfx('submit'); session.start(); } } }, '開始'),
        n < 2 ? h('div', { class: 'small muted center' }, '2人以上で開始できます') : null)
      : h('div', { class: 'panel muted center' }, 'ホストが開始するのを待っています'),
    rulesBox(),
  ];
}

function scoreboard(v) {
  if (!v.turn) return null;
  const b = v.battle;
  const sorted = v.players.slice().sort((x, y) => x.rank - y.rank);
  return h('div', { class: 'panel' },
    h('div', { class: 'row small muted' }, h('span', { class: 'grow' }, `手番 ${v.turn.no}/${v.turn.total}`), `奪う割合 ${v.turn.rate}%`),
    h('div', { class: 'score' + (b ? ' compact' : ''), 'data-test': 'score' }, sorted.map((p) => h('div', {
      class: 'p' + (p.pid === v.turn.attacker && v.phase !== 'gameEnd' ? ' turn' : '') + (b && (b.a === p.pid || b.d === p.pid) ? ' fight' : '') + (p.connected ? '' : ' off'),
    },
    h('span', { class: 'rk' }, `${p.rank}位`),
    h('span', { class: 'nm' }, p.name, p.pid === PID ? h('span', { class: 'tag me' }, 'あなた') : null, p.connected ? null : h('span', { class: 'tag' }, '切断中')),
    h('span', { class: 'tr', 'data-test': 'troops-' + p.pid }, String(p.troops)),
    h('span', { class: 'lf', title: '残りの攻める回数' }, '●'.repeat(Math.max(0, p.left || 0)) || '－')))),
    v.watchers.length ? h('div', { class: 'small muted' }, '観戦：', v.watchers.map((w) => w.name).join('、')) : null);
}

function statusText(v) {
  const b = v.battle;
  const att = v.turn ? v.turn.attacker : null;
  const role = b ? b.role : 'spec';
  const nA = b ? nameOf(v, b.a) : '';
  const nD = b ? nameOf(v, b.d) : '';
  const jin = b ? `第${KANSUJI[Math.min(2, b.rounds.length)]}陣` : '';
  switch (v.phase) {
    case 'lobby': return 'ロビー：参加者を待っています';
    case 'choose': return att === PID ? 'あなたの手番：攻める相手を選んでください' : `${nameOf(v, att)}が攻める相手を選んでいます`;
    case 'alloc':
      if (role === 'spec') return `${nA}と${nD}が陣形を決めています`;
      return b.mine.alloc ? '相手の陣形を待っています' : '兵を3隊に分けてください';
    case 'adjust':
      if (role === 'spec') return '陣形が公開されました。どちらが勝つか予想しよう';
      if (b.card && b.card.id === 'gunshi' && b.card.holder === role) return '軍師：相手が直すのを待っています';
      return b.mine.adjusted ? '相手の直しを待っています' : '陣形が公開されました。直すなら2割まで';
    case 'gunshi':
      if (b.card.holder === role) return '軍師：相手の最終的な陣形を見て直せます';
      return '軍師の後出しを待っています';
    case 'round':
      if (role === 'spec') return `${jin}：2人が隊を選んでいます`;
      return b.mine.pick ? `${jin}：相手を待っています` : `${jin}：出す隊を選んでください`;
    case 'roundResult': return `第${KANSUJI[b.rounds.length - 1]}陣の結果`;
    case 'battleEnd': return b.result ? `${nameOf(v, b[b.result.winner])}の勝ち！ 兵${b.result.amount}を奪いました` : '';
    case 'gameEnd': return '合戦終了';
    default: return '';
  }
}

const timerEl = h('span', { class: 'timer', 'data-test': 'timer' });
function updateTimer() {
  if (!view || view.remain == null || ['roundResult', 'battleEnd'].includes(view.phase)) {
    timerEl.textContent = '';
    return;
  }
  const left = Math.max(0, view.remain - (Date.now() - viewAt));
  const sec = Math.ceil(left / 1000);
  timerEl.textContent = `残り${sec}秒`;
  timerEl.classList.toggle('low', sec <= 5);
}
setInterval(updateTimer, 250);

// 自分から見た左右：戦う人なら自分が左、観戦者なら攻める側が左
const leftSide = (b) => (b.role === 'd' ? 'd' : 'a');
const otherSide = (s) => (s === 'a' ? 'd' : 'a');

function roundSlots(v) {
  const b = v.battle;
  const L0 = leftSide(b);
  const R0 = otherSide(L0);
  // めくりの演出中は、最新の回の結果をまだ見せない
  const shown = v.phase === 'roundResult' ? b.rounds.slice(0, -1) : b.rounds;
  const wins = { a: 0, d: 0 };
  for (const r of shown) if (r.win) wins[r.win]++;
  return h('div', null,
    h('div', { class: 'row small' }, h('b', { class: 'grow' }, `${nameOf(v, b[L0])} ${wins[L0]}勝`), h('b', null, `${wins[R0]}勝 ${nameOf(v, b[R0])}`)),
    h('div', { class: 'rounds', 'data-test': 'rounds' }, [0, 1, 2].map((i) => {
      const r = shown[i];
      if (!r) return h('div', { class: 'slot muted' }, `第${KANSUJI[i]}陣`);
      const u = { a: r.ua, d: r.ud };
      const t = { a: r.aa, d: r.ad };
      const cls = r.win == null ? '' : r.win === L0 ? ' win-me' : ' win-op';
      return h('div', { class: 'slot' + cls },
        h('div', null, `第${KANSUJI[i]}陣`),
        h('div', { class: 'row', style: 'justify-content:center;gap:8px' }, unitBadge(u[L0]), h('span', { class: 'vs' }, 'vs'), unitBadge(u[R0])),
        h('div', null, `${t[L0]} − ${t[R0]}`),
        h('div', { class: 'res' }, r.win == null ? '引き分け' : `${nameOf(v, b[r.win])}`),
        r.notes.length ? h('div', { class: 'muted' }, r.notes.join('・')) : null);
    })));
}

// 戦いの見出し：誰と誰か・障害・札・相性・これまでの陣（小さくまとめる）
function battleHeader(v) {
  const b = v.battle;
  const L0 = leftSide(b);
  const R0 = otherSide(L0);
  const tot = (s) => (b.totals[s] !== b.base[s] ? `兵${b.totals[s]}（援軍+${b.totals[s] - b.base[s]}）` : `兵${b.totals[s]}`);
  const side = (s, right) => h('div', { class: 'sd' + (right ? ' r' : '') },
    h('b', null, nameOf(v, b[s])), h('span', { class: 't' }, `${s === 'a' ? '攻め' : '守り'}${s === b.role ? '（あなた）' : ''}・${tot(s)}`));
  const tenyomiWait = b.card && b.card.id === 'tenyomi' && v.phase === 'alloc';
  return h('div', { class: 'panel' },
    h('div', { class: 'vsline' }, side(L0, false), h('div', { class: 'mid' }, '⚔'), side(R0, true)),
    b.hazard || b.card || tenyomiWait ? h('div', { class: 'chips' },
      b.hazard ? h('span', { class: 'pill haz', 'data-test': 'hazard' }, `⚠ 障害：${HAND[b.hazard]}${UNIT_NAME[b.hazard]}（どれにも負ける${b.hazardBy === 'tenyomi' ? '・天読み' : ''}）`) : null,
      b.card ? h('span', { class: 'pill card', 'data-test': 'card' }, `札「${CARDS[b.card.id].name}」${nameOf(v, b[b.card.holder])}：${CARDS[b.card.id].short}`) : null,
      tenyomiWait ? h('span', { class: 'pill' }, '天読みの障害は、陣形の公開と同時に発表') : null) : null,
    h('div', { style: 'margin-top:8px' }, rpsLine(b.hazard)),
    b.rounds.length ? h('div', { style: 'margin-top:8px' }, roundSlots(v)) : null);
}

// ---------- 陣形（両軍の分け方を1か所にまとめる） ----------
function whoLine(v, s, note) {
  const b = v.battle;
  return h('div', { class: 'who' }, h('b', null, nameOf(v, b[s])), h('span', { class: 'muted' }, s === b.role ? 'あなた' : s === 'a' ? '攻め' : '守り'), note ? h('span', { class: 'muted small' }, note) : null);
}
function oppMeter(v) {
  const b = v.battle;
  const o = otherSide(b.role);
  const fin = !!b.opp.final;
  const alloc = fin ? b.opp.final : b.opp.revealed;
  const hidden = alloc && UNITS.some((u) => alloc[u] == null);
  return [
    whoLine(v, o, fin ? '最終の陣形（軍師で見えています）' : hidden ? '伏兵：1隊だけ公開' : alloc ? '直す前の陣形（直した後は見えません）' : '陣形はまだ見えません'),
    h('div', { class: 'meter-wrap' }, meterView({ alloc, total: b.totals[o], used: b.used[o], hazard: b.hazard, testId: 'opp-meter' })),
  ];
}
function formationPanel(v, title, extraKids = []) {
  const b = v.battle;
  const rows = [];
  if (b.role === 'spec') {
    for (const s of ['a', 'd']) {
      const fin = b.full.alloc[s];
      const orig = b.full.orig[s];
      const changed = orig && fin && UNITS.some((u) => orig[u] !== fin[u]);
      const notes = [];
      if (changed) notes.push('▼は直す前');
      if (b.full.show[s]) notes.push(`伏兵：${UNIT_NAME[b.full.show[s]]}だけ公開`);
      if (b.card && b.card.id === 'tenyomi' && b.card.holder === s && b.full.tenyomi) notes.push(`天読み：${UNIT_NAME[b.full.tenyomi]}`);
      rows.push(whoLine(v, s, fin ? notes.join('・') : '決めています…'));
      rows.push(h('div', { class: 'meter-wrap' }, meterView({ alloc: fin, total: b.totals[s], used: b.used[s], ghost: changed ? orig : null, hazard: b.hazard, testId: 'spec-' + s })));
    }
    rows.push(h('div', { class: 'small muted' }, '観戦者には全部見えるので、通話で教えないのがマナーです。'));
  } else {
    rows.push(...oppMeter(v));
    const mine = b.mine.alloc;
    const changed = b.mine.orig && mine && UNITS.some((u) => b.mine.orig[u] !== mine[u]);
    rows.push(whoLine(v, b.role, changed ? '▼は直す前' : ''));
    rows.push(h('div', { class: 'meter-wrap' }, meterView({ alloc: mine, total: b.totals[b.role], used: b.used[b.role], ghost: changed ? b.mine.orig : null, hazard: b.hazard, testId: 'my-meter' })));
  }
  return h('div', { class: 'panel', 'data-test': b.role === 'spec' ? 'spec' : 'formation' }, h('h2', null, title), rows, extraKids);
}

function predictBox(v) {
  const b = v.battle;
  const canPredict = v.phase === 'adjust' || v.phase === 'gunshi';
  if (!canPredict && !b.myPred) return null;
  return h('div', { style: 'margin-top:8px' },
    h('b', null, 'どちらが勝つ？',
      v.seat === 'player' ? h('span', { class: 'pill card', style: 'margin-left:6px', 'data-test': 'pred-bonus' }, `当たれば兵+${L.predictBonus(v.players.find((p) => p.pid === PID).troops)}`) : null),
    h('div', { class: 'split', style: 'margin-top:4px' }, ['a', 'd'].map((s) => h('button', {
      class: 'big' + (b.myPred === s ? ' primary' : ''), 'data-test': 'predict-' + s, disabled: !canPredict,
      on: { click: () => { sfx('click'); session.act({ k: 'predict', pick: s }); } },
    }, nameOf(v, b[s])))),
    h('div', { class: 'small muted' }, canPredict ? '第一陣が始まるまで変えられます' : '予想を締め切りました',
      v.seat === 'player' ? '（ご褒美は自分の兵の1%）' : '',
      `（予想した人 ${b.predCount}人・あなたの的中 ${v.hits}回）`));
}

// ---------- 比べ合いの画面（隊を出した後はこれだけを見せる） ----------
function relInfo(v, r) {
  const b = v.battle;
  const u = { a: r.ua, d: r.ud };
  const haz = r.notes.includes('障害');
  let main;
  let loser = null;
  if (r.rel === 'tie') {
    main = haz ? `両方とも障害の${UNIT_NAME[r.ua]}：あいこ` : `${HAND[r.ua]} あいこ（どちらも減らない）`;
  } else {
    const w = r.rel;
    loser = otherSide(w);
    if (r.notes.includes('背水')) main = `あいこ → 背水で ${nameOf(v, b[w])} の相性勝ち`;
    else if (haz && u[loser] === b.hazard) main = `障害：${HAND[u[loser]]}${UNIT_NAME[u[loser]]}の負け`;
    else main = `${HAND[u[w]]}${UNIT_NAME[u[w]]} は ${HAND[u[loser]]}${UNIT_NAME[u[loser]]} に強い！`;
  }
  const subs = [];
  if (r.notes.includes('鉄壁')) subs.push('鉄壁：1回だけ減らない');
  if (r.notes.includes('豪傑')) subs.push(r.rel === 'tie' ? '豪傑：あいこでも相手が2/3に' : '豪傑：相手が1/3に');
  if (r.notes.includes('奇襲')) subs.push('奇襲：相手が1/3に');
  return { main, sub: subs.join('・'), loser };
}
const fracLabel = (before, after) => {
  if (after === before) return null;
  const q = after / Math.max(1, before);
  return q < 0.4 ? '×⅓' : q < 0.6 ? '×½' : '×⅔';
};

function countTo(el, from, to, ms) {
  const t0 = performance.now();
  const stepFn = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    el.textContent = String(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 2))));
    if (k < 1) requestAnimationFrame(stepFn);
  };
  requestAnimationFrame(stepFn);
}

function stage(v) {
  const b = v.battle;
  const L0 = leftSide(b);
  const R0 = otherSide(L0);
  const result = v.phase === 'roundResult';
  const idx = result ? b.rounds.length - 1 : b.rounds.length;
  const shown = result ? b.rounds.slice(0, -1) : b.rounds;
  const wins = { a: 0, d: 0 };
  for (const r of shown) if (r.win) wins[r.win]++;
  const pips = (s) => '●'.repeat(wins[s]) + '○'.repeat(Math.max(0, 2 - wins[s]));
  const ttl = h('div', { class: 'ttl' }, `第${KANSUJI[idx]}陣`);
  const pipEl = { [L0]: h('span', { class: 'pips' }, pips(L0)), [R0]: h('span', { class: 'pips' }, pips(R0)) };
  const tallyEl = h('div', { class: 'tally' },
    h('span', null, nameOf(v, b[L0]), ' ', pipEl[L0]),
    h('span', null, pipEl[R0], ' ', nameOf(v, b[R0])));
  const notes = h('div', { class: 'note' },
    b.hazard ? `障害：${HAND[b.hazard]}${UNIT_NAME[b.hazard]}　` : '',
    b.card ? `札：${CARDS[b.card.id].name}（${nameOf(v, b[b.card.holder])}）` : '',
    '　先に2勝で戦いの勝ち');
  const root = h('div', { class: 'stage', 'data-test': 'stage' });

  if (!result) {
    // 待っている間：自分の出した隊だけ表に
    const slot = (s) => {
      const mineUp = b.role === s && b.mine.pick;
      if (mineUp) {
        const u = b.mine.pick;
        return h('div', { class: 'slot nf' }, h('div', { class: 'in' }, h('div', { class: 'face front' },
          h('div', { class: 'pn' }, nameOf(v, b[s])), unitBadge(u, { xl: true, haz: b.hazard === u }),
          h('div', { class: 'big' }, String(b.mine.alloc[u])), h('div', { class: 'small' }, `${UNIT_NAME[u]}を出した`))));
      }
      const done = b.submitted[s];
      return h('div', { class: 'slot' }, h('div', { class: 'in' }, h('div', { class: 'face back' },
        h('div', null, nameOf(v, b[s])), h('div', { class: 'q' }, '？'),
        done ? h('div', null, '出陣の用意よし') : h('div', null, '思案中', h('div', { class: 'wait' }, h('i'), h('i'), h('i'))))));
    };
    add(root, [ttl, tallyEl, h('div', { class: 'cards' }, slot(L0), h('div', { class: 'x' }, '⚔'), slot(R0)), notes]);
    return root;
  }

  const r = b.rounds[idx];
  const key = `${v.code}:${v.turn.no}:${idx}`;
  const animate = !animDone.has(key);
  animDone.add(key);
  const before = { a: r.ta, d: r.td };
  const after = { a: r.aa, d: r.ad };
  const unit = { a: r.ua, d: r.ud };
  const max = Math.max(1, r.ta, r.td);
  const info = relInfo(v, r);
  const els = {};
  const mkSlot = (s) => {
    const num = h('span', null, String(animate ? before[s] : after[s]));
    const bar = h('i', { class: unit[s], style: `width:${(100 * (animate ? before[s] : after[s])) / max}%` });
    const tag = h('div', { class: 'tag2' }, animate ? '' : fracLabel(before[s], after[s]) ? `${before[s]} → ${after[s]}` : '');
    const front = h('div', { class: 'face front' },
      h('div', { class: 'pn' }, nameOf(v, b[s])), unitBadge(unit[s], { xl: true, haz: b.hazard === unit[s] }),
      h('div', { class: 'big' }, num), h('div', { class: 'bar' }, bar), tag);
    const slot = h('div', { class: 'slot' + (animate ? '' : ' open'), style: 'position:relative' },
      h('div', { class: 'in' }, h('div', { class: 'face back' }, h('div', null, nameOf(v, b[s])), h('div', { class: 'q' }, '？')), front));
    els[s] = { num, bar, tag, front, slot };
    return slot;
  };
  const cards = h('div', { class: 'cards' }, mkSlot(L0), h('div', { class: 'x' }, '⚔'), mkSlot(R0));
  const rel = h('div', { class: 'rel', 'data-test': 'rel' });
  const showRel = () => {
    clear(rel);
    add(rel, [info.main, info.sub ? h('span', { class: 'sm' }, info.sub) : null]);
    if (info.loser) els[info.loser].front.classList.add('lost');
  };
  const verdict = () => {
    if (r.win) {
      wins[r.win]++;
      pipEl[r.win].textContent = pips(r.win);
      els[r.win].front.classList.add('won');
      els[r.win].slot.appendChild(h('div', { class: 'seal' }, '勝'));
    }
    add(rel, h('span', { class: 'sm', style: 'color:#e8c66a;font-size:15px;font-weight:bold' },
      r.win ? `${nameOf(v, b[r.win])}がこの陣を制した（${after[r.win]} 対 ${after[otherSide(r.win)]}）` : `この陣は引き分け（${after.a} 対 ${after.d}）`));
  };
  add(root, [ttl, tallyEl, cards, rel, notes]);
  if (!animate) {
    showRel();
    verdict();
    return root;
  }
  ttl.classList.add('in');
  sfx('drum');
  const shrink = ['a', 'd'].filter((s) => after[s] !== before[s]);
  setTimeout(() => {
    els.a.slot.classList.add('open');
    els.d.slot.classList.add('open');
    cards.classList.add('shake');
    sfx('clash');
  }, 700);
  setTimeout(() => { rel.classList.add('in'); showRel(); sfx('drum'); }, 1700);
  setTimeout(() => {
    for (const s of shrink) {
      const lab = fracLabel(before[s], after[s]);
      els[s].slot.appendChild(h('div', { class: 'float' }, lab));
      countTo(els[s].num, before[s], after[s], 1600);
      els[s].bar.style.width = `${(100 * after[s]) / max}%`;
      els[s].tag.textContent = `${before[s]} → ${after[s]}`;
    }
    if (shrink.length) sfx('shrink');
  }, 2600);
  setTimeout(() => {
    verdict();
    if (b.role !== 'spec' && r.win) sfx(r.win === b.role ? 'win' : 'lose');
    else sfx('drum');
  }, shrink.length ? 4500 : 3000);
  return root;
}

// ---------- 全画面のお知らせ ----------
function overlay(big, sub, sub2, ms = 2000) {
  const ov = h('div', { class: 'overlay', 'data-test': 'overlay' },
    h('div', { class: 'band t' }), h('div', { class: 'kanji' }, big),
    sub ? h('div', { class: 'sub' }, sub) : null, sub2 ? h('div', { class: 'sub2' }, sub2) : null, h('div', { class: 'band b' }));
  document.body.appendChild(ov);
  setTimeout(() => ov.classList.add('out'), ms - 450);
  setTimeout(() => ov.remove(), ms);
}

function choosePanel(v) {
  if (v.turn.attacker !== PID) return null;
  return h('div', { class: 'panel' },
    h('h2', null, '攻める相手'),
    h('div', { style: 'display:grid;gap:6px' }, v.players.filter((p) => p.pid !== PID).sort((x, y) => x.rank - y.rank).map((p) =>
      h('button', { class: 'big', 'data-test': 'target', 'data-pid': p.pid, on: { click: () => { sfx('submit'); session.act({ k: 'target', target: p.pid }); } } },
        `${p.name}（兵${p.troops}・${p.rank}位）`))),
    h('div', { class: 'small muted' }, '兵が自分より1割以上多い相手と戦うと、札がもらえます。'));
}

function resultPanel(v) {
  const f = v.final;
  if (!f) return null;
  const isHost = session.kind === 'host';
  const me = f.players.find((p) => p.pid === PID);
  return [
    h('div', { class: 'panel', 'data-test': 'final' },
      h('h2', null, '最終順位'),
      me && me.rank === 1 ? h('div', { class: 'win center' }, 'あなたの勝ち！') : null,
      h('table', { class: 'res' },
        h('tr', null, h('th', null, '順位'), h('th', null, '名前'), h('th', null, '兵'), h('th', null, '戦い')),
        f.players.map((p) => h('tr', null,
          h('td', null, `${p.rank}位`), h('td', null, p.name), h('td', { class: 'n' }, String(p.troops)), h('td', null, `${p.w}勝${p.l}敗`)))),
      h('h2', { style: 'margin-top:10px' }, '予想の表彰'),
      f.predictors.length
        ? h('div', null, f.predictors.map((p) => p.name).join('、'), ` さん（${f.predictors[0].hits}回的中）`)
        : h('div', { class: 'muted small' }, '的中した人はいませんでした'),
      me ? h('div', { class: 'small muted', style: 'margin-top:6px' }, '結果をこの端末の記録に保存しました。') : null),
    isHost
      ? h('div', { class: 'panel' },
        h('button', { class: 'primary big', 'data-test': 'again', on: { click: () => { sfx('submit'); session.again(); } } }, 'もう一度（同じ設定）'),
        h('div', { style: 'margin-top:6px' }, h('button', { class: 'big', 'data-test': 'tolobby', on: { click: () => session.lobby() } }, 'ロビーに戻る（設定を変える）')),
        h('div', { class: 'small muted' }, 'もう一度のたびに、最初に攻める人が1人ずれます。途中から来た人もプレイヤーになります。'))
      : h('div', { class: 'panel muted center' }, 'ホストの操作を待っています'),
  ];
}

function battleEndPanel(v) {
  const b = v.battle;
  if (!b.result) return null;
  const winSide = b.result.winner;
  const mine = b.role !== 'spec' ? (winSide === b.role ? 'win' : 'lose') : null;
  const predHit = b.result.correct.includes(PID);
  return h('div', { class: 'panel center', 'data-test': 'battle-result' },
    h('div', { class: mine || '', style: 'font-family:var(--mincho);font-size:20px' }, mine === 'win' ? 'あなたの勝ち！' : mine === 'lose' ? 'あなたの負け…' : `${nameOf(v, b[winSide])}の勝ち`),
    h('div', null, `${nameOf(v, b[winSide])}が${nameOf(v, b[otherSide(winSide)])}から兵${b.result.amount}を奪いました`),
    b.myPred ? h('div', { class: predHit ? 'win' : 'small', 'data-test': 'pred-result' },
      predHit ? (b.result.bonus && b.result.bonus[PID] ? `予想的中！ 兵+${b.result.bonus[PID]}` : '予想的中！') : '予想ははずれ') : null);
}

function logPanel(v) {
  if (!v.log.length) return null;
  return h('div', { class: 'panel' }, h('h2', null, 'これまでの戦い'),
    h('div', { class: 'log' }, v.log.map((e) => h('div', null,
      `${nameOf(v, e.a)} → ${nameOf(v, e.d)}：${nameOf(v, e.winner)}の勝ち（${e.amount}）`))));
}

// 入力欄・陣形・比べ合いの画面。key が変わったときだけ作り直す（操作中に消えないように）。
function editorFor(v) {
  const b = v.battle;
  if (!b) return { key: 'none', node: null };
  const base = `${v.code}:${v.turn.no}:${v.phase}`;
  if (v.phase === 'round' && (b.role === 'spec' || b.mine.pick)) {
    return { key: `${base}:${b.rounds.length}:stage:${b.mine ? b.mine.pick : ''}:${b.submitted.a}:${b.submitted.d}`, node: stage(v), focus: true };
  }
  if (v.phase === 'roundResult') return { key: `${base}:${b.rounds.length}`, node: stage(v), focus: true };
  if (v.phase === 'battleEnd') return { key: 'none', node: null };

  if (b.role === 'spec') {
    const title = v.phase === 'alloc' ? '両軍の陣形（観戦者には全部見えます）' : '両軍の陣形（観戦者には全部見えます）';
    const key = `${base}:spec:${JSON.stringify(b.full)}:${b.myPred}:${b.predCount}:${v.hits}`;
    return { key, node: formationPanel(v, title, [predictBox(v)]) };
  }

  const side = b.role;
  const total = b.totals[side];
  const lim = b.adjLimit[side];
  const isGunshi = b.card && b.card.id === 'gunshi' && b.card.holder === side;
  if (v.phase === 'alloc') {
    if (b.mine.alloc) return { key: base + ':done', node: formationPanel(v, '陣形を送りました。相手を待っています') };
    const extras = [];
    if (b.card && b.card.holder === side && b.card.id === 'fukuhei') extras.push({ key: 'show', label: '伏兵：公開する1隊' });
    if (b.card && b.card.holder === side && b.card.id === 'tenyomi') extras.push({ key: 'hazard', label: '天読み：障害にする兵種' });
    return {
      key: base,
      node: makeEditor({
        title: `兵${total}を3隊に分ける`, total, start: L.evenAlloc(total), extras,
        onSubmit: (alloc, ex) => session.act({ k: 'alloc', alloc, show: ex.show, hazard: ex.hazard }),
      }),
    };
  }
  if (v.phase === 'adjust' || v.phase === 'gunshi') {
    const canEdit = v.phase === 'adjust' ? !isGunshi && !b.mine.adjusted : isGunshi;
    if (!canEdit) {
      const t = isGunshi && v.phase === 'adjust' ? '軍師：相手が直した後に、あなたが直せます' : v.phase === 'gunshi' ? '軍師の後出しを待っています' : '直しを送りました。相手を待っています';
      return { key: `${base}:wait:${JSON.stringify(b.mine.alloc)}`, node: formationPanel(v, t) };
    }
    return {
      key: `${base}:edit`,
      node: makeEditor({
        title: v.phase === 'gunshi' ? '軍師の後出し（2割まで）' : '陣形が公開！ 1回だけ2割まで直せる',
        before: [oppMeter(v), whoLine(v, side, '直す（直した後は相手に見えません）')],
        total, start: b.mine.orig, orig: b.mine.orig, limit: lim, skip: true, submitLabel: 'この陣形で決定',
        onSubmit: (alloc) => session.act({ k: 'adjust', alloc }),
      }),
    };
  }
  if (v.phase === 'round') {
    const n = b.rounds.length;
    return {
      key: `${base}:${n}:pick`,
      node: h('div', { class: 'panel', 'data-test': 'picker' },
        h('h2', null, `第${KANSUJI[n]}陣：出す隊を選ぶ`),
        oppMeter(v),
        whoLine(v, side, '自分の陣形から1隊をタップ'),
        h('div', { class: 'meter-wrap' }, meterView({
          alloc: b.mine.alloc, total, used: b.used[side], hazard: b.hazard,
          onPick: (u) => { sfx('submit'); session.act({ k: 'pick', unit: u }); },
        })),
        h('div', { class: 'legend' }, UNITS.map((u) => h('span', null, `${UNIT_CHAR[u]}${HAND[u]}${HAND_NAME[u]}`)))),
    };
  }
  return { key: 'none', node: null };
}

// 段階が変わったときの全画面のお知らせと効果音
function announce(v, prevKey) {
  if (!prevKey) return; // 開き直した直後は出さない
  const b = v.battle;
  if (v.phase === 'alloc' && b) {
    const extra = [b.hazard ? `障害：${HAND[b.hazard]}${UNIT_NAME[b.hazard]}` : '', b.card ? `札「${CARDS[b.card.id].name}」は${nameOf(v, b[b.card.holder])}へ` : ''].filter(Boolean).join('　');
    overlay('出陣', `${nameOf(v, b.a)} ⚔ ${nameOf(v, b.d)}`, extra || null, 2100);
    sfx('horn');
  } else if (v.phase === 'battleEnd' && b && b.result) {
    const w = b.result.winner;
    const lost = b.role !== 'spec' && b.role !== w;
    const myBonus = b.result.bonus && b.result.bonus[PID];
    const sub2 = `兵 ${b.result.amount} を奪った` + (b.myPred ? (myBonus ? `　予想的中！ あなたの兵+${myBonus}` : b.result.correct.includes(PID) ? '　予想的中！' : '　予想ははずれ') : '');
    overlay(lost ? '退却' : '勝鬨', `${nameOf(v, b[w])}の勝ち`, sub2, 2400);
    sfx(lost ? 'lose' : 'kachidoki');
  } else if (v.phase === 'gameEnd' && v.final) {
    const top = v.final.players.filter((p) => p.rank === 1).map((p) => p.name).join('・');
    overlay('合戦終了', `天下は ${top} の手に`, null, 2600);
    sfx('kachidoki');
  } else if (v.phase === 'choose' && v.turn.attacker === PID) {
    sfx('turn');
  }
}

function renderRoom() {
  if (!roomEls) buildRoom();
  const v = view;
  clear(roomEls.banner);
  if (banner) roomEls.banner.appendChild(h('div', { class: 'banner', 'data-test': 'banner' }, banner));
  if (!v) {
    clear(roomEls.status);
    add(roomEls.status, [h('span', { class: 'msg' }, '部屋につないでいます…'), timerEl]);
    clear(roomEls.score);
    clear(roomEls.info);
    clear(roomEls.extra);
    clear(roomEls.foot);
    add(roomEls.foot, h('div', { class: 'panel small muted' },
      '数十秒たってもつながらない場合：ホストがページを開いているか、部屋コードが合っているか確認してください。学校や会社のWi-Fiではつながらないことがあります（モバイル回線を試してください）。'));
    return;
  }
  const pk = `${v.phase}:${v.turn ? v.turn.no : 0}:${v.battle ? v.battle.rounds.length : 0}:${v.final ? v.final.gameNo : ''}`;
  if (pk !== prevPhaseKey) {
    announce(v, prevPhaseKey);
    prevPhaseKey = pk;
  }
  const ed = editorFor(v);
  clear(roomEls.status);
  add(roomEls.status, [h('span', { class: 'msg', 'data-test': 'status' }, statusText(v)), timerEl]);
  updateTimer();
  clear(roomEls.score);
  clear(roomEls.info);
  clear(roomEls.extra);
  clear(roomEls.foot);
  if (!ed.focus) add(roomEls.score, scoreboard(v));
  if (v.phase === 'lobby') {
    add(roomEls.info, lobbyPanel(v));
  } else if (v.phase === 'gameEnd') {
    add(roomEls.info, resultPanel(v));
    add(roomEls.foot, [logPanel(v), recordsPanel()]);
  } else if (v.phase === 'choose') {
    add(roomEls.info, choosePanel(v));
    add(roomEls.foot, [h('div', { class: 'panel' }, rpsLine(null)), logPanel(v)]);
  } else if (v.battle && !ed.focus) {
    if (v.phase === 'battleEnd') add(roomEls.info, battleEndPanel(v));
    add(roomEls.info, battleHeader(v));
    add(roomEls.foot, logPanel(v));
  }
  if (ed.key !== editorKey) {
    editorKey = ed.key;
    clear(roomEls.editor);
    if (ed.node) roomEls.editor.appendChild(ed.node);
  }
}

function render() {
  if (!session) {
    roomEls = null;
    renderHome();
  } else {
    renderRoom();
  }
}

// ---------------- 起動 ----------------
function boot() {
  const code = hashCode();
  if (code.length === 6) {
    const hostState = store.get('host:' + code);
    if (!hostState && store.get('lastJoin') === code && myName() !== '名無し') {
      startClient(code); // ページを開き直した参加者は自動で席に戻る
      return;
    }
  }
  render();
}
addEventListener('hashchange', () => { if (!session) render(); });
// テスト用（ローカル通信モードのときだけ、受け取った本人用の情報を記録する）
if (NET === 'local') {
  window.__views = [];
  window.__pid = PID;
  window.__getView = () => view;
  window.__recordView = (v) => {
    window.__views.push(JSON.parse(JSON.stringify(v)));
    if (window.__views.length > 3000) window.__views.shift();
  };
}
boot();

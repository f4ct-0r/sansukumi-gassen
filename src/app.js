// 三手合戦：画面と通信のつなぎ込み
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

// ---------------- 効果音（Web Audio で作る） ----------------
let soundOn = !!store.get('sound', false);
let actx = null;
function tone(freq, start, dur, type = 'sine', vol = 0.12, endFreq = null) {
  const t0 = actx.currentTime + start;
  const o = actx.createOscillator();
  const g = actx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(actx.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}
function sfx(kind) {
  if (!soundOn) return;
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    switch (kind) {
      case 'click': tone(660, 0, 0.05, 'triangle', 0.08); break;
      case 'submit': tone(520, 0, 0.08, 'triangle'); tone(780, 0.08, 0.1, 'triangle'); break;
      case 'turn': tone(880, 0, 0.08); tone(880, 0.14, 0.08); break;
      case 'reveal': tone(240, 0, 0.35, 'sawtooth', 0.06, 900); break;
      case 'win': tone(523, 0, 0.12); tone(659, 0.12, 0.12); tone(784, 0.24, 0.25); break;
      case 'lose': tone(392, 0, 0.18, 'triangle'); tone(262, 0.18, 0.3, 'triangle'); break;
      case 'shrink': tone(500, 0, 0.3, 'square', 0.04, 160); break;
    }
  } catch { /* 音が出せない環境 */ }
}

// ---------------- 状態 ----------------
let session = null; // {kind, act(a), ...}
let view = null;
let viewAt = 0;
let banner = '';
let prevPhaseKey = '';
let animDone = new Set();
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
  const data = JSON.stringify({ app: 'sante-gassen', records: records() }, null, 2);
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const a = h('a', { href: url, download: 'sante-records.json' });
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
function unitBadge(u, opts = {}) {
  return h('span', { class: `u ${u}${opts.lg ? ' lg' : ''}${opts.haz ? ' haz' : ''}`, title: UNIT_NAME[u] }, UNIT_CHAR[u]);
}
const nameOf = (v, pid) => {
  const p = v.players.find((x) => x.pid === pid) || v.watchers.find((x) => x.pid === pid);
  return p ? p.name : '？';
};

function triangle(hazard) {
  const pos = { K: [60, 16], Y: [102, 88], S: [18, 88] };
  const col = { K: 'var(--K)', Y: 'var(--Y)', S: 'var(--S)' };
  const arrow = (from, to) => {
    const [x1, y1] = pos[from];
    const [x2, y2] = pos[to];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    return sv('line', { x1: x1 + ux * 18, y1: y1 + uy * 18, x2: x2 - ux * 20, y2: y2 - uy * 20, stroke: '#786d5f', 'stroke-width': 2, 'marker-end': 'url(#ah)' });
  };
  const node = (u) => sv('g', {},
    sv('circle', { cx: pos[u][0], cy: pos[u][1], r: 14, fill: col[u], stroke: hazard === u ? '#b7791f' : 'none', 'stroke-width': 4 }),
    sv('text', { x: pos[u][0], y: pos[u][1] + 5, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 'bold', fill: '#fff' }, UNIT_CHAR[u]));
  const svg = sv('svg', { width: 120, height: 106, viewBox: '0 0 120 106', role: 'img', 'aria-label': '相性：騎兵は弓兵に、弓兵は槍兵に、槍兵は騎兵に強い' },
    sv('defs', {}, sv('marker', { id: 'ah', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' },
      sv('path', { d: 'M0,0 L10,5 L0,10 z', fill: '#786d5f' }))),
    arrow('K', 'Y'), arrow('Y', 'S'), arrow('S', 'K'), node('K'), node('Y'), node('S'));
  return h('div', { class: 'tri' }, svg,
    h('div', { class: 'small muted' }, '矢印の先に強い', h('br'), '騎→弓→槍→騎', h('br'), '相性負けの隊は半分',
      hazard ? [h('br'), h('b', null, `障害：${UNIT_NAME[hazard]}はすべてに負ける`)] : null));
}

function cardView(card, v) {
  if (!card) return null;
  const c = CARDS[card.id];
  const holderPid = v.battle[card.holder];
  return h('div', { class: 'card' },
    h('div', { class: 'cn' }, c.name),
    h('div', { class: 'grow' },
      h('div', { class: 'small muted' }, `${nameOf(v, holderPid)}の札（この戦いだけ）`),
      h('div', { class: 'ce' }, c.short)));
}

function allocView(alloc, total, used = []) {
  const max = Math.max(1, total);
  return h('div', { class: 'alloc-view' }, UNITS.map((u) => {
    const n = alloc ? alloc[u] : null;
    return h('div', { class: 'r' + (used.includes(u) ? ' used' : '') },
      unitBadge(u),
      h('div', { class: 'bar' }, h('i', { class: u, style: `width:${n == null ? 0 : (100 * n) / max}%` })),
      h('div', { class: 'n' }, n == null ? '？' : String(n)));
  }));
}

// ---------------- 分け方の入力 ----------------
function makeEditor(o) {
  // o: {total, start, orig, limit, submitLabel, onSubmit(alloc|null, extra), skip, extras:[{key,label,options}] }
  let cur = { ...o.start };
  let src = 'S';
  let step = 10;
  const extra = {};
  const rows = {};
  const moved = (a) => (o.orig ? L.movedAmount(o.orig, a) : 0);
  const valid = (a) => UNITS.every((u) => a[u] >= 0) && (o.limit == null || moved(a) <= o.limit);

  function apply(u, delta) {
    const a = { ...cur };
    const order = [src, ...UNITS.filter((x) => x !== src)].filter((x) => x !== u);
    a[u] += delta;
    if (delta > 0) {
      let need = delta;
      for (const x of order) {
        const t = Math.min(need, a[x]);
        a[x] -= t;
        need -= t;
      }
      if (need > 0) return null;
    } else {
      a[order[0]] -= delta;
    }
    return a;
  }
  function change(u, target) {
    target = Math.max(0, Math.min(o.total, Math.round(target)));
    const delta = target - cur[u];
    if (delta) {
      const sign = Math.sign(delta);
      for (let d = Math.abs(delta); d > 0; d--) {
        const c = apply(u, sign * d);
        if (c && valid(c)) {
          cur = c;
          break;
        }
      }
    }
    update();
  }

  const budgetEl = h('span', { class: 'budget' });
  const hintEl = h('div', { class: 'small muted' });
  const srcChips = {};
  const stepChips = {};
  const extraChips = {};
  const submitBtn = h('button', { class: 'primary big', 'data-test': 'submit', on: { click: () => {
    if (o.extras && o.extras.some((x) => !extra[x.key])) return;
    sfx('submit');
    o.onSubmit({ ...cur }, { ...extra });
  } } }, o.submitLabel || '決定');

  const root = h('div', { class: 'panel editor', 'data-test': 'editor' },
    h('h2', null, o.title),
    o.limit != null ? h('div', null, '動かせる兵：残り ', budgetEl, ` / ${o.limit}`) : null,
    UNITS.map((u) => {
      const range = h('input', { type: 'range', min: 0, max: o.total, step: 1, class: u, 'aria-label': UNIT_NAME[u], 'data-test': 'range-' + u,
        on: { input: (e) => change(u, +e.target.value) } });
      const num = h('div', { class: 'n', 'data-test': 'num-' + u });
      const bar = h('i', { class: u });
      rows[u] = { range, num, bar };
      return h('div', { class: 'r' },
        unitBadge(u),
        h('div', null,
          h('div', { class: 'ctl' },
            h('button', { 'aria-label': UNIT_NAME[u] + 'を減らす', 'data-test': 'minus-' + u, on: { click: () => { sfx('click'); change(u, cur[u] - step); } } }, '−'),
            range,
            h('button', { 'aria-label': UNIT_NAME[u] + 'を増やす', 'data-test': 'plus-' + u, on: { click: () => { sfx('click'); change(u, cur[u] + step); } } }, '＋'),
            num),
          h('div', { class: 'bar' }, bar)));
    }),
    h('div', { class: 'row small' }, '増やした分を減らす隊：', UNITS.map((u) => {
      srcChips[u] = h('button', { class: 'chip', on: { click: () => { src = u; update(); } } }, UNIT_NAME[u]);
      return srcChips[u];
    })),
    hintEl,
    h('div', { class: 'row small' }, '刻み：', [1, 10, 50].map((n) => {
      stepChips[n] = h('button', { class: 'chip', on: { click: () => { step = n; update(); } } }, String(n));
      return stepChips[n];
    }),
    h('span', { class: 'grow' }),
    o.orig
      ? h('button', { class: 'chip', on: { click: () => { cur = { ...o.orig }; update(); } } }, '元に戻す')
      : h('button', { class: 'chip', 'data-test': 'even', on: { click: () => { cur = L.evenAlloc(o.total); update(); } } }, '均等')),
    (o.extras || []).map((x) => h('div', { class: 'row', style: 'margin-top:8px' },
      h('b', { class: 'small' }, x.label),
      UNITS.map((u) => {
        extraChips[x.key + u] = h('button', { class: 'chip', 'data-test': `${x.key}-${u}`, on: { click: () => { extra[x.key] = u; update(); } } }, UNIT_NAME[u]);
        return extraChips[x.key + u];
      }))),
    h('div', { style: 'margin-top:10px' }, submitBtn),
    o.skip ? h('div', { style: 'margin-top:6px' }, h('button', { class: 'big', 'data-test': 'skip', on: { click: () => { sfx('submit'); o.onSubmit(null, {}); } } }, '直さない')) : null);

  function update() {
    for (const u of UNITS) {
      rows[u].range.value = String(cur[u]);
      rows[u].num.textContent = String(cur[u]);
      rows[u].bar.style.width = `${(100 * cur[u]) / Math.max(1, o.total)}%`;
      srcChips[u].classList.toggle('on', src === u);
    }
    for (const n of [1, 10, 50]) stepChips[n].classList.toggle('on', step === n);
    for (const x of o.extras || []) for (const u of UNITS) extraChips[x.key + u].classList.toggle('on', extra[x.key] === u);
    if (o.limit != null) {
      const left = o.limit - moved(cur);
      budgetEl.textContent = String(left);
      budgetEl.classList.toggle('zero', left <= 0);
    }
    const alt = UNITS.filter((x) => x !== src);
    hintEl.textContent = `合計 ${L.sumAlloc(cur)} / ${o.total}（いつも同じ）。増やした分は${UNIT_NAME[src]}から減らします（${UNIT_NAME[src]}自身を増やすときは${UNIT_NAME[alt[0]]}から）。`;
    submitBtn.disabled = (o.extras || []).some((x) => !extra[x.key]);
  }
  update();
  return root;
}

// ---------------- 画面：ホーム ----------------
function topBar() {
  return h('header', { class: 'top' },
    h('h1', null, '三手合戦', h('small', null, '（仮称）')),
    h('button', { class: 'chip' + (soundOn ? ' on' : ''), 'data-test': 'sound', on: { click: () => {
      soundOn = !soundOn;
      store.set('sound', soundOn);
      if (soundOn) sfx('submit');
      render();
    } } }, soundOn ? '音：オン' : '音：オフ'));
}

function rulesBox() {
  return h('details', { class: 'panel' },
    h('summary', null, 'かんたんなルール'),
    h('ul', null,
      h('li', null, '全員が兵1000で始めます。手番の人が攻める相手を1人選び、2人で戦います。'),
      h('li', null, '兵を騎兵・弓兵・槍兵の3隊に分けます。分け方はお互いに公開され、その後1回だけ2割まで直せます（直した後は相手に見えません）。'),
      h('li', null, '3回戦。毎回まだ出していない隊を1つ同時に出します。騎→弓→槍→騎の相性で、負けた隊は半分。そのあと兵が多い方の勝ち。'),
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
    h('div', { class: 'score', 'data-test': 'score' }, sorted.map((p) => h('div', {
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
  switch (v.phase) {
    case 'lobby': return 'ロビー：参加者を待っています';
    case 'choose': return att === PID ? 'あなたの手番：攻める相手を選んでください' : `${nameOf(v, att)}が攻める相手を選んでいます`;
    case 'alloc':
      if (role === 'spec') return `${nA}と${nD}が分け方を決めています`;
      return b.mine.alloc ? '相手の分け方を待っています' : '兵を3隊に分けてください';
    case 'adjust':
      if (role === 'spec') return '分け方が公開されました。どちらが勝つか予想しよう';
      if (b.card && b.card.id === 'gunshi' && b.card.holder === role) return '軍師：相手が直すのを待っています';
      return b.mine.adjusted ? '相手の直しを待っています' : '分け方が公開されました。直すなら2割まで';
    case 'gunshi':
      if (b.card.holder === role) return '軍師：相手の最終的な分け方を見て直せます';
      return '軍師の後出しを待っています';
    case 'round': {
      const no = b.rounds.length + 1;
      if (role === 'spec') return `第${no}回戦：2人が隊を選んでいます`;
      return b.mine.pick ? `第${no}回戦：相手を待っています` : `第${no}回戦：出す隊を選んでください`;
    }
    case 'roundResult': return `第${b.rounds.length}回戦の結果`;
    case 'battleEnd': return b.result ? `${nameOf(v, b[b.result.winner])}の勝ち！ 兵${b.result.amount}を奪いました` : '';
    case 'gameEnd': return '試合終了';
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

function roundSlots(v) {
  const b = v.battle;
  const L0 = leftSide(b);
  const R0 = L0 === 'a' ? 'd' : 'a';
  const wins = { a: 0, d: 0 };
  // めくりの演出中は、最新の回の結果をまだ見せない
  const shown = v.phase === 'roundResult' ? b.rounds.slice(0, -1) : b.rounds;
  for (const r of shown) if (r.win) wins[r.win]++;
  return h('div', null,
    h('div', { class: 'row small' }, h('b', { class: 'grow' }, `${nameOf(v, b[L0])} ${wins[L0]}勝`), h('b', null, `${wins[R0]}勝 ${nameOf(v, b[R0])}`)),
    h('div', { class: 'rounds', 'data-test': 'rounds' }, [0, 1, 2].map((i) => {
      const r = shown[i];
      if (!r) return h('div', { class: 'slot muted' }, `第${i + 1}回戦`);
      const u = { a: r.ua, d: r.ud };
      const t = { a: r.aa, d: r.ad };
      const cls = r.win == null ? '' : r.win === L0 ? ' win-me' : ' win-op';
      return h('div', { class: 'slot' + cls },
        h('div', null, `第${i + 1}回戦`),
        h('div', { class: 'row', style: 'justify-content:center;gap:4px' }, unitBadge(u[L0]), h('span', { class: 'vs' }, 'vs'), unitBadge(u[R0])),
        h('div', null, `${t[L0]} − ${t[R0]}`),
        h('div', { class: 'res' }, r.win == null ? '引き分け' : `${nameOf(v, b[r.win])}`),
        r.notes.length ? h('div', { class: 'muted' }, r.notes.join('・')) : null);
    })));
}

function battleHeader(v) {
  const b = v.battle;
  const L0 = leftSide(b);
  const R0 = L0 === 'a' ? 'd' : 'a';
  const tot = (s) => (b.totals[s] !== b.base[s] ? `${b.totals[s]}（援軍+${b.totals[s] - b.base[s]}）` : String(b.totals[s]));
  return h('div', { class: 'panel' },
    h('div', { class: 'duel' },
      h('div', null, h('div', { class: 'small muted' }, L0 === 'a' ? '攻める' : '守る'), h('b', null, nameOf(v, b[L0])), h('div', { class: 'small' }, '兵 ' + tot(L0))),
      h('div', { class: 'vs' }, '⚔'),
      h('div', { style: 'text-align:right' }, h('div', { class: 'small muted' }, R0 === 'a' ? '攻める' : '守る'), h('b', null, nameOf(v, b[R0])), h('div', { class: 'small' }, '兵 ' + tot(R0)))),
    b.hazard ? h('div', { class: 'hazard', style: 'margin-top:8px', 'data-test': 'hazard' }, unitBadge(b.hazard, { haz: true }),
      h('div', null, h('b', null, `障害：${UNIT_NAME[b.hazard]}`), h('div', { class: 'small' },
        b.hazardBy === 'tenyomi' ? '天読みで選ばれました。この兵種の隊はどれにも負けます' : 'この戦いでは、この兵種の隊はどれにも負けます'))) : null,
    b.card && b.card.id === 'tenyomi' && v.phase === 'alloc' ? h('div', { class: 'small muted', style: 'margin-top:4px' }, '天読みの持ち主が障害を選びます（分け方の公開と同時に発表）') : null,
    b.card ? h('div', { style: 'margin-top:8px', 'data-test': 'card' }, cardView(b.card, v)) : null,
    h('div', { style: 'margin-top:8px' }, triangle(b.hazard)),
    b.rounds.length || v.phase === 'round' ? h('div', { style: 'margin-top:8px' }, roundSlots(v)) : null);
}

function duelAnim(v) {
  const b = v.battle;
  const r = b.rounds[b.rounds.length - 1];
  const L0 = leftSide(b);
  const R0 = L0 === 'a' ? 'd' : 'a';
  const key = `${v.code}:${v.turn.no}:${b.rounds.length}`;
  const first = !animDone.has(key);
  animDone.add(key);
  const max = Math.max(1, r.ta, r.td);
  const before = { a: r.ta, d: r.td };
  const after = { a: r.aa, d: r.ad };
  const unit = { a: r.ua, d: r.ud };
  const bars = {};
  const face = (s) => {
    bars[s] = h('i', { class: unit[s], style: `width:${(100 * (first ? before[s] : after[s])) / max}%` });
    return h('div', { class: 'flip' + (first ? '' : ' open') },
      h('div', { class: 'in' },
        h('div', { class: 'face back' }),
        h('div', { class: 'face front' },
          unitBadge(unit[s], { lg: true, haz: b.hazard === unit[s] }),
          h('div', { class: 'small' }, nameOf(v, b[s])),
          h('div', { class: 'num' }, before[s] === after[s] ? String(after[s]) : `${before[s]} → ${after[s]}`),
          h('div', { class: 'bar' }, bars[s]))));
  };
  const fl = face(L0);
  const fr = face(R0);
  const res = h('div', { class: 'center', style: 'margin-top:8px;font-weight:bold' + (first ? ';visibility:hidden' : '') },
    r.win == null ? 'この回は引き分け' : `${nameOf(v, b[r.win])}がこの回の勝ち`,
    r.notes.length ? h('div', { class: 'small muted' }, r.notes.join('・')) : null);
  if (first) {
    sfx('reveal');
    setTimeout(() => { fl.classList.add('open'); fr.classList.add('open'); }, 60);
    setTimeout(() => {
      bars.a.style.width = `${(100 * after.a) / max}%`;
      bars.d.style.width = `${(100 * after.d) / max}%`;
      if (before.a !== after.a || before.d !== after.d) sfx('shrink');
    }, 800);
    setTimeout(() => {
      res.style.visibility = 'visible';
      if (b.role !== 'spec' && r.win) sfx(r.win === b.role ? 'win' : 'lose');
    }, 1500);
  }
  return h('div', { class: 'panel', 'data-test': 'duel' },
    h('div', { class: 'duel' }, fl, h('div', { class: 'vs' }, 'VS'), fr), res);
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

function spectatorPanel(v) {
  const b = v.battle;
  if (b.role !== 'spec' || !b.full) return null;
  const L0 = 'a';
  const R0 = 'd';
  const one = (s) => {
    const fin = b.full.alloc[s];
    const orig = b.full.orig[s];
    const changed = orig && fin && UNITS.some((u) => orig[u] !== fin[u]);
    return h('div', null,
      h('b', { class: 'small' }, nameOf(v, b[s])),
      fin ? allocView(fin, b.totals[s], b.used[s]) : h('div', { class: 'muted small' }, '決めています…'),
      changed ? h('div', { class: 'small muted' }, `直す前：騎${orig.K} 弓${orig.Y} 槍${orig.S}`) : null,
      b.full.show[s] ? h('div', { class: 'small muted' }, `伏兵：${UNIT_NAME[b.full.show[s]]}だけ公開`) : null,
      b.card && b.card.id === 'tenyomi' && b.card.holder === s && b.full.tenyomi ? h('div', { class: 'small muted' }, `天読み：${UNIT_NAME[b.full.tenyomi]}`) : null);
  };
  const canPredict = v.phase === 'adjust' || v.phase === 'gunshi';
  return [
    h('div', { class: 'panel', 'data-test': 'spec' },
      h('h2', null, '観戦（分け方は全部見えます）'),
      h('div', { class: 'split' }, one(L0), one(R0)),
      h('div', { class: 'small muted', style: 'margin-top:4px' }, '観戦者には全部見えるので、通話で教えないのがマナーです。')),
    canPredict || b.myPred ? h('div', { class: 'panel' },
      h('h2', null, 'どちらが勝つ？'),
      h('div', { class: 'split' }, ['a', 'd'].map((s) => h('button', {
        class: 'big' + (b.myPred === s ? ' primary' : ''), 'data-test': 'predict-' + s, disabled: !canPredict,
        on: { click: () => { sfx('click'); session.act({ k: 'predict', pick: s }); } },
      }, `${nameOf(v, b[s])}`))),
      h('div', { class: 'small muted' }, canPredict ? '3回戦が始まるまで変えられます' : '予想を締め切りました', `（予想した人 ${b.predCount}人・あなたの的中 ${v.hits}回）`)) : null,
  ];
}

function fighterExtra(v) {
  const b = v.battle;
  if (b.role === 'spec') return null;
  const o = b.role === 'a' ? 'd' : 'a';
  const out = [];
  if (b.opp.final) {
    out.push(h('div', { class: 'panel', 'data-test': 'opp-final' }, h('h2', null, `軍師：${nameOf(v, b[o])}の最終的な分け方`), allocView(b.opp.final, b.totals[o], b.used[o])));
  } else if (b.opp.revealed) {
    out.push(h('div', { class: 'panel', 'data-test': 'opp-revealed' },
      h('h2', null, `${nameOf(v, b[o])}の分け方（直す前）`),
      allocView(b.opp.revealed, b.totals[o], b.used[o]),
      UNITS.some((u) => b.opp.revealed[u] == null) ? h('div', { class: 'small muted' }, '伏兵：1隊だけ公開されています') : null,
      h('div', { class: 'small muted' }, '相手が直していても、直した後は見えません。')));
  }
  if (b.mine.alloc && ['round', 'roundResult', 'battleEnd', 'adjust', 'gunshi'].includes(v.phase) && !(v.phase === 'adjust' && !b.mine.adjusted)) {
    out.push(h('div', { class: 'panel' }, h('h2', null, 'あなたの分け方'), allocView(b.mine.alloc, b.totals[b.role], b.used[b.role])));
  }
  return out;
}

function editorFor(v) {
  const b = v.battle;
  if (!b || b.role === 'spec') return { key: 'none', node: null };
  const side = b.role;
  const total = b.totals[side];
  const lim = b.adjLimit[side];
  const isGunshi = b.card && b.card.id === 'gunshi' && b.card.holder === side;
  const base = `${v.code}:${v.turn.no}:${v.phase}`;
  if (v.phase === 'alloc') {
    if (b.mine.alloc) return { key: base + ':done', node: h('div', { class: 'panel muted center' }, '分け方を送りました。相手を待っています') };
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
  if (v.phase === 'adjust') {
    if (isGunshi) return { key: base + ':g', node: h('div', { class: 'panel muted center' }, '軍師：相手が直した後に、あなたが直せます') };
    if (b.mine.adjusted) return { key: base + ':done', node: h('div', { class: 'panel muted center' }, '直しを送りました。相手を待っています') };
    return {
      key: base,
      node: makeEditor({
        title: '分け方を直す（1回だけ・2割まで）', total, start: b.mine.orig, orig: b.mine.orig, limit: lim, skip: true, submitLabel: 'この分け方で決定',
        onSubmit: (alloc) => session.act({ k: 'adjust', alloc }),
      }),
    };
  }
  if (v.phase === 'gunshi') {
    if (!isGunshi) return { key: base + ':w', node: null };
    return {
      key: base,
      node: makeEditor({
        title: '軍師の後出し（2割まで）', total, start: b.mine.orig, orig: b.mine.orig, limit: lim, skip: true, submitLabel: 'この分け方で決定',
        onSubmit: (alloc) => session.act({ k: 'adjust', alloc }),
      }),
    };
  }
  if (v.phase === 'round') {
    const key = `${base}:${b.rounds.length}:${b.mine.pick || ''}`;
    if (b.mine.pick) return { key, node: h('div', { class: 'panel center' }, unitBadge(b.mine.pick, { lg: true }), h('div', null, `${UNIT_NAME[b.mine.pick]}を出しました。相手を待っています`)) };
    return {
      key,
      node: h('div', { class: 'panel', 'data-test': 'picker' },
        h('h2', null, `第${b.rounds.length + 1}回戦：出す隊`),
        h('div', { class: 'picks' }, UNITS.map((u) => {
          const used = b.used[side].includes(u);
          return h('button', { disabled: used, 'data-test': 'pick-' + u, on: { click: () => { sfx('submit'); session.act({ k: 'pick', unit: u }); } } },
            unitBadge(u, { lg: true, haz: b.hazard === u }), h('b', null, UNIT_NAME[u]), h('span', null, used ? '出した' : String(b.mine.alloc[u])));
        }))),
    };
  }
  return { key: 'none', node: null };
}

function battleEndPanel(v) {
  const b = v.battle;
  if (!b.result) return null;
  const winSide = b.result.winner;
  const mine = b.role !== 'spec' ? (winSide === b.role ? 'win' : 'lose') : null;
  const predHit = b.result.correct.includes(PID);
  return h('div', { class: 'panel center', 'data-test': 'battle-result' },
    h('div', { class: mine || '' }, mine === 'win' ? 'あなたの勝ち！' : mine === 'lose' ? 'あなたの負け…' : `${nameOf(v, b[winSide])}の勝ち`),
    h('div', null, `${nameOf(v, b[winSide])}が${nameOf(v, b[winSide === 'a' ? 'd' : 'a'])}から兵${b.result.amount}を奪いました`),
    b.myPred ? h('div', { class: 'small' }, predHit ? '予想的中！' : '予想ははずれ') : null);
}

function logPanel(v) {
  if (!v.log.length) return null;
  return h('div', { class: 'panel' }, h('h2', null, 'これまでの戦い'),
    h('div', { class: 'log' }, v.log.map((e) => h('div', null,
      `${nameOf(v, e.a)} → ${nameOf(v, e.d)}：${nameOf(v, e.winner)}の勝ち（${e.amount}）`))));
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
  // 段階が変わったときの効果音
  const pk = `${v.phase}:${v.turn ? v.turn.no : 0}:${v.battle ? v.battle.rounds.length : 0}`;
  if (pk !== prevPhaseKey) {
    if (v.phase === 'choose' && v.turn.attacker === PID) sfx('turn');
    if (v.battle && ['alloc', 'adjust'].includes(v.phase) && v.battle.role !== 'spec') sfx('turn');
    prevPhaseKey = pk;
  }
  clear(roomEls.status);
  add(roomEls.status, [h('span', { class: 'msg', 'data-test': 'status' }, statusText(v)), timerEl]);
  updateTimer();
  clear(roomEls.score);
  add(roomEls.score, scoreboard(v));
  clear(roomEls.info);
  clear(roomEls.extra);
  clear(roomEls.foot);
  if (v.phase === 'lobby') {
    add(roomEls.info, lobbyPanel(v));
  } else if (v.phase === 'gameEnd') {
    add(roomEls.info, resultPanel(v));
    add(roomEls.foot, [logPanel(v), recordsPanel()]);
  } else if (v.phase === 'choose') {
    add(roomEls.info, choosePanel(v));
    add(roomEls.foot, [h('div', { class: 'panel' }, triangle(null)), logPanel(v)]);
  } else if (v.battle) {
    if (v.phase === 'roundResult') add(roomEls.info, duelAnim(v));
    if (v.phase === 'battleEnd') add(roomEls.info, battleEndPanel(v));
    add(roomEls.info, battleHeader(v));
    add(roomEls.extra, [fighterExtra(v), spectatorPanel(v)]);
    add(roomEls.foot, logPanel(v));
  }
  const ed = editorFor(v);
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

// 通信層（差し替え可能）。どちらも同じ形：
//   createNet({code, onMsg(peerId, data), onJoin(peerId), onLeave(peerId)}) → {send(data, peerId|null), close()}
// 本番：Trystero（Nostr の公開リレーで相手を見つけ、WebRTC で直接つながる）
// テスト：BroadcastChannel（同じブラウザのタブ同士）
import { joinRoom } from 'trystero';

export const APP_ID = 'sante-gassen.v1';

export function createNet(mode, opts) {
  return mode === 'local' ? createLocalNet(opts) : createTrysteroNet(opts);
}

function rid() {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function createLocalNet({ code, onMsg, onJoin, onLeave }) {
  const self = rid();
  const ch = new BroadcastChannel('sante-local-' + code);
  const known = new Set();
  ch.onmessage = (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || m.f === self) return;
    if (m.to && m.to !== self) return;
    if (m.sys === 'hello') {
      if (!known.has(m.f)) { known.add(m.f); onJoin(m.f); }
      ch.postMessage({ sys: 'hi', f: self, to: m.f });
      return;
    }
    if (m.sys === 'hi') {
      if (!known.has(m.f)) { known.add(m.f); onJoin(m.f); }
      return;
    }
    if (m.sys === 'bye') {
      known.delete(m.f);
      onLeave(m.f);
      return;
    }
    if (!known.has(m.f)) { known.add(m.f); onJoin(m.f); }
    onMsg(m.f, m.d);
  };
  const bye = () => { try { ch.postMessage({ sys: 'bye', f: self }); } catch { /* 閉じた後 */ } };
  addEventListener('pagehide', bye);
  ch.postMessage({ sys: 'hello', f: self });
  return {
    selfId: self,
    send(data, to = null) {
      ch.postMessage({ f: self, to, d: data });
    },
    close() {
      bye();
      removeEventListener('pagehide', bye);
      ch.close();
    },
  };
}

export function createTrysteroNet({ code, onMsg, onJoin, onLeave, onError }) {
  // 部屋コードを password にして、相手探しのやり取りも暗号化する
  const room = joinRoom({ appId: APP_ID, password: code, identity: 'none' }, code);
  const action = room.makeAction('m');
  action.onMessage((data, ctx) => onMsg(ctx.peerId, data));
  room.onPeerJoin((ctx) => onJoin(ctx.peerId));
  room.onPeerLeave((ctx) => onLeave(ctx.peerId));
  if (onError) room.onError((e) => onError(e));
  return {
    selfId: null,
    send(data, to = null) {
      action.send(data, to ? { target: to } : undefined).catch(() => {});
    },
    close() {
      room.leave().catch(() => {});
    },
  };
}

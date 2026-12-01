/**
 * nippo-util.js - 日報アプリ（携帯用ページ）の共通の小道具
 *
 * NpUtil  = 日付・数字・文字の整形
 * NpStore = この携帯（ブラウザ）の置き場。まだ送っていない入力を残すのに使う
 *
 * 統合管理ツール本体の Util（js/util.js）には依存しない（このページは js/sync.js・sync/auth.js・config.js だけを借りる）。
 */
const NpUtil = {
  WD: ['日', '月', '火', '水', '木', '金', '土'],

  pad(n) { return String(n).padStart(2, '0'); },

  /** Date → 'yyyy-mm-dd'（携帯の時計の日付） */
  iso(d) { return d.getFullYear() + '-' + this.pad(d.getMonth() + 1) + '-' + this.pad(d.getDate()); },

  /** 'yyyy-mm-dd' → Date（その日の 0 時） */
  parse(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  },

  isDate(s) { return !!this.parse(s); },

  addDays(s, n) {
    const d = this.parse(s);
    d.setDate(d.getDate() + n);
    return this.iso(d);
  },

  /** '12月1日（火）' */
  jpDate(s) {
    const d = this.parse(s);
    return d ? (d.getMonth() + 1) + '月' + d.getDate() + '日（' + this.WD[d.getDay()] + '）' : '';
  },

  /** '12/1' */
  md(s) {
    const d = this.parse(s);
    return d ? (d.getMonth() + 1) + '/' + d.getDate() : '';
  },

  /** 時刻（ミリ秒）→ '17:42' */
  hm(ts) {
    const d = new Date(ts);
    return this.pad(d.getHours()) + ':' + this.pad(d.getMinutes());
  },

  /** 時刻（ミリ秒）→ '12/1 17:42' */
  mdhm(ts) {
    const d = new Date(ts);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + this.hm(ts);
  },

  /** 人数・台数の表示（1 → '1'／0.5 → '0.5'） */
  num(n) {
    const v = Math.round((Number(n) || 0) * 10) / 10;
    return String(v);
  },

  /** 0.5 刻みか */
  isHalfStep(n) { return Math.abs(n * 2 - Math.round(n * 2)) < 1e-9; },

  /** 打たれた数字を読む（全角の数字・小数点も受ける）。読めなければ null */
  readNumber(text) {
    const s = String(text == null ? '' : text).normalize('NFKC').replace(/[,\s]/g, '');
    if (s === '') return 0;
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
  },

  blank(s) { return s == null || String(s).trim() === ''; },

  esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  /** 探すときの文字のそろえ方（全角・半角、大文字・小文字、空白を無視） */
  norm(s) { return String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/\s+/g, ''); },

  /** 送り直しても二重に受け付けないための番号（アプリが振る） */
  uid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'np-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  },

  wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); },

  /** 深い写し（下書きを置き場へ入れる・戻すとき） */
  clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); },
};

const NpStore = {
  PRE: 'np1.',

  /** temp=true はこのタブを閉じるまで（見立ての応答で動かしている間の置き場）。false はこの携帯に残す */
  _area(temp) {
    try { return temp ? window.sessionStorage : window.localStorage; } catch (e) { return null; }
  },

  get(key, temp) {
    const a = this._area(temp);
    if (!a) return null;
    try {
      const v = a.getItem(this.PRE + key);
      return v == null ? null : JSON.parse(v);
    } catch (e) { return null; }
  },

  /** 入れられたら true（容量切れ・シークレットモードなどで入らなければ false） */
  set(key, val, temp) {
    const a = this._area(temp);
    if (!a) return false;
    try { a.setItem(this.PRE + key, JSON.stringify(val)); return true; } catch (e) { return false; }
  },

  del(key, temp) {
    const a = this._area(temp);
    if (!a) return;
    try { a.removeItem(this.PRE + key); } catch (e) { /* 置き場が使えないときは何もしない */ }
  },

  /** 頭が同じ鍵をまとめて消す */
  delByPrefix(prefix, temp) {
    const a = this._area(temp);
    if (!a) return;
    try {
      const hit = [];
      for (let i = 0; i < a.length; i += 1) {
        const k = a.key(i);
        if (k && k.indexOf(this.PRE + prefix) === 0) hit.push(k);
      }
      hit.forEach((k) => a.removeItem(k));
    } catch (e) { /* 置き場が使えないときは何もしない */ }
  },
};

/**
 * まだ送っていない入力の置き場（人ごと）。
 * 見立ての応答で動かしている間は、見立てのデータと同じくタブを閉じるまで。受け口につないだあとは、この携帯に残す。
 */
const NpKeep = {
  temp() { return NpApi.isMitate(); },
  key(kind, id) { return 'keep.' + kind + '.' + (NpApp.user ? NpApp.user.id : 'x') + '.' + id; },
  get(kind, id) { return NpStore.get(this.key(kind, id), this.temp()); },
  set(kind, id, val) { return NpStore.set(this.key(kind, id), val, this.temp()); },
  del(kind, id) { NpStore.del(this.key(kind, id), this.temp()); },
  clearAll() { NpStore.delByPrefix('keep.', this.temp()); },
};

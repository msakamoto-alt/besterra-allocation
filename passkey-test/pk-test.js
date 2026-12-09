/*
  パスキーの実機の試し（試し専用のページ）
  ・統合管理ツールの本番の画面からは読み込まない。本番のデータにも触れない。
  ・つなぐ先（プロジェクトの名前と公開の鍵）は、このファイルにも HTML にも書かない。URL の「#」の後ろで受け取る。
  ・受け付けるのは、試し用のプロジェクト 1 つだけ（名前は書かず、SHA-256 の値で照らす）。秘密の鍵は受け付けない。
  ・残すのは、結果の印だけ。鍵・トークン・パスワードは、画面にも記録にも残さない。
  ・試しが済んだら、このフォルダごと消す。
*/
(function () {
  'use strict';

  var ALLOWED_HOST_SHA256 = '2cd2e77f8698db45a62682ab06861117562b5363dd27a5ea98bb14d7351989ad';
  var DEFAULT_EMAIL = 'passkey-test-phone@example.com';
  var SESSION_KEY = 'pk-phone-test';
  var CFG_KEY = 'pk-phone-test-config';
  var LOG_KEY = 'pk-phone-test-log';
  var TIMEOUT_MS = 120000;
  var PAGE_VER = '2';   // 12/09 に直した版（端末の印を 2 通りで読む）
  // 端末・ブラウザの「できること」のうち、見るのはこの 5 つ（短い名前で残す）
  var CAP_KEYS = {
    passkeyPlatformAuthenticator: 'ppa', userVerifyingPlatformAuthenticator: 'uvpa',
    hybridTransport: 'hybrid', conditionalGet: 'cget', conditionalCreate: 'ccreate'
  };

  var standalone = (window.navigator.standalone === true) ||
    !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  var MODE = standalone ? 's' : 'b';
  var MODE_LABEL = standalone ? 'ホーム画面から開いています' : 'ブラウザで開いています';

  var S = { cfg: null, sb: null, log: [], obs: {}, memo: '', probe: {}, persist: true };
  var NET = [];
  var CRED = { reg: null, login: null };   // navigator.credentials を包んで読んだ印
  var SENT = { reg: null, login: null };   // サーバーへ送る中身から読んだ印

  function $(id) { return document.getElementById(id); }
  function show(id, on) { var e = $(id); if (e) e.hidden = !on; }
  function text(id, s) { var e = $(id); if (e) e.textContent = s; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function clock(d) { d = d || new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
  function stamp() { var d = new Date(); return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + clock(d); }
  function hex(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += ('0' + bytes[i].toString(16)).slice(-2); return s; }

  // ---- 端末の認証器が返した印を読む（supabase-js が呼ぶ navigator.credentials を包む。中身は変えない）
  function flagsOf(b) {
    var names = [];
    if (b & 0x01) names.push('UP');   // 端末に触った
    if (b & 0x04) names.push('UV');   // 本人確認（顔・指紋・パスコード）をした
    if (b & 0x08) names.push('BE');   // ほかの端末へ写せる型の鍵
    if (b & 0x10) names.push('BS');   // いま、写しがある
    if (b & 0x40) names.push('AT');
    if (b & 0x80) names.push('ED');
    return names.join(',');
  }
  function aaguidOf(ad) {
    if (!(ad[32] & 0x40) || ad.length < 53) return null;
    var h = hex(ad.subarray(37, 53));
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function readAuthData(ad, o) {
    if (!ad || ad.length <= 32) return;
    o.f = flagsOf(ad[32]);
    var a = aaguidOf(ad);
    if (a) o.aaguid = a;
  }
  function noteCredential(kind, cred) {
    var o = {}, bad = [], r = null, ad = null;
    function step(tag, fn) { try { fn(); } catch (e) { bad.push(tag + ':' + ((e && e.name) || 'Error')); } }
    step('att', function () { if (cred.authenticatorAttachment) o.att = cred.authenticatorAttachment; });
    step('res', function () { r = cred.response; });
    if (r && kind === 'reg') {
      step('tr', function () { if (r.getTransports) o.tr = (r.getTransports() || []).join(','); });
      step('ad', function () { if (r.getAuthenticatorData) ad = new Uint8Array(r.getAuthenticatorData()); });
    } else if (r) {
      step('ad', function () { if (r.authenticatorData) ad = new Uint8Array(r.authenticatorData); });
    }
    step('f', function () { readAuthData(ad, o); });
    if (bad.length) o.herr = bad.join(',');
    CRED[kind] = o;
  }
  // ---- もう 1 つの読み方：登録・ログインの確かめとしてサーバーへ送る中身から、同じ印を読む
  //      （読むのは、認証器の型・伝わり方・印の 1 バイト・AAGUID だけ。鍵・署名・ID は読まない。残さない）
  function b64uBytes(s) {
    s = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function authDataIn(att) {
    // 登録の証明（CBOR）の中の「authData」という名前の、すぐ後ろのバイト列
    var key = [0x68, 0x61, 0x75, 0x74, 0x68, 0x44, 0x61, 0x74, 0x61];
    for (var i = 0; i + key.length + 3 < att.length; i++) {
      var hit = true;
      for (var j = 0; j < key.length; j++) if (att[i + j] !== key[j]) { hit = false; break; }
      if (!hit) continue;
      var p = i + key.length, h = att[p];
      if (h >= 0x40 && h <= 0x57) return att.subarray(p + 1, p + 1 + (h - 0x40));
      if (h === 0x58) return att.subarray(p + 2, p + 2 + att[p + 1]);
      if (h === 0x59) return att.subarray(p + 3, p + 3 + ((att[p + 1] << 8) | att[p + 2]));
    }
    return null;
  }
  function noteBody(kind, body) {
    var o = {};
    try {
      var c = (JSON.parse(String(body)) || {}).credential || {}, r = c.response || {}, ad = null;
      if (c.authenticatorAttachment) o.att = String(c.authenticatorAttachment);
      if (r.transports && r.transports.join) o.tr = r.transports.join(',');
      if (r.authenticatorData) ad = b64uBytes(r.authenticatorData);
      else if (r.attestationObject) ad = authDataIn(b64uBytes(r.attestationObject));
      readAuthData(ad, o);
    } catch (e) {
      o.berr = (e && e.name) || 'Error';
    }
    SENT[kind] = o;
  }
  // 2 通りの読み方をまとめる。src＝h（包み）・b（送る中身）・hb（両方）・x（どちらも読めず）。食い違えば f2 に残す。
  function credInfo(kind) {
    var h = CRED[kind], s = SENT[kind];
    var o = Object.assign({}, s || {}, h || {});
    o.src = ((h && h.f) ? 'h' : '') + ((s && s.f) ? 'b' : '');
    if (!o.src) o.src = 'x';
    if (h && s && h.f && s.f && h.f !== s.f) o.f2 = s.f;
    o.hook = hookInfo();
    return o;
  }
  // navigator.credentials の呼び出しを包む（中身は変えない）。包み方は 2 通り：
  //  (1) 型の元（CredentialsContainer.prototype）を包む。
  //  (2) だめなら、navigator.credentials そのものを包み、その物を持ち続ける
  //      （持っていないと、ブラウザがその物を作り直して、包みが外れることがある）。
  var HOOK = { mode: 'none', calls: 0, keep: null };
  function wrapCall(orig, kind) {
    return function (opt) {
      HOOK.calls++;
      return orig.call(this || navigator.credentials, opt).then(function (c) {
        try { if (c) noteCredential(kind, c); } catch (e) { /* 印を読めなくても、結果はそのまま返す */ }
        return c;
      });
    };
  }
  function hookProto() {
    try {
      var P = window.CredentialsContainer && window.CredentialsContainer.prototype;
      if (!P || typeof P.create !== 'function' || typeof P.get !== 'function') return;
      var c0 = P.create, g0 = P.get;
      P.create = wrapCall(c0, 'reg');
      P.get = wrapCall(g0, 'login');
      if (P.create !== c0 && P.get !== g0) HOOK.mode = 'proto';
    } catch (e) { /* 次の手（そのものを包む）へ */ }
  }
  function hookInstance() {
    try {
      var cc = navigator.credentials;
      if (!cc) return;
      HOOK.keep = cc;
      if (HOOK.mode === 'proto' || cc.__pkWrapped) return;
      var c0 = cc.create, g0 = cc.get;
      cc.create = wrapCall(c0, 'reg');
      cc.get = wrapCall(g0, 'login');
      if (cc.create !== c0) HOOK.mode = 'inst';
      cc.__pkWrapped = true;
    } catch (e) { /* 包めないブラウザでは、印を読まずに進める */ }
  }
  function hookInfo() { return HOOK.mode + ':' + HOOK.calls; }
  hookProto();
  hookInstance();

  // ---- 通信の記録（行き先と HTTP の番号だけ。鍵・トークンは残さない）
  //      中身を読むのは、パスキーの確かめの 2 つの呼び出しだけ（端末の印を読むため。上の noteBody）
  var nativeFetch = window.fetch.bind(window);
  function loggedFetch(input, init) {
    var url = (typeof input === 'string') ? input : ((input && input.url) || String(input));
    var method = (init && init.method) || (input && input.method) || 'GET';
    var rec = { m: String(method).toUpperCase(), p: '（読めない行き先）', s: null };
    try {
      var u = new URL(url, location.href);
      rec.p = u.pathname + (u.searchParams.has('grant_type') ? '?grant_type=' + u.searchParams.get('grant_type') : '');
      if (u.pathname.indexOf('/passkeys/registration/verify') >= 0) noteBody('reg', init && init.body);
      else if (u.pathname.indexOf('/passkeys/authentication/verify') >= 0) noteBody('login', init && init.body);
    } catch (e) { /* 行き先を読めないときは、そのまま */ }
    NET.push(rec);
    return nativeFetch(input, init).then(
      function (res) { rec.s = res.status; return res; },
      function (err) { rec.s = '通信の失敗'; throw err; });
  }

  // ---- つなぐ先の設定（URL の「#」の後ろ。r＝プロジェクトの名前、k＝公開の鍵、e＝試しのメール）
  function sha256Hex(s) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)).then(function (buf) { return hex(new Uint8Array(buf)); });
  }
  function jwtPayload(token) {
    try {
      var p = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      while (p.length % 4) p += '=';
      var bin = atob(p), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch (e) { return null; }
  }
  async function readConfig(raw) {
    var p = new URLSearchParams(String(raw || '').trim().replace(/^#/, ''));
    var ref = (p.get('r') || '').trim(), key = (p.get('k') || '').trim(), email = (p.get('e') || '').trim();
    if (!ref && !key) return { error: 'つなぐ先の設定がありません。' };
    if (!/^[a-z0-9]{20}$/.test(ref)) return { error: 'プロジェクトの名前の形が違います。' };
    if (/^sb_secret_/.test(key)) return { error: '秘密の鍵は、このページに入れないでください。' };
    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
      var c = jwtPayload(key);
      if (!c || c.role !== 'anon') return { error: '公開の鍵ではありません。' };
    }
    var host = ref + '.supabase.co';
    if (!window.crypto || !crypto.subtle) return { error: 'このブラウザでは、つなぐ先を確かめられません。' };
    if ((await sha256Hex(host)) !== ALLOWED_HOST_SHA256) return { error: 'このページは、試し用のプロジェクトでだけ動きます。' };
    return {
      url: 'https://' + host, key: key, email: email || DEFAULT_EMAIL,
      raw: 'r=' + ref + '&k=' + key + (email ? '&e=' + encodeURIComponent(email) : '')
    };
  }
  async function applyConfig(raw) {
    S.cfg = null; S.sb = null;
    if (!window.supabase || !window.supabase.createClient) {
      text('cfg-status', '部品（supabase-js）を読めませんでした。通信の失敗か、改ざんの検知で止まっています。');
      show('cfg-paste', false); show('cfg-ok', false);
      return;
    }
    var cfg = await readConfig(raw);
    if (cfg.error) {
      text('cfg-status', cfg.error);
      show('cfg-paste', true); show('cfg-ok', false);
      await refreshState();
      return;
    }
    S.cfg = cfg;
    S.sb = window.supabase.createClient(cfg.url, cfg.key, {
      auth: { storageKey: SESSION_KEY, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: loggedFetch }
    });
    try { localStorage.setItem(CFG_KEY, cfg.raw); } catch (e) { /* 残せなくても進める */ }
    $('email').value = cfg.email;
    text('cfg-status', 'つなぐ先：試し用のプロジェクト（確かめました）');
    show('cfg-paste', false); show('cfg-ok', true);
    await refreshState();
  }

  // ---- セッションの印（トークンそのものは出さない）
  async function claims() {
    var res = await S.sb.auth.getSession();
    var s = res.data && res.data.session;
    if (!s) return null;
    var c = jwtPayload(s.access_token) || {};
    return { aal: c.aal || '', amr: (c.amr || []).map(function (a) { return a.method; }).join(',') };
  }
  async function refreshState() {
    var s = 'つなぐ先の設定がありません';
    if (S.sb) {
      try {
        var c = await claims();
        s = c ? ('ログイン中（入った方法の印：' + (c.amr || 'なし') + '／強さの印：' + (c.aal || 'なし') + '）') : 'ログインしていません';
      } catch (e) { s = '読めませんでした'; }
    }
    text('state', s);
  }

  // ---- 記録
  var STEP_LABEL = {
    'pwd-login': 'パスワードでログイン', 'register': 'パスキーを登録', 'logout': 'ログアウト',
    'passkey-login': 'パスキーでログイン', 'cleanup': '片付け（サーバーのパスキーを消す）', 'obs': '見えたもの'
  };
  var OBS_LABEL = {
    reg: '登録のときに出た確認', login: 'ログインのときに出た確認', fail: 'わざと失敗させたとき',
    face: '顔（Face ID）', touch: '指紋（Touch ID）', passcode: '端末のパスコード', none: '何も出なかった', other: 'そのほか',
    'to-passcode': 'パスコードの入力に切り替わった', retry: 'やり直しになった・止まった', skip: '試していない'
  };
  function infoText(i) {
    if (!i) return '';
    var parts = [];
    ['att', 'tr', 'f', 'f2', 'aaguid', 'aal', 'amr', 'deleted', 'hook', 'src', 'herr', 'berr'].forEach(function (k) {
      if (i[k] != null && i[k] !== '') parts.push(k + '=' + i[k]);
    });
    if (i.key) parts.push((OBS_LABEL[i.key] || i.key) + '＝' + (OBS_LABEL[i.v] || i.v));
    if (i.name || i.message) parts.push((i.name || 'Error') + ': ' + (i.message || ''));
    if (i.code) parts.push('code=' + i.code);
    if (i.status != null) parts.push('status=' + i.status);
    if (i.net && i.net.length) parts.push('通信 ' + i.net.map(function (n) { return n.m + ' ' + n.p + ' ' + n.s; }).join(' → '));
    return parts.join(' ／ ');
  }
  function lineOf(r) {
    return '[' + r.at + '] ' + (r.ok ? '○ ' : '× ') + (STEP_LABEL[r.step] || r.step) + (r.info ? '　' + infoText(r.info) : '');
  }
  function probeText() {
    var p = S.probe || {};
    var caps = p.caps ? Object.keys(p.caps).map(function (k) { return k + (p.caps[k] ? '○' : '×'); }).join(' ') : '';
    return 'パスキーの仕組み＝' + (p.webauthn ? 'あり' : 'なし') +
      '／端末の認証器（本人確認つき）＝' + (p.uvpa === true ? 'あり' : p.uvpa === false ? 'なし' : '分からない') +
      (caps ? '／できること＝' + caps : '');
  }
  function obsText() {
    var keys = Object.keys(S.obs);
    if (!keys.length) return '（まだ選んでいません）';
    return keys.map(function (k) { return (OBS_LABEL[k] || k) + '＝' + (OBS_LABEL[S.obs[k]] || S.obs[k]); }).join('／');
  }
  function resultText() {
    return [
      'パスキーの実機の試し（結果）',
      '版: ' + PAGE_VER,
      '開き方: ' + MODE_LABEL,
      '端末・ブラウザ: ' + navigator.userAgent,
      '対応: ' + probeText(),
      '見えたもの: ' + obsText(),
      'メモ: ' + (S.memo || '（なし）'),
      '--- 記録 ---'
    ].concat(S.log.map(lineOf)).join('\n');
  }
  function persist() {
    if (!S.persist) return;
    try { localStorage.setItem(LOG_KEY, JSON.stringify({ log: S.log.slice(-60), obs: S.obs, memo: S.memo })); } catch (e) { /* 残せなくても進める */ }
  }
  function loadLocal() {
    try {
      var o = JSON.parse(localStorage.getItem(LOG_KEY) || 'null');
      if (o) { S.log = o.log || []; S.obs = o.obs || {}; S.memo = o.memo || ''; }
    } catch (e) { /* こわれていたら、空から始める */ }
  }
  function render() {
    text('log', S.log.length ? S.log.map(lineOf).join('\n') : '（まだ何もしていません）');
    text('probe', probeText());
    var chips = document.querySelectorAll('.chip');
    for (var i = 0; i < chips.length; i++) {
      var k = chips[i].parentNode.getAttribute('data-obs');
      chips[i].classList.toggle('on', S.obs[k] === chips[i].getAttribute('data-v'));
    }
  }
  function note(step, ok, info) {
    var rec = { at: stamp(), step: step, ok: !!ok, info: info || null };
    S.log.push(rec);
    persist();
    render();
    return rec;
  }

  // ---- 結果の印を、試し用のユーザーの記録にも残す（小さくまとめる。鍵・トークン・パスワードは入れない）
  function lastOf(step, ok) {
    for (var i = S.log.length - 1; i >= 0; i--) if (S.log[i].step === step && S.log[i].ok === ok) return S.log[i];
    return null;
  }
  function brief(rec) {
    if (!rec) return null;
    var i = rec.info || {}, o = { at: rec.at };
    ['att', 'tr', 'f', 'f2', 'aaguid', 'aal', 'amr', 'name', 'code', 'status', 'deleted', 'hook', 'src', 'herr', 'berr'].forEach(function (k) {
      if (i[k] != null && i[k] !== '') o[k] = String(i[k]).slice(0, 48);
    });
    if (i.message) o.msg = String(i.message).slice(0, 70);
    return o;
  }
  function summary() {
    var p = S.probe || {};
    var o = {
      v: 1, pv: PAGE_VER, m: MODE, t: stamp(), n: S.log.length, ua: navigator.userAgent.slice(0, 130),
      pr: { w: p.webauthn ? 1 : 0, u: p.uvpa === true ? 1 : p.uvpa === false ? 0 : null, c: p.caps || null },
      obs: S.obs
    };
    var map = { pwd: 'pwd-login', reg: 'register', login: 'passkey-login', clean: 'cleanup' };
    Object.keys(map).forEach(function (k) {
      var ok = brief(lastOf(map[k], true)), ng = brief(lastOf(map[k], false));
      if (ok) o[k] = ok;
      if (ng) o[k + '_ng'] = ng;
    });
    if (S.memo) o.memo = S.memo.slice(0, 160);
    return o;
  }
  async function save() {
    if (!S.sb) return;
    try {
      var res = await S.sb.auth.getSession();
      if (!(res.data && res.data.session)) {
        text('saved', 'ログインしていないので、サーバーには保存していません（この画面には残っています）。');
        return;
      }
      var data = {};
      data['pk_' + MODE] = summary();
      var up = await S.sb.auth.updateUser({ data: data });
      if (up.error) throw up.error;
      text('saved', '結果の印を、試し用のユーザーの記録に保存しました（' + clock() + '）。');
    } catch (e) {
      text('saved', 'サーバーには保存できませんでした（この画面には残っています）。');
    }
  }

  // ---- 操作
  function unwrap(res) { if (res && res.error) throw res.error; return res ? res.data : null; }
  function passkeyOptions() { return (window.AbortSignal && AbortSignal.timeout) ? { options: { signal: AbortSignal.timeout(TIMEOUT_MS) } } : {}; }
  function errInfo(e) {
    var o = { name: (e && e.name) || 'Error', message: String((e && e.message) || e).slice(0, 160) };
    if (e && e.code) o.code = String(e.code);
    if (e && typeof e.status === 'number') o.status = e.status;
    return o;
  }
  var actions = {
    'pwd-login': async function () {
      var email = $('email').value.trim(), pw = $('password').value;
      if (!email || !pw) throw new Error('メールとパスワードを入れてください');
      unwrap(await S.sb.auth.signInWithPassword({ email: email, password: pw }));
      $('password').value = '';
      return await claims();
    },
    'register': async function () {
      CRED.reg = null; SENT.reg = null;
      hookInstance();
      unwrap(await S.sb.auth.registerPasskey(passkeyOptions()));
      return credInfo('reg');
    },
    'logout': async function () {
      unwrap(await S.sb.auth.signOut({ scope: 'local' }));
      return null;
    },
    'passkey-login': async function () {
      CRED.login = null; SENT.login = null;
      hookInstance();
      unwrap(await S.sb.auth.signInWithPasskey(passkeyOptions()));
      return Object.assign(credInfo('login'), (await claims()) || {});
    },
    'cleanup': async function () {
      var list = unwrap(await S.sb.auth.passkey.list()) || [];
      for (var i = 0; i < list.length; i++) unwrap(await S.sb.auth.passkey.delete({ passkeyId: list[i].id }));
      return { deleted: list.length };
    }
  };
  function showResult(step, rec) {
    var e = $('res-' + step);
    if (!e) return;
    var i = rec.info || {};
    e.textContent = rec.ok
      ? '○ できました（' + rec.at.slice(6) + '）'
      : '× できませんでした：' + (i.name || 'Error') + '　' + String(i.message || '').slice(0, 90);
    e.className = 'res ' + (rec.ok ? 'ok' : 'ng');
    e.hidden = false;
  }
  function setBusy(on) {
    var bs = document.querySelectorAll('button[data-act]');
    for (var i = 0; i < bs.length; i++) bs[i].disabled = on;
  }
  async function run(step) {
    var n0 = NET.length, rec;
    setBusy(true);
    try {
      if (!S.sb) throw new Error('つなぐ先の設定がありません');
      rec = note(step, true, await actions[step]());
    } catch (e) {
      var info = errInfo(e);
      info.net = NET.slice(n0);
      rec = note(step, false, info);
    }
    showResult(step, rec);
    await refreshState();
    await save();
    setBusy(false);
    return rec;
  }
  async function cleanup() {
    var rec = await run('cleanup');
    if (!rec.ok) return;
    S.persist = false;
    try { await S.sb.auth.signOut(); } catch (e) { /* 消したあとなので、進める */ }
    try { localStorage.removeItem(CFG_KEY); localStorage.removeItem(LOG_KEY); } catch (e) { /* 進める */ }
    await refreshState();
    show('cleanup-done', true);
  }
  async function localClear() {
    S.persist = false;
    try { if (S.sb) await S.sb.auth.signOut({ scope: 'local' }); } catch (e) { /* 入っていなくても進める */ }
    try {
      localStorage.removeItem(CFG_KEY); localStorage.removeItem(LOG_KEY); localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* 進める */ }
    S.sb = null; S.cfg = null;
    await refreshState();
    var e = $('res-local-clear');
    e.textContent = '○ この端末の控えを消しました';
    e.className = 'res ok';
    e.hidden = false;
  }
  function copyText(s, doneId) {
    function ok() { text(doneId, 'コピーしました'); }
    function ng() { text(doneId, 'コピーできませんでした。記録の文字を長押しして、コピーしてください。'); }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s).then(ok, ng);
    else ng();
  }
  async function probe() {
    var o = { webauthn: !!window.PublicKeyCredential, uvpa: null, caps: null };
    if (!o.webauthn) return o;
    try {
      if (PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) o.uvpa = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch (e) { /* 分からないまま進める */ }
    try {
      if (PublicKeyCredential.getClientCapabilities) {
        var c = await PublicKeyCredential.getClientCapabilities();
        var caps = {};
        Object.keys(CAP_KEYS).forEach(function (k) { if (k in c) caps[CAP_KEYS[k]] = c[k] ? 1 : 0; });
        o.caps = caps;
      }
    } catch (e) { /* 分からないまま進める */ }
    return o;
  }

  function wire() {
    var handlers = {
      'pwd-login': function () { run('pwd-login'); },
      'register': function () { run('register'); },
      'logout': function () { run('logout'); },
      'passkey-login': function () { run('passkey-login'); },
      'cleanup': cleanup,
      'local-clear': localClear,
      'cfg-apply': function () { applyConfig($('cfg-text').value); },
      'cfg-copy': function () { if (S.cfg) copyText(S.cfg.raw, 'cfg-copy-done'); },
      'copy-result': function () { copyText(resultText(), 'copy-done'); }
    };
    var bs = document.querySelectorAll('button[data-act]');
    for (var i = 0; i < bs.length; i++) bs[i].addEventListener('click', handlers[bs[i].getAttribute('data-act')]);

    var chips = document.querySelectorAll('.chip');
    for (var j = 0; j < chips.length; j++) {
      chips[j].addEventListener('click', function (ev) {
        var k = ev.currentTarget.parentNode.getAttribute('data-obs'), v = ev.currentTarget.getAttribute('data-v');
        S.obs[k] = v;
        note('obs', true, { key: k, v: v });
        save();
      });
    }
    $('memo').value = S.memo;
    $('memo').addEventListener('change', function () { S.memo = $('memo').value.trim(); persist(); save(); });
  }

  async function init() {
    text('mode', MODE_LABEL);
    loadLocal();
    wire();
    S.probe = await probe();
    render();
    var fromHash = location.hash && location.hash.length > 1;
    var saved = '';
    try { saved = localStorage.getItem(CFG_KEY) || ''; } catch (e) { /* 読めなくても進める */ }
    await applyConfig(fromHash ? location.hash : saved);
  }

  if (document.readyState === 'complete') init();
  else window.addEventListener('load', init);
})();

/**
 * nippo-app.js - 日報アプリ（携帯用ページ）の起動・ログイン・画面の切り替え
 *
 * ログインは統合管理ツールと共通（js/sync.js・js/sync/auth.js・js/config.js の Sync をそのまま借りる）。
 * 同じドメインなので、統合管理ツールでログイン済みならそのまま入れる。Sync の側は 1 行も変えない。
 *
 * 画面はハッシュで切り替える：
 *   #/                         ホーム
 *   #/nippo                    工事日報：工事を選ぶ
 *   #/nippo/<工事>/<日付>      工事日報：その日の日報を入れる（/kakunin 確かめる・/kekka 結果・/nokori 残した内容）
 *   #/hiyari                   ヒヤリハット神社：報告する（/kekka 奉納のあと・/jibun 自分の報告・/r/<報告> 返事）
 *
 * ?mihon=1 を付けて開くと、ログインをせずに見立ての応答だけで動く（画面の確かめ用。何も送らない）。
 */
const NpApp = {
  user: null,       // { id, name, email, role, mihon }
  mihon: false,
  screen: null,     // いまの画面の持ち主（NpHome／NpReport／NpHiyari）
  started: false,
  seq: 0,           // 画面を切り替えるたびに進む番号（遅れて届いた応答で、別の画面を描かないため）

  ROLE_MISSING: 'このアカウントには権限が割り当てられていません。管理者にご連絡ください。',

  init() {
    this.mihon = /(^|&)mihon=1(&|$)/.test(location.search.replace(/^\?/, ''));
    const app = document.getElementById('np-app');
    app.addEventListener('click', (ev) => this.onClick(ev));
    app.addEventListener('input', (ev) => { if (this.screen && this.screen.onInput) this.screen.onInput(ev.target); });
    app.addEventListener('change', (ev) => { if (this.screen && this.screen.onChange) this.screen.onChange(ev.target); });
    app.addEventListener('submit', (ev) => this.onSubmit(ev));
    window.addEventListener('hashchange', () => this.route());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') this.flush(); });
    window.addEventListener('pagehide', () => this.flush());
    this.boot();
  },

  /** 画面を離れる前に、まだ送っていない入力をこの携帯に残す */
  flush() { if (this.screen && this.screen.flush) this.screen.flush(); },

  /** 応答が届いたとき、まだ同じ画面にいるか */
  live(my) { return my === this.seq; },

  // ================= ログイン =================
  async boot() {
    if (this.mihon) {
      this.enter({ id: 'mihon', name: NpMitate.selfName, email: '', role: '', mihon: true });
      return;
    }
    NpUi.mount(NpUi.header('日報') + NpUi.loading());
    // ログインの部品（統合管理ツールの Sync と、CDN の supabase-js）が読めていないときは、ログインの画面を出さずに読み直しを案内する
    const ready = typeof Sync !== 'undefined' && typeof Sync.refreshSession === 'function'
      && !!window.supabase && typeof window.supabase.createClient === 'function';
    if (!ready) {
      NpUi.mount(NpUi.header('日報') + '<div class="p-bd"><div class="p-err" role="alert">ログインの部品を読み込めませんでした。電波の良い所で、もう一度お試しください。</div>'
        + '<button type="button" class="p-btn sec" data-a="reloadPage">もう一度読み込む</button></div>');
      return;
    }
    let ok = false;
    try { ok = await Sync.refreshSession(); } catch (e) { ok = false; }
    if (ok) this.afterAuth(); else this.showLogin('');
  },

  async afterAuth() {
    if (!Sync.role) {
      try { await Sync.logout(); } catch (e) { /* サインアウトの失敗は、次のログインで上書きされる */ }
      this.showLogin(this.ROLE_MISSING);
      return;
    }
    if (Sync.mustChangePw) { this.showPwChange(''); return; }
    const mail = Sync.email || '';
    this.enter({ id: Sync.userId || mail, name: Sync.displayName || mail.split('@')[0] || 'ログイン中', email: mail, role: Sync.role, mihon: false });
  },

  enter(user) {
    this.user = user;
    NpMitate.selfName = user.name;
    this.started = true;
    this.route();
  },

  showLogin(err, email) {
    const U = NpUtil;
    this.screen = null;
    this.started = false;
    this.user = null;
    NpUi.mount(NpUi.header('日報')
      + '<form class="np-login" data-f="login" novalidate>'
      + '<h1>ログイン</h1><p>統合管理ツールと同じアカウントで入れます。</p>'
      + '<div class="np-field"><label for="np-email">メールアドレス</label>'
      + '<input class="p-inp" type="email" id="np-email" autocomplete="username" inputmode="email" value="' + U.esc(email || '') + '" required></div>'
      + '<div class="np-field"><label for="np-pw">パスワード</label>'
      + '<input class="p-inp" type="password" id="np-pw" autocomplete="current-password" required></div>'
      + (err ? '<div class="p-err" role="alert">' + U.esc(err) + '</div>' : '')
      + '<button type="submit" class="p-btn">ログイン</button></form>');
  },

  showPwChange(err) {
    const U = NpUtil;
    this.screen = null;
    NpUi.mount(NpUi.header('日報')
      + '<form class="np-login" data-f="pwchange" novalidate>'
      + '<h1>パスワードの設定</h1><p>初回ログインです。ご自身の新しいパスワードを設定してください。</p>'
      + '<div class="np-field"><label for="np-pw1">新しいパスワード（8文字以上）</label>'
      + '<input class="p-inp" type="password" id="np-pw1" autocomplete="new-password" minlength="8" required></div>'
      + '<div class="np-field"><label for="np-pw2">新しいパスワード（確認）</label>'
      + '<input class="p-inp" type="password" id="np-pw2" autocomplete="new-password" minlength="8" required></div>'
      + (err ? '<div class="p-err" role="alert">' + U.esc(err) + '</div>' : '')
      + '<button type="submit" class="p-btn">設定して入る</button></form>');
  },

  loginErrorText(err) {
    const msg = (err && err.message) || '';
    if (/Invalid login credentials/i.test(msg)) return 'メールアドレスまたはパスワードが正しくありません。';
    return Sync.loginErrorMessage(err);
  },

  async onSubmit(ev) {
    const form = ev.target;
    if (!form || !form.dataset) return;
    const kind = form.dataset.f;
    if (kind !== 'login' && kind !== 'pwchange') return;
    ev.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    const busy = (text) => { if (btn) { btn.disabled = true; btn.textContent = text; } };
    if (kind === 'login') {
      const email = document.getElementById('np-email').value.trim();
      const pw = document.getElementById('np-pw').value;
      if (!email || !pw) { this.showLogin('メールアドレスとパスワードを入れてください。', email); return; }
      busy('ログイン中…');
      try {
        await Sync.login(email, pw);
        await this.afterAuth();
      } catch (err) {
        this.showLogin(this.loginErrorText(err), email);
      }
      return;
    }
    const p1 = document.getElementById('np-pw1').value;
    const p2 = document.getElementById('np-pw2').value;
    if (p1.length < 8) { this.showPwChange('パスワードは8文字以上にしてください'); return; }
    if (p1 !== p2) { this.showPwChange('確認用パスワードが一致しません'); return; }
    busy('設定中…');
    try {
      await Sync.changeOwnPassword(p1);
      await this.afterAuth();
    } catch (err) {
      this.showPwChange((err && err.message) || 'パスワードの設定に失敗しました');
    }
  },

  async logout() {
    NpUi.closeSheets();
    this.flush();
    try { await Sync.logout(); } catch (e) { /* サインアウトの失敗は、次のログインで上書きされる */ }
    NpReport.reset();
    NpHiyari.reset();
    if (location.hash && location.hash !== '#/') history.replaceState(null, '', location.pathname + location.search + '#/');
    this.showLogin('');
  },

  // ================= 画面の切り替え =================
  go(hash, replace) {
    if (location.hash === hash) { this.route(); return; }
    if (replace) location.replace(location.pathname + location.search + hash);
    else location.hash = hash;
  },

  route() {
    if (!this.started || !this.user) return;
    NpUi.closeSheets();
    this.flush();
    this.seq += 1;
    const parts = (location.hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map((x) => {
      try { return decodeURIComponent(x); } catch (e) { return x; }
    });
    if (parts.length === 0) { this.screen = NpHome; NpHome.show(); return; }
    if (parts[0] === 'nippo') { this.screen = NpReport; NpReport.route(parts.slice(1)); return; }
    if (parts[0] === 'hiyari') { this.screen = NpHiyari; NpHiyari.route(parts.slice(1)); return; }
    this.go('#/', true);
  },

  onClick(ev) {
    const el = ev.target.closest('[data-a]');
    if (!el) return;
    const a = el.dataset.a;
    if (a === 'go') {
      if (this.screen && this.screen.busy) return;   // 送っている間は、画面を動かさない
      this.go(el.dataset.to);
      return;
    }
    if (a === 'acct') { this.openAccount(); return; }
    if (a === 'reload') { this.route(); return; }
    if (a === 'reloadPage') { location.reload(); return; }
    if (this.screen && this.screen.on) this.screen.on(a, el, ev);
  },

  // ================= アカウントの窓 =================
  openAccount() {
    const U = NpUtil;
    const u = this.user;
    if (!u) return;
    const seg = (v, label) => '<button type="button" data-a="next" data-v="' + v + '"' + (NpMitate.nextSend === v ? ' class="on"' : '') + '>' + label + '</button>';
    let html = NpUi.sheetHead('アカウント') + '<div class="p-kv">'
      + '<div><span>名前</span><b>' + U.esc(u.name) + '</b></div>';
    if (u.mihon) html += '<div><span>ログイン</span><b>していません（画面の見本）</b></div>';
    else {
      html += '<div><span>メール</span><b>' + U.esc(u.email) + '</b></div>';
      const label = (typeof Sync !== 'undefined' && Sync.ROLE_LABELS && Sync.ROLE_LABELS[u.role]) || u.role;
      html += '<div><span>権限</span><b>' + U.esc(label) + '</b></div>';
    }
    html += '</div>';
    if (NpApi.isMitate()) {
      html += '<div class="p-lb"><b>見立ての応答</b>（次に送るとき）</div>'
        + '<div class="p-seg c3w">' + seg('futsu', 'ふつう') + seg('tsunagaranai', 'つながらない') + seg('saki', '先に更新あり') + '</div>'
        + '<button type="button" class="p-link" data-a="resetMitate">見立てのデータを初めに戻す</button>';
    }
    if (!u.mihon) html += '<button type="button" class="p-btn sec" data-a="logout">ログアウト</button>';
    NpUi.sheet(html, {
      on: (a, el, sh) => {
        if (a === 'next') {
          NpMitate.nextSend = el.dataset.v;
          sh.el.querySelectorAll('[data-a="next"]').forEach((b) => b.classList.toggle('on', b === el));
        } else if (a === 'resetMitate') {
          NpMitate.reset();
          NpReport.reset();
          NpHiyari.reset();
          NpKeep.clearAll();
          sh.close();
          NpUi.toast('見立てのデータを初めに戻しました');
          this.go('#/');
        } else if (a === 'logout') {
          this.logout();
        }
      },
    });
  },
};

document.addEventListener('DOMContentLoaded', () => NpApp.init());

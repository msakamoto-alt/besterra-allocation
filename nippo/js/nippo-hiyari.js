/**
 * nippo-hiyari.js - ヒヤリハット神社（見本 4-2〜4-6）
 *   報告する（STEP 1〜4）→ 奉納のあと（ガラポン）／自分の報告 → 報告を開く（返事）
 *
 * 選択肢・画面の文は、構想資料のスマホの画面（＝見本 4-2・4-3）のまま。
 * 入れている途中の報告は this.f で持ち、画面を離れる前と送れなかったときに、この携帯に残す（NpKeep）。
 */
const NpHiyari = {
  /** 何が起きた？（full＝送る値／short＝一覧や結果に出す短い名前／sub＝例） */
  CATS: [
    { full: '段取り・図面のズレ', sub: '図面と現物が違った・足場や配管が干渉' },
    { full: '近道行為・手順スキップ（動線見直し）', short: '近道行為・手順スキップ', sub: '遠回りが面倒でショートカット・誰かが近道してた' },
    { full: '無理な姿勢・作業負荷', sub: '重くて腰をやりそう・狭い場所で無理した' },
    { full: '道具・重機の違和感', sub: '機械の音が変・立ち馬がグラついた・工具不具合' },
    { full: '環境・足元・周囲の危険', sub: '足元が悪い・暗い・段差や開口部・周りの作業と重なった' },
    { full: 'ナイス機転・運動神経で持ち直し！', short: 'ナイス機転', sub: 'ヤバいと思って止めた・身体能力でファインプレー回避' },
  ],
  /** お賽銭の額（v＝送る値） */
  AMOUNTS: [
    { v: 100, amt: '100円', name: '小銭', sub: 'ちょっとした違和感', pill: '100円' },
    { v: 500, amt: '500円', name: 'ワンコイン', sub: '放っておくと危なかった！', pill: '500円' },
    { v: 1000, amt: '千円札', name: '大金星！', sub: '重大事故を水際で阻止', pill: '千円' },
  ],
  SUGS: ['図面と現物が違った', '運動神経で持ち直した', '近道行為があった', '声掛けして止めた'],
  PHOTO_MAX: 1280,   // 写真は、長い辺をこの大きさまで小さくしてから送る
  TEXT_MAX: 2000,

  view: '',          // form／result／mine／one
  f: null,           // 入れている途中の報告
  last: null,        // 前に選んだ現場 { siteId, siteName }
  result: null,
  one: null,
  busy: false,

  reset() { this.view = ''; this.f = null; this.last = null; this.result = null; this.one = null; this.busy = false; },

  route(p) {
    if (p.length === 0) this.showForm();
    else if (p[0] === 'kekka') this.showResult();
    else if (p[0] === 'jibun') this.showMine();
    else if (p[0] === 'r' && p[1]) this.showOne(p[1]);
    else NpApp.go('#/hiyari', true);
  },

  shortOf(full) {
    const c = this.CATS.find((x) => x.full === full);
    return c ? (c.short || c.full) : full;
  },
  amountOf(v) { return this.AMOUNTS.find((x) => x.v === Number(v)) || null; },
  amountLong(v) { const a = this.amountOf(v); return a ? a.amt + '（' + a.name + '）' : NpUtil.num(v) + '円'; },
  amountPill(v) { const a = this.amountOf(v); return a ? a.pill : NpUtil.num(v) + '円'; },

  newForm(site) {
    return {
      siteId: site ? site.siteId : '', siteName: site ? site.siteName : '', anonymous: false, cats: this.CATS.map(() => false),
      memo: '', comment: '', photo: null, amount: null, requestId: NpUtil.uid(),
    };
  },

  hasInput(f) { return f.cats.some(Boolean) || !NpUtil.blank(f.memo) || !NpUtil.blank(f.comment) || !!f.photo || f.amount != null; },

  /** 入れている途中の報告を、この携帯に残す。残せたら true（写真が大きくて入らないときは、写真を外して残す） */
  keepForm() {
    const f = this.f;
    if (!f) return false;
    if (!this.hasInput(f)) { NpKeep.del('hiyari', 'form'); return false; }
    if (NpKeep.set('hiyari', 'form', { v: 1, savedAt: Date.now(), f: f })) return true;
    if (!f.photo) return false;
    const light = Object.assign({}, f, { photo: null });
    return NpKeep.set('hiyari', 'form', { v: 1, savedAt: Date.now(), f: light });
  },

  /** 画面を離れる前に呼ばれる */
  flush() { this.keepForm(); },

  // ================= 4-2・4-3 報告する =================
  async showForm() {
    const my = NpApp.seq;
    this.view = 'form';
    if (!this.f) {
      const kept = NpKeep.get('hiyari', 'form');
      this.f = kept && kept.f ? kept.f : this.newForm(this.last);
    }
    if (!this.f.siteId) {
      NpUi.mount(NpUi.header('ヒヤリハット', '#/') + NpUi.loading());
      let r = null;
      try { r = await NpApi.sites(''); } catch (e) { r = null; }   // 読めないときは「現場を選ぶ」のまま出す（［変更する］で選べる）
      if (!NpApp.live(my)) return;
      if (r && r.mine.length && !this.f.siteId) { this.f.siteId = r.mine[0].id; this.f.siteName = r.mine[0].name; }
    }
    this.renderForm();
  },

  renderForm() {
    const f = this.f, U = NpUtil;
    const ta = (name, val, label) => '<textarea class="p-ta" data-f="' + name + '" maxlength="' + this.TEXT_MAX + '" rows="1" aria-label="' + label + '">' + U.esc(val) + '</textarea>';
    NpUi.mount(NpUi.header('ヒヤリハット', '#/')
      + '<div class="p-bd">'
      + '<img class="p-banner" src="img/hiyari-banner.png" width="429" height="266" alt="ヒヤリハット神社">'
      + '<div class="p-card"><div class="p-row"><span class="p-lb">自動セット済みの現場情報</span><button type="button" class="p-link" data-a="site">変更する</button></div>'
      + '<div class="p-chips"><span class="p-chip" id="np-h-site">' + U.esc(f.siteName || '現場を選んでください') + '</span>'
      + '<span class="p-chip" id="np-h-name">' + U.esc(f.anonymous ? '匿名' : NpApp.user.name) + '</span></div>'
      + '<button type="button" class="p-chk' + (f.anonymous ? ' on' : '') + '" data-a="anon" aria-pressed="' + !!f.anonymous + '"><i>✓</i>匿名で出す（名前を送りません）</button></div>'
      + '<div class="p-card"><div class="p-step"><span class="p-no">STEP 1</span>何が起きた？（複数選択OK）</div>'
      + this.CATS.map((c, i) => '<button type="button" class="p-opt' + (f.cats[i] ? ' on' : '') + '" data-a="cat" data-i="' + i + '" aria-pressed="' + !!f.cats[i] + '">'
        + '<span class="t"><b>' + U.esc(c.full) + '</b><small>' + U.esc(c.sub) + '</small></span><span class="p-ck">✓</span></button>').join('')
      + '</div>'
      + '<div class="p-card"><div class="p-step"><span class="p-no">STEP 2</span>一言メモ（口語でOK！）</div>'
      + '<div class="p-lb">音声入力もおすすめ</div>'
      + '<div class="p-chips">' + this.SUGS.map((s, i) => '<button type="button" class="p-sug" data-a="sug" data-i="' + i + '">+ ' + U.esc(s) + '</button>').join('') + '</div>'
      + ta('memo', f.memo, '一言メモ')
      + '<div class="p-lb"><b>自由コメント・つぶやき（任意）</b></div><div class="p-lb">言い訳・本音・改善アイデア何でも</div>'
      + ta('comment', f.comment, '自由コメント・つぶやき')
      + '</div>'
      + '<div class="p-card"><div class="p-step"><span class="p-no">STEP 3</span>現場の写真（任意）</div><div id="np-h-photo">' + this.photoHtml() + '</div></div>'
      + '<div class="p-card"><div class="p-step"><span class="p-no">STEP 4</span>お賽銭の額（ヤバさ度・貢献度）</div>'
      + '<div class="p-lb">今回の「気づき」のデカさを直感で選んでね！</div>'
      + '<div class="p-coins">' + this.AMOUNTS.map((a) => '<button type="button" class="p-coin' + (f.amount === a.v ? ' on' : '') + '" data-a="coin" data-v="' + a.v + '" aria-pressed="' + (f.amount === a.v) + '">'
        + '<span class="amt">' + a.amt + '</span><b>' + a.name + '</b><small>' + a.sub + '</small></button>').join('') + '</div></div>'
      + '<button type="button" class="p-btn" data-a="offer">お賽銭を入れてガラポンを回す！</button>'
      + '</div>');
    // 神社の絵が読めないときは、文字の帯に替える
    const img = NpUi.main().querySelector('.p-banner');
    const alt = () => { if (img.parentNode) img.outerHTML = '<div class="p-banner-alt"><i>10秒報告</i><b>ヒヤリハット神社</b><small>気づきを奉納する</small></div>'; };
    if (img.complete && img.naturalWidth === 0) alt(); else img.addEventListener('error', alt);
  },

  photoHtml() {
    if (this.f.photo) {
      return '<div class="p-photo-view"><img src="' + NpUtil.esc(this.f.photo) + '" alt="選んだ写真"><button type="button" class="p-link" data-a="photoOff">外す</button></div>';
    }
    return '<label class="p-photo"><input type="file" class="np-file" accept="image/*" data-f="photo">' + NpUi.icon('camera')
      + 'カメラを起動 / 写真を選ぶ<small>パシャッと1枚あると計画修正が早まります</small></label>';
  },

  /** 選んだ写真を、携帯の側で小さくする（JPEG の data URL を返す） */
  shrink(file) {
    return new Promise((resolve, reject) => {
      const src = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(src);
        const k = Math.min(1, this.PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', 0.8));
      };
      img.onerror = () => { URL.revokeObjectURL(src); reject(new Error('写真を読み込めませんでした。')); };
      img.src = src;
    });
  },

  async pickPhoto(input) {
    const file = input.files && input.files[0];
    const f = this.f;
    input.value = '';
    if (!file || !f) return;
    let url;
    try { url = await this.shrink(file); } catch (e) { NpUi.toast(e.message); return; }
    if (this.f !== f) return;
    f.photo = url;
    const box = document.getElementById('np-h-photo');
    if (box) box.innerHTML = this.photoHtml();
  },

  openSitePicker() {
    const U = NpUtil;
    let seq = 0, timer = null;
    const load = async (s, q) => {
      const my = ++seq;
      let r = null, err = null;
      try { r = await NpApi.sites(q); } catch (e) { err = e; }
      if (my !== seq || !s.el.parentNode) return;
      s.q('[data-r="list"]').innerHTML = err ? '<div class="p-err">' + U.esc(err.message) + '</div>' : NpReport.siteListHtml(r, false);
    };
    const sh = NpUi.sheet(NpUi.sheetHead('現場を選ぶ')
      + '<label class="p-search">' + NpUi.icon('search') + '<input type="search" data-f="q" placeholder="工事名・案件番号で探す" autocomplete="off" enterkeyhint="search" aria-label="工事名・案件番号で探す"></label>'
      + '<div class="np-stack" data-r="list">' + NpUi.loading() + '</div>', {
      onInput: (el, s) => {
        if (el.dataset.f !== 'q') return;
        clearTimeout(timer);
        timer = setTimeout(() => load(s, el.value), 250);
      },
      on: (a, el, s) => {
        if (a !== 'pick' || !this.f) return;
        this.f.siteId = el.dataset.id;
        this.f.siteName = el.dataset.name;
        this.last = { siteId: this.f.siteId, siteName: this.f.siteName };
        s.close();
        const chip = document.getElementById('np-h-site');
        if (chip) chip.textContent = this.f.siteName;
      },
    });
    load(sh, '');
  },

  // ---- 押したとき・打ったとき ----
  on(a, el) {
    if (this.busy) return;
    const f = this.f;
    if (this.view === 'form' && f) {
      if (a === 'site') this.openSitePicker();
      else if (a === 'anon') {
        f.anonymous = !f.anonymous;
        el.classList.toggle('on', f.anonymous);
        el.setAttribute('aria-pressed', String(f.anonymous));
        document.getElementById('np-h-name').textContent = f.anonymous ? '匿名' : NpApp.user.name;
      } else if (a === 'cat') {
        const i = Number(el.dataset.i);
        f.cats[i] = !f.cats[i];
        el.classList.toggle('on', f.cats[i]);
        el.setAttribute('aria-pressed', String(f.cats[i]));
      } else if (a === 'sug') {
        const s = this.SUGS[Number(el.dataset.i)];
        const cur = f.memo.replace(/\s+$/, '');
        f.memo = cur ? cur + (/[。、！？!?]$/.test(cur) ? '' : '。') + s : s;
        const ta = NpUi.main().querySelector('[data-f="memo"]');
        ta.value = f.memo;
        NpUi.grow(ta);
      } else if (a === 'coin') {
        f.amount = Number(el.dataset.v);
        NpUi.main().querySelectorAll('.p-coin').forEach((b) => {
          b.classList.toggle('on', b === el);
          b.setAttribute('aria-pressed', String(b === el));
        });
      } else if (a === 'photoOff') {
        f.photo = null;
        document.getElementById('np-h-photo').innerHTML = this.photoHtml();
      } else if (a === 'offer') this.send(el);
      return;
    }
    if (this.view === 'result') {
      if (a === 'again') NpApp.go('#/hiyari');
      else if (a === 'resend') this.send(el);
      return;
    }
    if (this.view === 'mine') {
      if (a === 'open') NpApp.go('#/hiyari/r/' + encodeURIComponent(el.dataset.id));
      return;
    }
    if (this.view === 'one' && a === 'reply') this.reply(el);
  },

  onInput(el) {
    if (el.tagName !== 'TEXTAREA') return;
    if (this.view === 'form' && this.f && (el.dataset.f === 'memo' || el.dataset.f === 'comment')) this.f[el.dataset.f] = el.value;
    NpUi.grow(el);
  },

  onChange(el) {
    if (this.view === 'form' && el.dataset.f === 'photo') this.pickPhoto(el);
  },

  // ================= 送る =================
  async send(btn) {
    const f = this.f, U = NpUtil;
    if (this.busy || !f) return;
    if (!f.siteId) { NpUi.toast('現場を選んでください。'); return; }
    if (!f.cats.some(Boolean) && U.blank(f.memo)) { NpUi.toast('何が起きたかを 1 つ選ぶか、一言メモを入れてください。'); return; }
    if (f.amount == null) { NpUi.toast('お賽銭の額を選んでください。'); return; }
    const my = NpApp.seq;
    const again = this.view === 'result';
    this.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = '奉納しています…'; }
    const cats = this.CATS.filter((c, i) => f.cats[i]);
    let res;
    try {
      // requestId は報告 1 件に 1 つ。送り直しても同じ番号なので、二重には受け付けられない
      const r = await NpApi.hiyariSend({
        requestId: f.requestId, siteId: f.siteId, anonymous: !!f.anonymous, categories: cats.map((c) => c.full),
        memo: f.memo.trim(), comment: f.comment.trim(), amount: f.amount, photo: f.photo,
      });
      res = { ok: true, id: r.id, siteName: f.siteName, cats: cats.map((c) => c.short || c.full), amount: f.amount, acceptedAt: r.acceptedAt, ball: r.ball };
      this.last = { siteId: f.siteId, siteName: f.siteName };
      this.f = this.newForm(this.last);
      NpKeep.del('hiyari', 'form');
    } catch (e) {
      res = { ok: false, kind: e.kind || 'rule', message: e.message || '送れませんでした。', siteName: f.siteName, kept: this.keepForm() };
    }
    this.busy = false;
    this.result = res;
    if (!NpApp.live(my)) {
      // 送っている間に画面が動いていたとき（戻るボタンなど）：結果を知らせて、報告する画面を開いていれば空に戻す
      NpUi.toast(res.ok ? '奉納しました' : (res.kept ? '送れませんでした。入れた内容は、この携帯に残してあります。' : '送れませんでした。'));
      if (res.ok && NpApp.screen === this && this.view === 'form') this.renderForm();
      return;
    }
    NpApp.go('#/hiyari/kekka', again);
  },

  // ================= 4-4 奉納のあと =================
  showResult() {
    const r = this.result, U = NpUtil;
    if (!r) { NpApp.go('#/hiyari', true); return; }
    this.view = 'result';
    if (r.ok) {
      const ball = r.ball || {};
      NpUi.mount(NpUi.header('ヒヤリハット')
        + '<div class="p-done"><div class="p-okc">' + NpUi.icon('ok') + '</div><h5>奉納しました</h5>'
        + '<p>' + U.esc(r.siteName) + '<br>気づきとして受け付けました。</p>'
        + '<div class="p-gara"><span class="p-ball' + (ball.color && ball.color !== 'gold' ? ' ' + U.esc(ball.color) : '') + '"></span>'
        + '<span><b>' + U.esc(ball.name || '') + 'の玉が出ました</b><small>' + U.esc(ball.line || '') + '</small></span></div>'
        + '<div class="p-card p-kv"><div><span>何が起きた</span><b>' + (r.cats.length ? U.esc(r.cats.join('／')) : '—') + '</b></div>'
        + '<div><span>お賽銭</span><b>' + U.esc(this.amountLong(r.amount)) + '</b></div>'
        + '<div><span>受付</span><b>' + U.mdhm(r.acceptedAt) + '</b></div></div>'
        + '<div class="p-btns"><button type="button" class="p-btn" data-a="again">続けて奉納する</button>'
        + '<button type="button" class="p-btn sec" data-a="go" data-to="#/">ホームへ</button></div></div>');
      return;
    }
    const btns = r.kind === 'network'
      ? '<button type="button" class="p-btn" data-a="resend">もう一度送る</button><button type="button" class="p-btn sec" data-a="go" data-to="#/hiyari">入れた内容を見る</button>'
      : '<button type="button" class="p-btn" data-a="go" data-to="#/hiyari">直す</button><button type="button" class="p-btn sec" data-a="go" data-to="#/">ホームへ</button>';
    NpUi.mount(NpUi.header('ヒヤリハット')
      + '<div class="p-done"><div class="p-okc ng">' + NpUi.icon('ng') + '</div><h5>送れませんでした</h5>'
      + '<p>' + U.esc(r.siteName) + '<br>ヒヤリハットの報告</p>'
      + '<div class="p-err" role="alert">' + U.esc(r.message) + '</div>'
      + '<p>' + (r.kept ? '入れた内容は、この携帯に残してあります。' : '入れた内容は、この画面を閉じるまで残っています。') + '</p>'
      + '<div class="p-btns">' + btns + '</div></div>');
  },

  // ================= 4-5 自分の報告 =================
  async showMine() {
    const my = NpApp.seq, U = NpUtil;
    this.view = 'mine';
    NpUi.mount(NpUi.header('自分の報告', '#/') + NpUi.loading());
    let list;
    try { list = await NpApi.hiyariMine(); } catch (e) {
      if (NpApp.live(my)) NpUi.mount(NpUi.header('自分の報告', '#/') + NpUi.failBox(e.message));
      return;
    }
    if (!NpApp.live(my)) return;
    const posts = list.map((h) => {
      const text = U.blank(h.memo) ? (h.categories.length ? h.categories.map((c) => this.shortOf(c)).join('／') : '（一言メモなし）') : h.memo;
      return '<button type="button" class="p-post" data-a="open" data-id="' + U.esc(h.id) + '">'
        + '<span class="hd"><span>' + U.mdhm(h.acceptedAt) + '</span><span>' + U.esc(h.siteName) + '</span></span>'
        + '<span class="tx">' + U.esc(text) + '</span><span class="ft">' + NpUi.pill(this.amountPill(h.amount), 'gray') + NpUi.pill(h.state)
        + (h.newReplies > 0 ? NpUi.pill('返事 ' + h.newReplies, 'hot') : '') + (h.likeCount > 0 ? NpUi.pill('いいね ' + h.likeCount, 'gray') : '') + '</span></button>';
    }).join('');
    NpUi.mount(NpUi.header('自分の報告', '#/') + '<div class="p-bd">' + (posts || '<div class="p-lb">報告は、まだありません。</div>') + '</div>');
  },

  // ================= 4-6 報告を開いたところ（返事） =================
  async showOne(id) {
    const my = NpApp.seq, U = NpUtil;
    this.view = 'one';
    this.one = null;
    NpUi.mount(NpUi.header('報告', '#/hiyari/jibun') + NpUi.loading());
    let h;
    try { h = await NpApi.hiyariGet(id); } catch (e) {
      if (NpApp.live(my)) NpUi.mount(NpUi.header('報告', '#/hiyari/jibun') + NpUi.failBox(e.message));
      return;
    }
    if (!NpApp.live(my)) return;
    this.one = h;
    NpUi.mount(NpUi.header('報告', '#/hiyari/jibun')
      + '<div class="p-bd"><div class="p-card">'
      + '<div class="p-row"><span class="p-lb">' + U.mdhm(h.acceptedAt) + '　' + U.esc(h.siteName) + '</span></div>'
      + '<div class="p-chips">' + h.categories.map((c) => NpUi.pill(this.shortOf(c), 'gray')).join('') + NpUi.pill(this.amountLong(h.amount), 'gray') + NpUi.pill(h.state) + '</div>'
      + (U.blank(h.memo) ? '' : '<div class="p-quote">' + U.esc(h.memo) + '</div>') + '</div>'
      + '<div class="p-h2">返事</div><div class="np-stack" id="np-h-msgs">' + this.msgsHtml() + '</div>'
      + '<div class="p-send"><textarea rows="1" data-f="reply" maxlength="' + this.TEXT_MAX + '" placeholder="返事を書く" aria-label="返事を書く"></textarea>'
      + '<button type="button" class="go" data-a="reply">送信</button></div></div>');
  },

  msgsHtml() {
    const U = NpUtil;
    const today = U.iso(new Date());
    const when = (ts) => (U.iso(new Date(ts)) === today ? U.hm(ts) : U.mdhm(ts));
    const ms = this.one.messages;
    if (!ms.length) return '<div class="p-lb">返事は、まだありません。</div>';
    return ms.map((m) => '<div class="p-msg ' + (m.who === 'me' ? 'me' : 'them') + '"><div class="who"><span>'
      + U.esc(m.who === 'me' ? '自分' : (m.dept || '')) + '</span><span>' + when(m.at) + '</span></div>' + U.esc(m.text) + '</div>').join('');
  },

  async reply(btn) {
    const ta = NpUi.main().querySelector('[data-f="reply"]');
    const text = ta ? ta.value.trim() : '';
    const one = this.one;
    if (!text || !one || this.busy) return;
    const my = NpApp.seq;
    this.busy = true;
    btn.disabled = true;
    try {
      const m = await NpApi.hiyariReply(one.id, text);
      if (NpApp.live(my) && this.one === one) {
        one.messages.push(m);
        document.getElementById('np-h-msgs').innerHTML = this.msgsHtml();
        ta.value = '';
        NpUi.grow(ta);
      }
    } catch (e) {
      if (NpApp.live(my)) NpUi.toast(e.message);
    }
    this.busy = false;
    btn.disabled = false;
  },
};

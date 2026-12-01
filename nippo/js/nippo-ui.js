/**
 * nippo-ui.js - 画面の共通の部品（上の帯・絵・下から出る窓・知らせ）
 * 見た目は css/nippo.css（見本の .p-* と同じ名前）。
 */
const NpUi = {
  ICONS: {
    search: ['2', '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'],
    ok: ['2.4', '<path d="M5 12.5l4.5 4.5L19 7.5"/>'],
    ng: ['2.4', '<path d="M12 6.5v7"/><path d="M12 17.5v.2"/>'],
    nippo: ['1.8', '<path d="M4 15a8 8 0 0 1 16 0"/><path d="M2 15h20v3H2z"/><path d="M10 7.5V5h4v2.5"/>'],
    torii: ['1.8', '<path d="M3 6.5c4 1.2 14 1.2 18 0"/><path d="M5 10.5h14"/><path d="M7.5 7.3V20"/><path d="M16.5 7.3V20"/>'],
    camera: ['1.8', '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.2"/>'],
  },

  icon(name) {
    const ic = this.ICONS[name];
    if (!ic) return '';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + ic[0]
      + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ic[1] + '</svg>';
  },

  main() { return document.getElementById('np-main'); },

  /** 上の帯。back＝戻り先のハッシュ（無ければ ‹ を出さない） */
  header(title, back) {
    const U = NpUtil;
    const left = back != null
      ? '<button type="button" class="p-hd-t" data-a="go" data-to="' + U.esc(back) + '"><b>‹ ' + U.esc(title) + '</b></button>'
      : '<div class="p-hd-t"><b>' + U.esc(title) + '</b></div>';
    const mi = NpApi.isMitate() ? '<i class="p-mi">見立て</i>' : '';
    const u = NpApp.user;
    const right = u
      ? '<button type="button" class="p-hd-u" data-a="acct" aria-label="アカウント">' + mi + '<span>' + U.esc(u.name) + '</span></button>'
      : '<div class="p-hd-u">' + mi + '</div>';
    return '<header class="p-hd">' + left + right + '</header>';
  },

  /** 画面を入れ替える。keepScroll＝同じ画面の描き直し（送り位置を変えない） */
  mount(html, keepScroll) {
    const m = this.main();
    m.innerHTML = html;
    if (!keepScroll) window.scrollTo(0, 0);
    this.growAll(m);
  },

  loading() { return '<div class="np-load">読み込んでいます…</div>'; },

  /** 読み込めなかったとき */
  failBox(message) {
    return '<div class="p-bd"><div class="p-err">' + NpUtil.esc(message) + '</div>'
      + '<button type="button" class="p-btn sec" data-a="reload">もう一度読み込む</button></div>';
  },

  /** 文の欄を、中身の高さに合わせる */
  grow(ta) {
    if (!ta || ta.tagName !== 'TEXTAREA') return;
    ta.style.height = 'auto';
    ta.style.height = (ta.scrollHeight + 2) + 'px';
  },
  growAll(root) { (root || document).querySelectorAll('textarea').forEach((t) => this.grow(t)); },

  pill(text, cls) { return '<span class="p-pill' + (cls ? ' ' + cls : '') + '">' + NpUtil.esc(text) + '</span>'; },

  toast(msg) {
    this.untoast();
    const el = document.createElement('div');
    el.className = 'np-toast';
    el.setAttribute('role', 'status');
    el.textContent = msg;
    document.body.appendChild(el);
    this._toastEl = el;
    this._toastTimer = setTimeout(() => this.untoast(), 3200);
  },
  untoast() {
    if (this._toastTimer) clearTimeout(this._toastTimer);
    if (this._toastEl && this._toastEl.parentNode) this._toastEl.parentNode.removeChild(this._toastEl);
    this._toastEl = null;
  },

  /**
   * 下から出る窓。html＝窓の中身。h＝{ on(action, el, sheet), onInput(el, sheet), onChange(el, sheet) }
   * 窓の外（暗い所）か data-a="close" を押すと閉じる。
   */
  sheet(html, h) {
    this.closeSheets();
    const ov = document.createElement('div');
    ov.className = 'np-ov';
    ov.innerHTML = '<div class="p-sheet" role="dialog" aria-modal="true"><div class="p-grip"></div>' + html + '</div>';
    // 文字を打つ窓（会社・社員を探す）が、携帯のキーボードの下に隠れないよう、いま見えている範囲に合わせる
    const vv = window.visualViewport;
    const fit = () => {
      ov.style.top = vv.offsetTop + 'px';
      ov.style.bottom = 'auto';
      ov.style.height = vv.height + 'px';
    };
    if (vv) {
      vv.addEventListener('resize', fit);
      vv.addEventListener('scroll', fit);
      fit();
    }
    const sh = {
      el: ov,
      q: (sel) => ov.querySelector(sel),
      close: () => {
        if (vv) {
          vv.removeEventListener('resize', fit);
          vv.removeEventListener('scroll', fit);
        }
        if (ov.parentNode) ov.parentNode.removeChild(ov);
        if (this._sheet === sh) this._sheet = null;
      },
    };
    ov.addEventListener('click', (ev) => {
      if (ev.target === ov) { sh.close(); return; }
      const el = ev.target.closest('[data-a]');
      if (!el || !ov.contains(el)) return;
      if (el.dataset.a === 'close') { sh.close(); return; }
      if (h && h.on) h.on(el.dataset.a, el, sh);
    });
    ov.addEventListener('input', (ev) => { if (h && h.onInput) h.onInput(ev.target, sh); });
    ov.addEventListener('change', (ev) => { if (h && h.onChange) h.onChange(ev.target, sh); });
    document.body.appendChild(ov);
    this._sheet = sh;
    return sh;
  },
  closeSheets() { if (this._sheet) this._sheet.close(); },

  /** 窓の見出し */
  sheetHead(title) {
    return '<div class="hd">' + NpUtil.esc(title) + '<button type="button" data-a="close" aria-label="閉じる">✕</button></div>';
  },

  /** 確かめる窓（ブラウザの confirm は使わない）。yes を押したら onYes を呼ぶ */
  ask(title, text, yesLabel, onYes) {
    const U = NpUtil;
    this.sheet(
      this.sheetHead(title) + '<div class="p-lb">' + U.esc(text) + '</div>'
      + '<button type="button" class="p-btn" data-a="yes">' + U.esc(yesLabel) + '</button>'
      + '<button type="button" class="p-btn sec" data-a="close">やめる</button>',
      { on: (a, el, sh) => { if (a === 'yes') { sh.close(); onYes(); } } }
    );
  },
};

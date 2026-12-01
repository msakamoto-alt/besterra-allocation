/**
 * nippo-report.js - 工事日報（見本 2-1〜2-9）
 *   工事を選ぶ → その日の日報を入れる（会社・社員・機械を足す）→ 確かめる → 送った結果
 *
 * 入力中の 1 日は this.d（画面用の形）で持ち、送るときに Salesforce の DayRow の形へ直す（toDayRow）。
 * 画面に出さないもの（作業の要点・写しておく行・非表示の列の人数や台数）は、読んだまま返す。
 * まだ送っていない入力は、画面を離れる前と送れなかったときに、この携帯に残す（NpKeep）。
 */
const NpReport = {
  KIND_STAFF: 'ベステラ社員',
  KIND_DISPATCH: 'ベステラ（派遣）',
  KIND_COMPANY: '協力会社',
  ST_DRAFT: '作成中',
  ST_DONE: '提出済',
  /** 数字の欄の決まり（dp＝派遣の人数／co＝協力会社の人数／sc＝有価物搬出の台数／mc＝機械の台数） */
  NUM: {
    dp: { step: 0.5, max: 999.5, bad: '人工は 0.5 刻みで入れてください（999.5 まで）。' },
    co: { step: 0.5, max: 999.5, bad: '人工は 0.5 刻みで入れてください（999.5 まで）。' },
    sc: { step: 1, max: 999, bad: '有価物搬出の台数は 0〜999 です。' },
    mc: { step: 1, max: 999, bad: '機械の台数は 0〜999 です。' },
  },

  view: '',         // sites／day／confirm／result／kept
  q: '',
  qSeq: 0,
  today: null,
  sh: null,         // 読んだ Sheet
  d: null,          // 入力中の 1 日
  dirty: false,     // まだ送っていない入力があるか
  tip: null,        // restored＝残した入力を戻した／kept＝送れなかった内容が残っている
  reuse: false,
  result: null,
  busy: false,
  wasRest: false,

  reset() {
    clearTimeout(this.keepTimer);
    this.view = ''; this.q = ''; this.sh = null; this.d = null; this.dirty = false; this.tip = null;
    this.reuse = false; this.result = null; this.busy = false;
  },

  dayHash(siteId, date, sub) { return '#/nippo/' + encodeURIComponent(siteId) + '/' + date + (sub ? '/' + sub : ''); },
  keepId(siteId, date) { return siteId + '.' + date; },

  route(p) {
    if (p.length === 0) { this.showSites(); return; }
    const siteId = p[0], date = p[1], sub = p[2] || '';
    if (!siteId || !NpUtil.isDate(date)) { NpApp.go('#/nippo', true); return; }
    if (sub === 'kakunin') this.showConfirm(siteId, date);
    else if (sub === 'kekka') this.showResult(siteId, date);
    else if (sub === 'nokori') this.showKept(siteId, date);
    else this.showDay(siteId, date);
  },

  /** 画面を離れる前に呼ばれる */
  flush() {
    clearTimeout(this.keepTimer);
    if (this.view === 'day' || this.view === 'confirm' || this.view === 'result') this.keepNow();
  },

  // ================= 2-1 工事を選ぶ =================
  async showSites() {
    const my = NpApp.seq;
    this.view = 'sites';
    const U = NpUtil;
    NpUi.mount(NpUi.header('工事日報', '#/')
      + '<div class="p-bd"><div class="p-date" id="np-s-date">' + (this.today ? U.jpDate(this.today) : '') + '</div><div class="p-h1">工事を選ぶ</div>'
      + '<label class="p-search">' + NpUi.icon('search')
      + '<input type="search" data-f="q" placeholder="工事名・案件番号で探す" value="' + U.esc(this.q) + '" autocomplete="off" enterkeyhint="search" aria-label="工事名・案件番号で探す"></label>'
      + '<div class="np-stack" id="np-s-list">' + NpUi.loading() + '</div></div>');
    this.loadSites(my);
  },

  async loadSites(my) {
    const mySeq = ++this.qSeq;
    let r = null, err = null;
    try { r = await NpApi.sites(this.q); } catch (e) { err = e; }
    if (!NpApp.live(my) || this.view !== 'sites' || mySeq !== this.qSeq) return;
    const box = document.getElementById('np-s-list');
    if (!box) return;
    if (err) { box.innerHTML = '<div class="p-err">' + NpUtil.esc(err.message) + '</div>'; return; }
    this.today = r.today;
    document.getElementById('np-s-date').textContent = NpUtil.jpDate(r.today);
    box.innerHTML = this.siteListHtml(r, true);
  },

  /** 工事の一覧（ヒヤリハット神社の「変更する」の窓でも使う。withPill＝今日の日報の状態を出すか） */
  siteListHtml(r, withPill) {
    const U = NpUtil;
    const row = (s) => {
      let pill = '';
      if (withPill) {
        pill = s.todayStatus === '未入力' ? NpUi.pill('今日 未入力', 'hot')
          : s.todayStatus === this.ST_DONE ? NpUi.pill('今日 提出済', 'gray') : NpUi.pill('今日 ' + s.todayStatus);
      }
      return '<button type="button" class="p-site" data-a="pick" data-id="' + U.esc(s.id) + '" data-name="' + U.esc(s.name) + '"><span class="t"><b>' + U.esc(s.name) + '</b><small>'
        + U.esc(s.ankenNo) + '　工期 ' + U.md(s.startDate) + '〜' + U.md(s.endDate) + '</small></span>' + pill + '<span class="p-chev">›</span></button>';
    };
    if (r.found) {
      return '<div class="p-h2">探した結果</div>' + (r.found.length ? r.found.map(row).join('') : '<div class="p-lb">見つかりません。</div>');
    }
    let h = '<div class="p-h2">自分の現場</div>'
      + (r.mine.length ? r.mine.map(row).join('') : '<div class="p-lb">自分の現場は、まだありません。工事名か案件番号で探せます。</div>');
    if (r.recent.length) h += '<div class="p-h2">最近入れた工事</div>' + r.recent.map(row).join('');
    return h;
  },

  // ================= 2-2・2-3 その日の日報を入れる =================
  async showDay(siteId, date) {
    const my = NpApp.seq;
    this.view = 'day';
    const same = this.d && this.sh && this.d.siteId === siteId && this.d.date === date;
    const reuse = same && (this.reuse || this.dirty);
    this.reuse = false;
    if (reuse) { this.renderDay(); return; }
    NpUi.mount(NpUi.header('工事日報', '#/nippo') + NpUi.loading());
    let sh;
    try { sh = await NpApi.sheet(siteId, date); } catch (e) {
      if (NpApp.live(my)) NpUi.mount(NpUi.header('工事日報', '#/nippo') + NpUi.failBox(e.message));
      return;
    }
    if (!NpApp.live(my)) return;
    if (date > sh.today) { NpApp.go(this.dayHash(siteId, sh.today), true); return; }
    this.sh = sh;
    this.today = sh.today;
    const fresh = this.build(sh, date);
    const kept = NpKeep.get('nippo', this.keepId(siteId, date));
    this.tip = null;
    this.dirty = false;
    this.d = fresh;
    if (kept && kept.d && kept.base) {
      if ((kept.base.id || null) === (fresh.id || null) && (kept.base.version || null) === (fresh.version || null)) {
        this.d = this.mergeLists(kept.d, fresh);
        this.tip = 'restored';
        this.dirty = true;
      } else {
        this.tip = 'kept';
      }
    }
    this.renderDay();
  },

  machineLabel(m) { return m.kind + (m.specValue != null ? ' ' + String(m.specValue) + (m.specUnit || '') : ''); },

  /** 協力会社の名前を、携帯の幅に合わせて短く出す（「株式会社」などを外す。見本 2-9。探す窓と Salesforce に送る値は変えない） */
  coShort(name) {
    const s = String(name || '').replace(/株式会社|有限会社|合同会社|合資会社|合名会社/g, '').replace(/[（(][株有同資名][)）]/g, '').trim();
    return s || String(name || '');
  },

  /** Sheet と、その日の DayRow から、画面用の 1 日を作る */
  build(sh, date) {
    const day = sh.days.find((x) => x.reportDate === date) || null;
    const rows = day ? day.rows : [];
    const live = rows.filter((r) => !r.keep);
    const nameOfStaff = (id) => { const s = sh.staff.find((x) => x.id === id); return s ? s.name : '（社員）'; };
    const coOf = (id) => sh.companies.find((x) => x.id === id) || (sh.hiddenCompanies || []).find((x) => x.id === id) || { id: id, name: '（協力会社）', inBudget: false };
    const d = {
      siteId: sh.constructionId, date: date,
      id: day ? day.id : null, version: day ? day.version : null, status: day ? (day.status || '') : '',
      weather: day ? (day.weather || '') : '',
      restDay: !!(day && day.restDay), restOverride: !!(day && day.restOverride),
      am: day ? (day.am || '') : '', pm: day ? (day.pm || '') : '', ot: day ? (day.ot || '') : '',
      scrapTrucks: day && day.scrapTrucks ? Number(day.scrapTrucks) : 0,
      nextDayPlan: day ? (day.nextDayPlan || '') : '', noteToManager: day ? (day.noteToManager || '') : '',
      staff: [], dispatch: { rowId: null, n: 0 }, companies: [], machines: [],
      // 画面に出さず、読んだまま返すもの
      pass: {
        gist: day ? (day.gist || '') : '', gistSource: day ? (day.gistSource || null) : null, gistPending: !!(day && day.gistPending),
        legacyWork: day ? (day.legacyWork || '') : '', keepRows: rows.filter((r) => r.keep),
      },
    };
    // ベステラ：候補の社員と、その日に行のある社員
    const staffRows = live.filter((r) => r.kind === this.KIND_STAFF);
    const ids = sh.staff.map((s) => s.id);
    staffRows.forEach((r) => { if (r.staffId && ids.indexOf(r.staffId) < 0) ids.push(r.staffId); });
    d.staff = ids.map((id) => {
      const r = staffRows.find((x) => x.staffId === id);
      return { staffId: id, name: nameOfStaff(id), n: r ? Number(r.ninku) : 0, stay: r ? !!r.stay : false, rowId: r ? r.id : null };
    });
    live.filter((r) => r.kind === this.KIND_DISPATCH).forEach((r) => {
      d.dispatch.n += Number(r.ninku) || 0;
      if (!d.dispatch.rowId) d.dispatch.rowId = r.id;
    });
    // 協力会社：見えている会社と、その日に人数のある会社（非表示の列でも、その日の分は出す）
    const coRows = live.filter((r) => r.kind === this.KIND_COMPANY);
    const coIds = sh.companies.map((c) => c.id);
    coRows.forEach((r) => { if (r.companyId && coIds.indexOf(r.companyId) < 0) coIds.push(r.companyId); });
    d.companies = coIds.map((id) => {
      const c = coOf(id);
      const rs = coRows.filter((r) => r.companyId === id).map((r) => ({ rowId: r.id, koushu: r.koushu || '', n: Number(r.ninku) || 0 }));
      return { companyId: id, name: c.name, inBudget: !!c.inBudget, rows: rs.length ? rs : [{ rowId: null, koushu: '', n: 0 }] };
    });
    // 機械：見えている機械と、その日に台数のある機械
    const counts = day ? day.machines : [];
    sh.machines.forEach((m) => {
      const c = counts.find((x) => x.machineId === m.id);
      if (m.hidden && !c) return;
      d.machines.push({ machineId: m.id, label: this.machineLabel(m), memo: m.memo || '', count: c ? Number(c.count) : 0 });
    });
    return d;
  },

  /** 残した入力を戻すとき、あとから候補に増えた社員・会社・機械を足す */
  mergeLists(d, fresh) {
    fresh.staff.forEach((s) => { if (!d.staff.some((x) => x.staffId === s.staffId)) d.staff.push(s); });
    fresh.companies.forEach((c) => { if (!d.companies.some((x) => x.companyId === c.companyId)) d.companies.push(c); });
    fresh.machines.forEach((m) => { if (!d.machines.some((x) => x.machineId === m.machineId)) d.machines.push(m); });
    return d;
  },

  // ---- 計算 ----
  coSum(c) { return c.rows.reduce((s, r) => s + (Number(r.n) || 0), 0); },
  sums(d) {
    return {
      bt: d.staff.reduce((s, x) => s + (Number(x.n) || 0), 0) + (Number(d.dispatch.n) || 0),
      co: d.companies.reduce((s, c) => s + this.coSum(c), 0),
    };
  },
  /** 人数・機械・作業内容のどれかが入っているか（休工日にできない「入力のある日」） */
  hasData(d) {
    const s = this.sums(d);
    return s.bt > 0 || s.co > 0 || d.machines.some((m) => m.count > 0) || !NpUtil.blank(d.am) || !NpUtil.blank(d.pm) || !NpUtil.blank(d.ot);
  },
  isHoliday(date) { return NpUtil.parse(date).getDay() === 0 || ((this.sh && this.sh.holidays) || []).indexOf(date) >= 0; },
  isRestOf(d) { return d.restDay || (this.isHoliday(d.date) && !d.restOverride && !this.hasData(d)); },
  isRest() { return this.isRestOf(this.d); },

  /** 画面用の 1 日 → Salesforce の DayRow の形（status＝提出済か作成中） */
  toDayRow(d, status) {
    const rows = [];
    d.staff.forEach((s) => { if (s.n > 0) rows.push({ id: s.rowId || null, kind: this.KIND_STAFF, staffId: s.staffId, ninku: s.n, stay: !!s.stay }); });
    if (d.dispatch.n > 0) rows.push({ id: d.dispatch.rowId || null, kind: this.KIND_DISPATCH, ninku: d.dispatch.n });
    d.companies.forEach((c) => c.rows.forEach((r) => {
      if (r.n > 0) rows.push({ id: r.rowId || null, kind: this.KIND_COMPANY, companyId: c.companyId, koushu: r.koushu || null, ninku: r.n });
    }));
    (d.pass.keepRows || []).forEach((r) => rows.push(r));
    const has = this.hasData(d);
    const holiday = this.isHoliday(d.date);
    return {
      id: d.id || null, reportDate: d.date, version: d.version || null, weather: d.weather || null, status: status,
      restDay: !!d.restDay && !has, restOverride: holiday && (!!d.restOverride || has),
      am: d.am || '', pm: d.pm || '', ot: d.ot || '', legacyWork: d.pass.legacyWork || '',
      gist: d.pass.gist || '', gistSource: d.pass.gistSource || null, gistPending: !!d.pass.gistPending,
      scrapTrucks: d.scrapTrucks > 0 ? d.scrapTrucks : null, nextDayPlan: d.nextDayPlan || '', noteToManager: d.noteToManager || '',
      rows: rows, machines: d.machines.filter((m) => m.count > 0).map((m) => ({ machineId: m.machineId, count: m.count })),
    };
  },

  /** 何も入っていない日か（空のまま送ると、Salesforce はその日の日報を消す） */
  isEmpty(d) {
    const r = this.toDayRow(d, this.ST_DONE);
    const U = NpUtil;
    return !r.rows.length && !r.machines.length && U.blank(r.am) && U.blank(r.pm) && U.blank(r.ot) && U.blank(r.weather) && U.blank(r.gist)
      && !(r.scrapTrucks > 0) && U.blank(r.nextDayPlan) && U.blank(r.noteToManager) && !r.restDay && !r.restOverride;
  },

  // ---- 描く ----
  renderDay(keepScroll) {
    const d = this.d, U = NpUtil;
    const ta = (f, label, val, cls) => '<textarea class="p-ta' + (cls || '') + '" data-f="' + f + '" maxlength="2000" rows="1" aria-label="' + label + '">' + U.esc(val) + '</textarea>';
    NpUi.mount(NpUi.header('工事日報', '#/nippo')
      + '<div class="p-bd">' + this.tipHtml()
      + '<div class="p-card" id="np-c-top">' + this.topHtml() + '</div>'
      + '<div class="p-card" id="np-c-wx">' + this.wxHtml() + '</div>'
      + '<div class="p-card" id="np-c-bt">' + this.btHtml() + '</div>'
      + '<div class="p-card" id="np-c-co">' + this.coHtml() + '</div>'
      + '<div class="p-card"><div class="p-sec">作業内容（午前）</div>' + ta('am', '作業内容（午前）', d.am)
      + '<div class="p-sec mt">作業内容（午後）</div>' + ta('pm', '作業内容（午後）', d.pm)
      + '<div class="p-sec mt">作業内容（早出・残業）<small>あった日だけ</small></div>' + ta('ot', '作業内容（早出・残業）', d.ot, ' s') + '</div>'
      + '<div class="p-card"><div class="p-fr first"><span class="nm"><b>有価物搬出</b>（台）</span>' + this.numHtml('sc', 0, 0, d.scrapTrucks) + '</div></div>'
      + '<div class="p-card" id="np-c-mc">' + this.mcHtml() + '</div>'
      + '<div class="p-card"><div class="p-sec">明日の予定</div>' + ta('nextDayPlan', '明日の予定', d.nextDayPlan)
      + '<div class="p-sec mt">所長への連絡</div>' + ta('noteToManager', '所長への連絡', d.noteToManager) + '</div>'
      + '<button type="button" class="p-btn" data-a="confirm">確かめる</button>'
      + '<button type="button" class="p-btn sec" data-a="draft">下書きで保存</button>'
      + '</div>', keepScroll);
    this.wasRest = this.isRest();
  },

  tipHtml() {
    if (this.tip === 'restored') return '<div class="p-tip">まだ送っていない入力を戻しました。<button type="button" class="p-link" data-a="discard">入力を消して読み直す</button></div>';
    if (this.tip === 'kept') return '<div class="p-tip">送れなかった内容が、この携帯に残っています。<button type="button" class="p-link" data-a="seeKept">入れた内容を見る</button></div>';
    return '';
  },

  topHtml() {
    const d = this.d, U = NpUtil;
    const rest = this.isRest();
    let pills = '';
    if (rest) pills += NpUi.pill('休工日', 'gray');
    if (d.id && d.status) pills += NpUi.pill(d.status, d.status === this.ST_DONE ? 'gray' : '');
    return '<div class="p-name">' + U.esc(this.sh.constructionName) + '</div>'
      + '<div class="p-daynav"><button type="button" class="nv" data-a="day" data-v="-1" aria-label="前の日">‹</button><b>' + U.jpDate(d.date) + '</b>'
      + '<button type="button" class="nv" data-a="day" data-v="1" aria-label="次の日"' + (d.date < this.sh.today ? '' : ' disabled') + '>›</button>' + pills + '</div>'
      + '<div class="p-links"><button type="button" class="p-link" data-a="copy">前の日を写す</button>'
      + '<button type="button" class="p-link" data-a="rest">' + (rest ? '休工日をやめる' : '休工日にする') + '</button></div>';
  },

  wxHtml() {
    const d = this.d, U = NpUtil;
    const cand = (this.sh.weatherCandidates || {})[d.date];
    return '<div class="p-sec">天候' + (cand ? '<small>気象の記録からの候補：' + U.esc(cand) + '</small>' : '') + '</div>'
      + '<div class="p-seg c4">' + (this.sh.weather || []).map((w) => '<button type="button" data-a="wx" data-v="' + U.esc(w) + '"'
        + (d.weather === w ? ' class="on"' : '') + ' aria-pressed="' + (d.weather === w) + '">' + U.esc(w) + '</button>').join('') + '</div>';
  },

  numHtml(k, i, j, v) {
    const dec = this.NUM[k].step < 1;
    return '<span class="p-num" data-k="' + k + '" data-i="' + i + '" data-j="' + j + '">'
      + '<button type="button" data-a="num" data-v="-1" aria-label="減らす">−</button>'
      + '<input type="text" inputmode="' + (dec ? 'decimal' : 'numeric') + '" data-f="num" value="' + NpUtil.num(v) + '" autocomplete="off" aria-label="' + (dec ? '人数' : '台数') + '">'
      + '<button type="button" data-a="num" data-v="1" aria-label="増やす">＋</button></span>';
  },

  btHtml() {
    const d = this.d, U = NpUtil;
    let h = '<div class="p-sec">ベステラ<small>計 <span data-sum="bt">' + U.num(this.sums(d).bt) + '</span> 人工</small></div>';
    d.staff.forEach((s, i) => {
      h += '<div class="p-fr' + (i === 0 ? ' first' : '') + '"><span class="nm">' + U.esc(s.name) + (s.added ? ' <span class="p-newmk">足したところ</span>' : '') + '</span>'
        + '<span class="p-seg c3" data-i="' + i + '">' + [0, 1, 0.5].map((v) => '<button type="button" data-a="st" data-v="' + v + '"'
          + (Number(s.n) === v ? ' class="on"' : '') + ' aria-pressed="' + (Number(s.n) === v) + '">' + (v === 0 ? '―' : U.num(v)) + '</button>').join('') + '</span>'
        + '<button type="button" class="p-chk' + (s.stay ? ' on' : '') + '" data-a="stay" data-i="' + i + '"' + (s.n > 0 ? '' : ' disabled')
        + ' aria-pressed="' + !!s.stay + '"><i>✓</i>宿泊</button></div>';
    });
    h += '<div class="p-fr' + (d.staff.length ? '' : ' first') + '"><span class="nm">派遣（人数）</span>' + this.numHtml('dp', 0, 0, d.dispatch.n) + '</div>'
      + '<div class="p-addrow"><button type="button" class="p-link" data-a="addStaff">＋ 社員を足す</button></div>';
    return h;
  },

  coHtml() {
    const d = this.d, U = NpUtil;
    const list = this.sh.koushu || [];
    let h = '<div class="p-sec">協力会社<small>計 <span data-sum="co">' + U.num(this.sums(d).co) + '</span> 人工</small></div>';
    d.companies.forEach((c, i) => {
      h += '<div class="p-co' + (i === 0 ? ' first' : '') + '" data-co="' + i + '">' + U.esc(this.coShort(c.name)) + (c.inBudget ? '<small>実行予算</small>' : '')
        + (c.added ? '<span class="p-newmk">足したところ</span>' : '') + '<b><span data-sumco="' + i + '">' + U.num(this.coSum(c)) + '</span> 人工</b></div>';
      c.rows.forEach((r, j) => {
        h += '<div class="p-fr' + (j === 0 ? ' first' : '') + '"><label class="p-sel"><select data-f="ks" data-i="' + i + '" data-j="' + j + '" aria-label="工種"'
          + (r.koushu ? '' : ' class="ph"') + '><option value="">工種を選ぶ</option>'
          + list.map((k) => '<option' + (k === r.koushu ? ' selected' : '') + '>' + U.esc(k) + '</option>').join('')
          + (r.koushu && list.indexOf(r.koushu) < 0 ? '<option selected>' + U.esc(r.koushu) + '</option>' : '')
          + '</select></label>' + this.numHtml('co', i, j, r.n) + '</div>';
      });
      h += '<button type="button" class="p-link p-add" data-a="addRow" data-i="' + i + '">＋ 工種ごとの人数を足す</button>';
      if (c.added) h += '<div class="p-tip">人数を入れて送ると、この会社が残ります。</div>';
    });
    if (!d.companies.length) h += '<div class="p-lb">この現場の協力会社は、まだありません。</div>';
    return h + '<div class="p-addrow"><button type="button" class="p-link" data-a="addCo">＋ 会社を足す</button></div>';
  },

  mcHtml() {
    const d = this.d, U = NpUtil;
    let h = '<div class="p-sec">機械（台数）</div>';
    d.machines.forEach((m, i) => {
      const sub = (m.memo ? U.esc(m.memo) : '') + (m.added ? (m.memo ? '　' : '') + '<span class="p-newmk">足したところ</span>' : '');
      h += '<div class="p-fr' + (i === 0 ? ' first' : '') + '" data-mc="' + i + '"><span class="nm">' + U.esc(m.label) + (sub ? '<small>' + sub + '</small>' : '') + '</span>'
        + this.numHtml('mc', i, 0, m.count) + '</div>';
    });
    if (!d.machines.length) h += '<div class="p-lb">この現場の機械は、まだありません。</div>';
    return h + '<div class="p-addrow"><button type="button" class="p-link" data-a="addMc">＋ 機械を足す</button></div>';
  },

  repaint(id, html) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  },

  refreshSums() {
    const d = this.d, U = NpUtil, s = this.sums(d);
    const set = (sel, v) => { const el = document.querySelector('#np-main ' + sel); if (el) el.textContent = U.num(v); };
    set('[data-sum="bt"]', s.bt);
    set('[data-sum="co"]', s.co);
    d.companies.forEach((c, i) => set('[data-sumco="' + i + '"]', this.coSum(c)));
  },

  /** 入力が変わったあとに呼ぶ */
  touch() {
    this.dirty = true;
    const d = this.d;
    if (d.restDay && this.hasData(d)) d.restDay = false;
    const rest = this.isRest();
    if (rest !== this.wasRest) { this.wasRest = rest; this.repaint('np-c-top', this.topHtml()); }
    clearTimeout(this.keepTimer);
    this.keepTimer = setTimeout(() => this.keepNow(), 500);
  },

  /**
   * まだ送っていない入力を、この携帯に残す。残せたら true。
   * 前に送れなかった内容が残っている間（tip が kept）は、打っている途中の入力では上書きしない（もう一度送れなかったときだけ入れ替える）。
   */
  keepNow(kind) {
    const d = this.d;
    if (!d || !this.sh || !this.dirty) return false;
    if (this.tip === 'kept' && kind !== 'failed') return false;
    const ok = this.keepStore(d, this.sh.constructionName, kind || 'edit');
    if (ok && this.tip === 'kept') this.tip = null;
    return ok;
  },

  /** 1 日ぶんの入力を、その日の元（読んだときの id と version）と一緒に置き場へ入れる */
  keepStore(d, siteName, kind) {
    return NpKeep.set('nippo', this.keepId(d.siteId, d.date), {
      v: 1, savedAt: Date.now(), kind: kind, base: { id: d.id || null, version: d.version || null }, siteName: siteName, d: d,
    });
  },

  // ---- 数字の欄 ----
  getNum(k, i, j) {
    const d = this.d;
    if (k === 'dp') return d.dispatch.n;
    if (k === 'co') return d.companies[i].rows[j].n;
    if (k === 'sc') return d.scrapTrucks;
    return d.machines[i].count;
  },
  setNum(k, i, j, v) {
    const d = this.d;
    if (k === 'dp') d.dispatch.n = v;
    else if (k === 'co') d.companies[i].rows[j].n = v;
    else if (k === 'sc') d.scrapTrucks = v;
    else d.machines[i].count = v;
  },
  applyNum(box, v) {
    const k = box.dataset.k, i = Number(box.dataset.i), j = Number(box.dataset.j);
    this.setNum(k, i, j, v);
    box.querySelector('input').value = NpUtil.num(v);
    this.refreshSums();
    this.touch();
  },

  // ---- 押したとき ----
  on(a, el) {
    if (this.busy) return;
    if (this.view === 'sites') {
      if (a === 'pick') NpApp.go(this.dayHash(el.dataset.id, this.today || NpUtil.iso(new Date())));
      return;
    }
    if (this.view === 'day') { this.onDay(a, el); return; }
    const r = this.result;
    if (this.view === 'confirm') {
      if (a === 'send') this.send(this.ST_DONE, el);
      else if (a === 'fix') { this.reuse = true; NpApp.go(this.dayHash(this.d.siteId, this.d.date)); }
      return;
    }
    if (this.view === 'result' && r) {
      if (a === 'other') NpApp.go(this.dayHash(r.siteId, NpUtil.addDays(r.date, -1)));
      else if (a === 'resend') this.send(r.status, el);
      else if (a === 'seeInput') { this.reuse = true; NpApp.go(this.dayHash(r.siteId, r.date)); }
      else if (a === 'reread') { this.d = null; this.dirty = false; NpApp.go(this.dayHash(r.siteId, r.date)); }
      else if (a === 'seeKept') NpApp.go(this.dayHash(r.siteId, r.date, 'nokori'));
      return;
    }
    if (this.view === 'kept') {
      if (a === 'dropKept') {
        NpKeep.del('nippo', this.keepId(el.dataset.site, el.dataset.date));
        this.tip = null;
        NpUi.toast('残した内容を消しました');
        NpApp.go(this.dayHash(el.dataset.site, el.dataset.date));
      }
    }
  },

  onDay(a, el) {
    const d = this.d;
    if (a === 'day') {
      const nd = NpUtil.addDays(d.date, Number(el.dataset.v));
      if (nd <= this.sh.today) NpApp.go(this.dayHash(d.siteId, nd));
    } else if (a === 'copy') this.copyPrev();
    else if (a === 'rest') this.toggleRest();
    else if (a === 'wx') {
      d.weather = d.weather === el.dataset.v ? '' : el.dataset.v;
      this.repaint('np-c-wx', this.wxHtml());
      this.touch();
    } else if (a === 'st') {
      const s = d.staff[Number(el.parentNode.dataset.i)];
      s.n = Number(el.dataset.v);
      if (!(s.n > 0)) s.stay = false;
      this.repaint('np-c-bt', this.btHtml());
      this.touch();
    } else if (a === 'stay') {
      const s = d.staff[Number(el.dataset.i)];
      if (!(s.n > 0)) return;
      s.stay = !s.stay;
      el.classList.toggle('on', s.stay);
      el.setAttribute('aria-pressed', String(s.stay));
      this.touch();
    } else if (a === 'num') {
      const box = el.parentNode, sp = this.NUM[box.dataset.k];
      const cur = this.getNum(box.dataset.k, Number(box.dataset.i), Number(box.dataset.j));
      this.applyNum(box, Math.min(sp.max, Math.max(0, cur + Number(el.dataset.v) * sp.step)));
    } else if (a === 'addRow') {
      d.companies[Number(el.dataset.i)].rows.push({ rowId: null, koushu: '', n: 0 });
      this.repaint('np-c-co', this.coHtml());
      this.touch();
    } else if (a === 'addStaff') this.openAddStaff();
    else if (a === 'addCo') this.openAddCompany();
    else if (a === 'addMc') this.openAddMachine();
    else if (a === 'confirm') {
      if (this.isEmpty(d)) { NpUi.toast('何も入っていない日は送れません。'); return; }
      this.flush();
      NpApp.go(this.dayHash(d.siteId, d.date, 'kakunin'));
    } else if (a === 'draft') this.send(this.ST_DRAFT, el);
    else if (a === 'discard') {
      NpKeep.del('nippo', this.keepId(d.siteId, d.date));
      clearTimeout(this.keepTimer);
      this.d = null;
      this.dirty = false;
      NpApp.route();
    } else if (a === 'seeKept') NpApp.go(this.dayHash(d.siteId, d.date, 'nokori'));
  },

  onInput(el) {
    if (this.view === 'sites') {
      if (el.dataset.f !== 'q') return;
      this.q = el.value;
      clearTimeout(this.qTimer);
      const my = NpApp.seq;
      this.qTimer = setTimeout(() => this.loadSites(my), 250);
      return;
    }
    if (this.view !== 'day' || el.tagName !== 'TEXTAREA') return;
    this.d[el.dataset.f] = el.value;
    NpUi.grow(el);
    this.touch();
  },

  onChange(el) {
    if (this.view !== 'day') return;
    const d = this.d;
    if (el.dataset.f === 'ks') {
      d.companies[Number(el.dataset.i)].rows[Number(el.dataset.j)].koushu = el.value;
      el.classList.toggle('ph', !el.value);
      this.touch();
      return;
    }
    if (el.dataset.f !== 'num') return;
    const box = el.parentNode, sp = this.NUM[box.dataset.k];
    const v = NpUtil.readNumber(el.value);
    const ok = v != null && v >= 0 && v <= sp.max && (sp.step === 1 ? Number.isInteger(v) : NpUtil.isHalfStep(v));
    if (!ok) {
      el.value = NpUtil.num(this.getNum(box.dataset.k, Number(box.dataset.i), Number(box.dataset.j)));
      NpUi.toast(sp.bad);
      return;
    }
    this.applyNum(box, v);
  },

  // ---- 前の日を写す・休工日 ----
  copyPrev() {
    const d = this.d;
    const src = this.sh.days.filter((x) => x.reportDate < d.date && x.rows.some((r) => Number(r.ninku) > 0))
      .sort((a, b) => (a.reportDate < b.reportDate ? 1 : -1))[0];
    if (!src) { NpUi.toast('写せる前の日がありません'); return; }
    const s = this.sums(d);
    const run = () => this.applyCopy(src);
    if (s.bt > 0 || s.co > 0 || d.machines.some((m) => m.count > 0)) {
      NpUi.ask('前の日を写す', 'いま入っている人数と機械を、' + NpUtil.md(src.reportDate) + ' の内容で置き換えます。', '置き換える', run);
    } else run();
  },

  /** 前の日の人数と機械を写す（Salesforce の表の「前の日を写す」と同じ：天候と文は写さない） */
  applyCopy(src) {
    const d = this.d, sh = this.sh;
    const live = src.rows.filter((r) => !r.keep && Number(r.ninku) > 0);
    const staffRows = live.filter((r) => r.kind === this.KIND_STAFF);
    d.staff.forEach((s) => {
      const r = staffRows.find((x) => x.staffId === s.staffId);
      s.n = r ? Number(r.ninku) : 0;
      s.stay = r ? !!r.stay : false;
    });
    staffRows.forEach((r) => {
      if (d.staff.some((s) => s.staffId === r.staffId)) return;
      const c = sh.staff.find((x) => x.id === r.staffId);
      d.staff.push({ staffId: r.staffId, name: c ? c.name : '（社員）', n: Number(r.ninku), stay: !!r.stay, rowId: null });
    });
    d.dispatch.n = live.filter((r) => r.kind === this.KIND_DISPATCH).reduce((t, r) => t + Number(r.ninku), 0);
    const coRows = live.filter((r) => r.kind === this.KIND_COMPANY);
    d.companies.forEach((c) => {
      const rs = coRows.filter((r) => r.companyId === c.companyId).map((r) => ({ rowId: null, koushu: r.koushu || '', n: Number(r.ninku) }));
      c.rows = rs.length ? rs : [{ rowId: null, koushu: '', n: 0 }];
    });
    coRows.forEach((r) => {
      if (d.companies.some((c) => c.companyId === r.companyId)) return;
      const c = sh.companies.find((x) => x.id === r.companyId) || (sh.hiddenCompanies || []).find((x) => x.id === r.companyId) || { name: '（協力会社）' };
      d.companies.push({
        companyId: r.companyId, name: c.name, inBudget: !!c.inBudget,
        rows: coRows.filter((x) => x.companyId === r.companyId).map((x) => ({ rowId: null, koushu: x.koushu || '', n: Number(x.ninku) })),
      });
    });
    d.machines.forEach((m) => {
      const x = src.machines.find((y) => y.machineId === m.machineId);
      m.count = x ? Number(x.count) : 0;
    });
    src.machines.forEach((x) => {
      if (d.machines.some((m) => m.machineId === x.machineId)) return;
      const m = sh.machines.find((y) => y.id === x.machineId);
      if (m) d.machines.push({ machineId: m.id, label: this.machineLabel(m), memo: m.memo || '', count: Number(x.count) });
    });
    d.restDay = false;
    d.restOverride = this.isHoliday(d.date);
    this.dirty = true;
    this.renderDay(true);
    this.touch();
    NpUi.toast(NpUtil.md(src.reportDate) + ' の人数と機械を写しました');
  },

  toggleRest() {
    const d = this.d;
    if (this.isRest()) {
      d.restDay = false;
      d.restOverride = this.isHoliday(d.date);
    } else {
      if (this.hasData(d)) { NpUi.toast('入力のある日は休工日にできません。'); return; }
      d.restOverride = false;
      d.restDay = !this.isHoliday(d.date);
    }
    this.wasRest = this.isRest();
    this.repaint('np-c-top', this.topHtml());
    this.touch();
  },

  // ================= 2-7 会社を足す・社員を足す =================
  /** 探して足す窓。o＝{ title, placeholder, hint, foot, search(q), rowHtml(row), has(row), pick(row, sheet, el) } */
  openFinder(o) {
    const U = NpUtil;
    let seq = 0, timer = null, last = [];
    const sh = NpUi.sheet(NpUi.sheetHead(o.title)
      + '<label class="p-search">' + NpUi.icon('search') + '<input type="search" data-f="q" placeholder="' + U.esc(o.placeholder) + '" autocomplete="off" enterkeyhint="search" aria-label="' + U.esc(o.placeholder) + '"></label>'
      + '<div class="p-lb">' + U.esc(o.hint) + '</div><div data-r="list"></div>'
      + (o.foot ? '<div class="p-lb">' + U.esc(o.foot) + '</div>' : ''), {
      onInput: (el, s) => {
        if (el.dataset.f !== 'q') return;
        const q = el.value, my = ++seq;
        clearTimeout(timer);
        timer = setTimeout(async () => {
          let rows = [], err = null;
          try { rows = await o.search(q); } catch (e) { err = e; }
          if (my !== seq || !s.el.parentNode) return;
          last = rows || [];
          const box = s.q('[data-r="list"]');
          if (err) { box.innerHTML = '<div class="p-err">' + U.esc(err.message) + '</div>'; return; }
          if (!last.length) { box.innerHTML = U.blank(q) ? '' : '<div class="p-lb">見つかりません。</div>'; return; }
          box.innerHTML = last.map((row, i) => '<div class="p-cand' + (i === 0 ? ' first' : '') + '">' + o.rowHtml(row)
            + (o.has(row) ? NpUi.pill('追加済み', 'gray') : '<button type="button" class="p-pill hot" data-a="pick" data-id="' + U.esc(row.id) + '">足す</button>') + '</div>').join('');
        }, 200);
      },
      on: (a, el, s) => {
        if (a !== 'pick') return;
        const row = last.find((x) => x.id === el.dataset.id);
        if (row) o.pick(row, s, el);
      },
    });
    const inp = sh.q('input');
    if (inp) inp.focus();
  },

  openAddCompany() {
    const d = this.d, U = NpUtil;
    this.openFinder({
      title: '会社を足す', placeholder: '社名で探す', hint: '社名の一部・カナ・旧社名で探せます', foot: '見つからない会社は、先に取引先の登録が要ります。',
      search: (q) => NpApi.searchCompanies(q),
      has: (row) => d.companies.some((c) => c.companyId === row.id),
      rowHtml: (row) => '<span class="t"><b>' + U.esc(row.name) + '</b><small>' + U.esc(row.byOldName ? '旧社名 ' + row.oldName : row.kana) + '</small></span>'
        + (row.active === false ? NpUi.pill('取引停止', 'gray') : ''),
      pick: async (row, s, el) => {
        // 非表示にしてある会社を選んだら、表示に戻す（この現場の列が戻る）
        if ((this.sh.hiddenCompanies || []).some((x) => x.id === row.id)) {
          el.disabled = true;
          try { await NpApi.unhideCompany(d.siteId, row.id); } catch (e) { el.disabled = false; NpUi.toast(e.message); return; }
          this.sh.hiddenCompanies = this.sh.hiddenCompanies.filter((x) => x.id !== row.id);
          this.sh.companies.push({ id: row.id, name: row.name, inBudget: false });
        }
        if (this.d !== d) return;
        d.companies.push({ companyId: row.id, name: row.name, inBudget: false, added: true, rows: [{ rowId: null, koushu: '', n: 0 }] });
        s.close();
        this.repaint('np-c-co', this.coHtml());
        this.touch();
        this.reveal('[data-co="' + (d.companies.length - 1) + '"]');
      },
    });
  },

  openAddStaff() {
    const d = this.d, U = NpUtil;
    this.openFinder({
      title: '社員を足す', placeholder: '名前で探す', hint: '名前の一部で探せます', foot: '',
      search: (q) => NpApi.searchStaff(q),
      has: (row) => d.staff.some((x) => x.staffId === row.id),
      rowHtml: (row) => '<span class="t"><b>' + U.esc(row.name) + '</b></span>',
      pick: (row, s) => {
        d.staff.push({ staffId: row.id, name: row.name, n: 0, stay: false, rowId: null, added: true });
        if (!this.sh.staff.some((x) => x.id === row.id)) this.sh.staff.push({ id: row.id, name: row.name });
        s.close();
        this.repaint('np-c-bt', this.btHtml());
        this.touch();
      },
    });
  },

  reveal(sel) {
    const el = document.querySelector('#np-main ' + sel);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
  },

  // ================= 2-8 機械を足す =================
  openAddMachine() {
    const d = this.d, U = NpUtil;
    const kinds = this.sh.kinds || [];
    const html = NpUi.sheetHead('機械を足す')
      + '<div class="p-lb"><b>機械名</b>（一覧から選ぶ）</div>'
      + '<div class="p-inl"><label class="p-sel"><select data-f="kind" class="ph" aria-label="機械名"><option value="">機械名を選ぶ</option>'
      + kinds.map((k) => '<option>' + U.esc(k.name) + '</option>').join('') + '</select></label></div>'
      + '<div class="np-stack s" data-r="spec" hidden><div class="p-lb"><b>規格</b>（数字）</div>'
      + '<div class="p-inl"><input class="p-inp n" type="text" inputmode="decimal" data-f="spec" autocomplete="off" aria-label="規格"><span class="p-unit" data-r="unit"></span></div>'
      + '<div class="p-chips" data-r="sugs"></div></div>'
      + '<div class="p-lb"><b>補足</b>（任意）</div>'
      + '<div class="p-inl"><input class="p-inp" type="text" data-f="memo" maxlength="255" autocomplete="off" aria-label="補足"></div>'
      + '<div class="p-err" data-r="err" role="alert" hidden></div>'
      + '<button type="button" class="p-btn" data-a="add">足す</button>'
      + '<div class="p-lb">足すと、この現場の機械の列が増えます。</div>';
    const kindOf = (s) => kinds.find((k) => k.name === s.q('[data-f="kind"]').value) || null;
    const showErr = (s, m) => { const e = s.q('[data-r="err"]'); e.textContent = m; e.hidden = false; };
    NpUi.sheet(html, {
      onChange: (el, s) => {
        if (el.dataset.f !== 'kind') return;
        el.classList.toggle('ph', !el.value);
        const k = kindOf(s);
        s.q('[data-r="spec"]').hidden = !(k && k.unit);
        s.q('[data-r="unit"]').textContent = k ? k.unit : '';
        s.q('[data-r="sugs"]').innerHTML = k ? (k.specs || []).map((v) => '<button type="button" class="p-sug" data-a="sug" data-v="' + v + '">' + v + '</button>').join('') : '';
        s.q('[data-r="err"]').hidden = true;
      },
      onInput: (el, s) => { s.q('[data-r="err"]').hidden = true; },
      on: async (a, el, s) => {
        if (a === 'sug') { s.q('[data-f="spec"]').value = el.dataset.v; s.q('[data-r="err"]').hidden = true; return; }
        if (a !== 'add') return;
        const k = kindOf(s);
        if (!k) { showErr(s, '機械名を一覧から選んでください。'); return; }
        let spec = null;
        if (k.unit) {
          spec = U.readNumber(s.q('[data-f="spec"]').value);
          if (spec == null || !(spec > 0)) { showErr(s, '規格の数字を入れてください（' + k.unit + '）。'); return; }
        }
        el.disabled = true;
        let m;
        try { m = await NpApi.addMachine(d.siteId, k.name, spec, s.q('[data-f="memo"]').value); } catch (e) {
          el.disabled = false;
          showErr(s, e.message);
          return;
        }
        this.sh.machines.push(m);
        if (spec != null && (k.specs || []).indexOf(spec) < 0) k.specs = (k.specs || []).concat([spec]).sort((x, y) => x - y);
        s.close();
        if (this.d !== d) return;
        d.machines.push({ machineId: m.id, label: this.machineLabel(m), memo: m.memo || '', added: true, count: 0 });
        this.repaint('np-c-mc', this.mcHtml());
        this.reveal('[data-mc="' + (d.machines.length - 1) + '"]');
      },
    });
  },

  // ================= 2-4 確かめる =================
  showConfirm(siteId, date) {
    const d = this.d;
    if (!d || !this.sh || d.siteId !== siteId || d.date !== date) { NpApp.go(this.dayHash(siteId, date), true); return; }
    this.view = 'confirm';
    NpUi.mount(NpUi.header('確かめる', this.dayHash(siteId, date))
      + '<div class="p-bd">' + this.summaryHtml(d, this.sh.constructionName)
      + '<button type="button" class="p-btn" data-a="send">この内容で送る</button>'
      + '<button type="button" class="p-btn sec" data-a="fix">直す</button></div>');
  },

  /** 入れた内容のまとめ（確かめる画面と、残した内容の画面で使う） */
  summaryHtml(d, siteName) {
    const U = NpUtil, s = this.sums(d);
    const small = (t) => (t ? '<small>' + U.esc(t) + '</small>' : '');
    const kv = (k, vHtml) => '<div><span>' + k + '</span><b>' + vHtml + '</b></div>';
    const text = (t) => (U.blank(t) ? '—' : U.esc(t));
    const staff = d.staff.filter((x) => x.n > 0).map((x) => x.name + ' ' + U.num(x.n) + (x.stay ? '（宿泊）' : ''));
    if (d.dispatch.n > 0) staff.push('派遣 ' + U.num(d.dispatch.n));
    const stay = d.staff.filter((x) => x.n > 0 && x.stay).length;
    const cos = d.companies.map((c) => {
      const rs = c.rows.filter((r) => r.n > 0);
      if (!rs.length) return null;
      // 工種が 1 つだけの会社は工種名だけ、2 つ以上は工種ごとの人数も出す（見本 2-4）
      const detail = rs.length === 1 ? (rs[0].koushu || '') : rs.map((r) => (r.koushu || '工種なし') + ' ' + U.num(r.n)).join('・');
      return this.coShort(c.name) + ' ' + U.num(this.coSum(c)) + (detail ? '（' + detail + '）' : '');
    }).filter(Boolean);
    const mcs = d.machines.filter((m) => m.count > 0).map((m) => m.label + ' ' + m.count + ' 台');
    const head = U.jpDate(d.date) + (d.weather ? '　天候 ' + d.weather : '') + (this.isRestOf(d) ? '　休工日' : '');
    return '<div class="p-card"><div class="p-name">' + U.esc(siteName) + '</div><div class="p-lb">' + U.esc(head) + '</div></div>'
      + '<div class="p-card p-kv">'
      + kv('ベステラ', s.bt > 0 ? U.num(s.bt) + ' 人工' + (stay ? '（宿泊 ' + stay + ' 人）' : '') + small(staff.join('／')) : '—')
      + kv('協力会社', s.co > 0 ? U.num(s.co) + ' 人工' + small(cos.join('／')) : '—')
      + kv('有価物搬出', d.scrapTrucks > 0 ? d.scrapTrucks + ' 台' : '—')
      + kv('機械', mcs.length ? U.esc(mcs.join('／')) : '—')
      + '</div><div class="p-card p-kv">'
      + kv('午前', text(d.am)) + kv('午後', text(d.pm)) + (U.blank(d.ot) ? '' : kv('早出・残業', text(d.ot)))
      + kv('明日の予定', text(d.nextDayPlan)) + kv('所長への連絡', text(d.noteToManager))
      + '</div>';
  },

  // ================= 送る =================
  async send(status, btn) {
    const d = this.d;
    if (this.busy || !d || !this.sh) return;
    if (this.isEmpty(d)) { NpUi.toast('何も入っていない日は送れません。'); return; }
    const my = NpApp.seq;
    const fromDay = this.view === 'day';
    this.busy = true;
    document.querySelectorAll('#np-main .p-btn').forEach((b) => { b.disabled = true; });
    if (btn) btn.textContent = status === this.ST_DONE ? '送っています…' : '保存しています…';
    const total = this.sums(d);
    const siteName = this.sh.constructionName;
    let res;
    // 送っている間にほかの日を開かれていても混ざらないよう、いま持っている入力が送ったもの（d）のままのときだけ入れ替える
    try {
      const r = await NpApi.saveDay(d.siteId, this.toDayRow(d, status));
      NpKeep.del('nippo', this.keepId(d.siteId, d.date));
      const saved = r.sheet.days.find((x) => x.reportDate === d.date);
      if (this.d === d) {
        clearTimeout(this.keepTimer);
        this.sh = r.sheet;
        this.d = this.build(r.sheet, d.date);
        this.dirty = false;
        this.tip = null;
      }
      res = { ok: true, siteId: d.siteId, date: d.date, siteName: siteName, status: saved ? saved.status : status, savedAt: r.savedAt, total: total.bt + total.co };
    } catch (e) {
      const kept = this.keepStore(d, siteName, 'failed');
      if (this.d === d) {
        this.dirty = true;
        if (kept) this.tip = null;
      }
      res = { ok: false, siteId: d.siteId, date: d.date, siteName: siteName, kind: e.kind || 'rule', message: e.message || '送れませんでした。', status: status, kept: kept };
    }
    this.busy = false;
    this.result = res;
    if (!NpApp.live(my)) { this.afterAway(res); return; }
    if (res.ok && fromDay && status === this.ST_DRAFT) {
      this.renderDay(true);
      NpUi.toast('下書きで保存しました');
      return;
    }
    NpApp.go(this.dayHash(res.siteId, res.date, 'kekka'), !fromDay);
  },

  /** 送っている間に画面が動いていたとき（戻るボタンなど）：結果を知らせて、同じ日を開いていれば読み直す */
  afterAway(res) {
    NpUi.toast(res.ok ? (res.status === this.ST_DONE ? '送りました' : '下書きで保存しました')
      : (res.kept ? '送れませんでした。入れた内容は、この携帯に残してあります。' : '送れませんでした。'));
    const onSameDay = NpApp.screen === this && (this.view === 'day' || this.view === 'confirm')
      && location.hash.indexOf(this.dayHash(res.siteId, res.date)) === 0;
    if (!onSameDay) return;
    this.d = null;
    this.dirty = false;
    NpApp.route();
  },

  // ================= 2-5・2-6 送った結果 =================
  showResult(siteId, date) {
    const r = this.result, U = NpUtil;
    if (!r || r.siteId !== siteId || r.date !== date) { NpApp.go(this.dayHash(siteId, date), true); return; }
    this.view = 'result';
    const p = '<p>' + U.esc(r.siteName) + '<br>' + U.jpDate(r.date) + 'の日報</p>';
    if (r.ok) {
      NpUi.mount(NpUi.header('工事日報')
        + '<div class="p-done"><div class="p-okc">' + NpUi.icon('ok') + '</div><h5>' + (r.status === this.ST_DONE ? '送りました' : '下書きで保存しました') + '</h5>' + p
        + '<div class="p-card p-kv"><div><span>状態</span><b>' + U.esc(r.status) + '</b></div><div><span>登録</span><b>' + U.mdhm(r.savedAt) + '</b></div>'
        + '<div><span>人員</span><b>計 ' + U.num(r.total) + ' 人工</b></div></div>'
        + '<div class="p-btns"><button type="button" class="p-btn" data-a="other">ほかの日を入れる</button>'
        + '<button type="button" class="p-btn sec" data-a="go" data-to="#/">ホームへ</button></div></div>');
      return;
    }
    const b = (a, label, sec) => '<button type="button" class="p-btn' + (sec ? ' sec' : '') + '" data-a="' + a + '">' + label + '</button>';
    let btns;
    if (r.kind === 'network') btns = b('resend', 'もう一度送る') + b('seeInput', '入れた内容を見る', true);
    else if (r.kind === 'conflict') btns = b('reread', '読み直す') + b('seeKept', '入れた内容を見る', true);
    else btns = b('seeInput', '直す') + '<button type="button" class="p-btn sec" data-a="go" data-to="#/">ホームへ</button>';
    NpUi.mount(NpUi.header('工事日報')
      + '<div class="p-done"><div class="p-okc ng">' + NpUi.icon('ng') + '</div><h5>送れませんでした</h5>' + p
      + '<div class="p-err" role="alert">' + U.esc(r.message) + '</div>'
      + '<p>' + (r.kept ? '入れた内容は、この携帯に残してあります。' : '入れた内容は、この画面を閉じるまで残っています。') + '</p>'
      + '<div class="p-btns">' + btns + '</div></div>');
  },

  // ================= 残した内容を見る（読むだけ） =================
  showKept(siteId, date) {
    const U = NpUtil;
    const kept = NpKeep.get('nippo', this.keepId(siteId, date));
    if (!kept || !kept.d) { NpApp.go(this.dayHash(siteId, date), true); return; }
    this.view = 'kept';
    // いま持っている入力が、残した内容と同じ元（送れなかった入力そのもの）なら手放す。
    // 入力の画面へ戻ったときに、Salesforce の今の内容を読み直すため（残した内容は消さない）。
    // 読み直したあとに打ち直している入力は、そのまま持っておく。
    const cur = this.d;
    if (cur && cur.siteId === siteId && cur.date === date
      && (cur.id || null) === (kept.base.id || null) && (cur.version || null) === (kept.base.version || null)) {
      this.d = null;
      this.dirty = false;
    }
    NpUi.mount(NpUi.header('入れた内容', this.dayHash(siteId, date))
      + '<div class="p-bd"><div class="p-lb">' + U.mdhm(kept.savedAt) + ' に、この携帯に残した内容です（読むだけ）。</div>'
      + this.summaryHtml(kept.d, kept.siteName || '')
      + '<button type="button" class="p-btn sec" data-a="dropKept" data-site="' + U.esc(siteId) + '" data-date="' + U.esc(date) + '">残した内容を消す</button></div>');
  },
};

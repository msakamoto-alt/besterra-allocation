/**
 * nippo-mitate.js - 見立ての応答（Salesforce の受け口ができるまでの代わり）
 *
 * 工事日報：Salesforce の工事日報の保存の口（KoujiNippoSheet の load／saveDays／addMachine／unhideCompany）と
 *           同じ形（Sheet・DayRow・Cell・McCount・Machine・Kind）で返し、同じ決まり・同じ文言で止める。
 * ヒヤリハット神社：2026-12-01 の画面の見本 4 章の形。器と受け口は未定なので、止める文言と玉の色・一言は仮のもの。
 *
 * ここに入っている社名・人名・工事名・文は、すべて架空（このリポジトリは公開）。
 * データはブラウザのタブを閉じるまでの置き場（sessionStorage）に持つ。Salesforce にも Supabase にも何も送らない。
 */
const NpMitate = {
  DB_KEY: 'mitate.db',
  SELF: 'u-self',
  selfName: '現場 太郎',
  /** 次に送ったときの応答： futsu＝ふつう／tsunagaranai＝つながらない／saki＝ほかの人が先に更新（1 回使うと futsu に戻る） */
  nextSend: 'futsu',
  db: null,

  // ---- Salesforce の側の決まり（KoujiNippoService・KoujiNippoSheet の値） ----
  KIND_STAFF: 'ベステラ社員',
  KIND_DISPATCH: 'ベステラ（派遣）',
  KIND_COMPANY: '協力会社',
  ST_DRAFT: '作成中',
  ST_DONE: '提出済',
  SRC_APP: 'アプリ',
  MAX_NINKU: 999.5,
  MAX_COUNT: 999,
  MAX_DAYS: 400,
  LONG_MAX: 2000,
  GIST_MAX: 40,
  MEMO_MAX: 255,
  ERR_SHOW: 8,
  WEATHER: ['晴', '曇', '雨', '雪'],
  KOUSHU: ['共通仮設', '直接仮設', '保温材撤去作業（アスベスト）', '保温材撤去作業（ノンアス）', '除染作業（有害物）',
    '吊取解体', '重機解体', '杭抜き', '整地・土木作業', 'その他（外注）'],

  // ---- ヒヤリハット神社（仮の値） ----
  HIYARI_STATE_NEW: '確認・対話中',
  HIYARI_AMOUNTS: [100, 500, 1000],
  BALLS: [
    { color: 'gold', name: '金', line: 'その気づきが、次の事故を止めます。' },
    { color: 'blue', name: '青', line: '小さな違和感が、いちばんの手がかりです。' },
    { color: 'red', name: '赤', line: '声に出してくれて、ありがとうございます。' },
    { color: 'green', name: '緑', line: '現場の目が、段取りを良くします。' },
    { color: 'white', name: '白', line: '今日も無事に帰りましょう。' },
  ],

  // ================= 時計・置き場 =================
  now() { return Date.now(); },
  today() { return NpUtil.iso(new Date()); },

  load() {
    if (this.db) return this.db;
    this.db = NpStore.get(this.DB_KEY, true) || this.seed();
    return this.db;
  },
  commit() { NpStore.set(this.DB_KEY, this.db, true); },
  reset() {
    NpStore.del(this.DB_KEY, true);
    this.db = null;
    this.nextSend = 'futsu';
    this.load();
    this.commit();
  },
  newId(pre) { this.db.seq += 1; return pre + '-' + this.db.seq; },

  // ================= 初めのデータ（架空） =================
  seed() {
    const U = NpUtil;
    const t = this.today();
    const at = (off, h, m) => { const d = U.parse(U.addDays(t, off)); d.setHours(h, m, 0, 0); return d.getTime(); };
    const notAfterNow = (ts, slackMin) => Math.min(ts, Date.now() - slackMin * 60000);
    const S = this.KIND_STAFF, C = this.KIND_COMPANY;
    const gen = '発電機又は発電装置付き機械';
    const y = U.addDays(t, -1);
    const hAt = notAfterNow(at(0, 13, 40), 30);
    const db = {
      seq: 100,
      ball: 0,
      users: [
        { id: 'u-self', name: null }, { id: 'u-02', name: '工事 次郎' }, { id: 'u-03', name: '安全 花子' },
        { id: 'u-04', name: '解体 三郎' }, { id: 'u-05', name: '重機 四郎' }, { id: 'u-06', name: '設備 さくら' }, { id: 'u-07', name: '足場 健' },
      ],
      accounts: [
        { id: 'a-01', name: '〇〇解体工業', kana: 'マルマルカイタイコウギョウ', oldName: '', active: true },
        { id: 'a-02', name: '△△運輸', kana: 'サンカクウンユ', oldName: '', active: true },
        { id: 'a-03', name: '□□足場工業 株式会社', kana: 'シカクアシバコウギョウ', oldName: '', active: true },
        { id: 'a-04', name: '株式会社 ◇◇仮設', kana: 'ヒシガタカセツ', oldName: '◇◇足場リース', active: true },
        { id: 'a-05', name: '有限会社 ☆☆足場', kana: 'ホシアシバ', oldName: '', active: false },
        { id: 'a-06', name: '▽▽重機 株式会社', kana: 'ギャクサンカクジュウキ', oldName: '', active: true },
        { id: 'a-07', name: '◎◎産業 株式会社', kana: 'ニジュウマルサンギョウ', oldName: '', active: true },
      ],
      kinds: [
        { name: '油圧ショベル', unit: '㎥' }, { name: 'クローラークレーン', unit: 't' }, { name: 'ラフタークレーン', unit: 't' },
        { name: '高所作業車', unit: 'm' }, { name: gen, unit: 'kVA' }, { name: '空気圧縮機', unit: '㎥/min' },
        { name: 'ダンプトラック', unit: 't' }, { name: '散水車', unit: '' },
      ],
      sites: [
        {
          id: 'c-01', name: '〇〇化学 西工場 プラント撤去工事', ankenNo: 'AN1900001', start: U.addDays(t, -57), end: U.addDays(t, 120),
          mine: true, recent: false, staff: ['u-self', 'u-02', 'u-03'],
          companies: [{ id: 'a-01', inBudget: true }, { id: 'a-02', inBudget: true }], hiddenCompanies: ['a-06'],
          machines: [
            { id: 'm-01', kind: '油圧ショベル', specValue: 0.7, specUnit: '㎥', memo: '', hidden: false },
            { id: 'm-02', kind: 'クローラークレーン', specValue: 100, specUnit: 't', memo: '', hidden: false },
            { id: 'm-03', kind: '高所作業車', specValue: 12, specUnit: 'm', memo: '', hidden: false },
          ],
        },
        {
          id: 'c-02', name: '倉庫棟 解体工事', ankenNo: 'AN1900002', start: U.addDays(t, -22), end: U.addDays(t, 59),
          mine: true, recent: false, staff: ['u-self', 'u-02'],
          companies: [{ id: 'a-01', inBudget: true }, { id: 'a-03', inBudget: true }], hiddenCompanies: [],
          machines: [
            { id: 'm-04', kind: '油圧ショベル', specValue: 0.45, specUnit: '㎥', memo: '', hidden: false },
            { id: 'm-05', kind: gen, specValue: 45, specUnit: 'kVA', memo: '', hidden: false },
          ],
        },
        {
          id: 'c-03', name: '△△製鉄所 第3炉 解体工事', ankenNo: 'AN1900003', start: U.addDays(t, -120), end: U.addDays(t, 24),
          mine: false, recent: true, staff: ['u-self', 'u-03', 'u-04'],
          companies: [{ id: 'a-06', inBudget: true }, { id: 'a-02', inBudget: true }], hiddenCompanies: [],
          machines: [
            { id: 'm-06', kind: '油圧ショベル', specValue: 1.2, specUnit: '㎥', memo: '', hidden: false },
            { id: 'm-07', kind: gen, specValue: 25, specUnit: 'kVA', memo: '', hidden: false },
            { id: 'm-08', kind: gen, specValue: 60, specUnit: 'kVA', memo: '', hidden: false },
            { id: 'm-09', kind: gen, specValue: 100, specUnit: 'kVA', memo: '', hidden: false },
            { id: 'm-10', kind: 'クローラークレーン', specValue: 200, specUnit: 't', memo: '', hidden: false },
          ],
        },
        {
          id: 'c-04', name: '□□物流センター 解体工事', ankenNo: 'AN1900004', start: U.addDays(t, -10), end: U.addDays(t, 80),
          mine: false, recent: false, staff: ['u-05'], companies: [], hiddenCompanies: [], machines: [],
        },
      ],
      days: {},
      hiyari: [
        {
          id: 'h-01', siteId: 'c-01', mine: true, anonymous: false, categories: ['近道行為・手順スキップ（動線見直し）'],
          memo: '正規の昇降階段が遠回りになるため、資材置場の横をショートカットして通っている作業員がいた',
          amount: 500, state: '確認・対話中', acceptedAt: hAt, likeCount: 0, hasPhoto: false, requestId: 'seed-1', openedAt: hAt,
          messages: [
            { who: 'me', dept: '', at: hAt, text: 'あそこ正規ルートだとぐるっと3分かかるので、つい近道したくなる気持ちも分かります。' },
            { who: 'them', dept: '工事企画室', at: Math.max(hAt + 60000, notAfterNow(at(0, 15, 5), 5)), text: 'これ良い視点ですね！怒るのではなく、仮設階段の増設か動線短縮できるか職長と相談中です。' },
          ],
        },
        {
          id: 'h-02', siteId: 'c-03', mine: true, anonymous: false, categories: ['段取り・図面のズレ'],
          memo: '3階の配管、図面より低くて頭ぶつけそうになった',
          amount: 1000, state: '改善完了', acceptedAt: at(-14, 8, 30), likeCount: 3, hasPhoto: false, requestId: 'seed-2', openedAt: at(-13, 12, 0),
          messages: [
            { who: 'them', dept: '工事企画室', at: at(-13, 10, 0), text: '配管の高さを測り直して、図面を直しました。頭上注意の表示も付けています。' },
          ],
        },
      ],
    };
    const put = (cid, date, o) => {
      db.seq += 1;
      const d = Object.assign({
        id: 'd-' + db.seq, reportDate: date, status: this.ST_DONE, weather: '', restDay: false, restOverride: false,
        am: '', pm: '', ot: '', gist: '', scrapTrucks: null, nextDayPlan: '', noteToManager: '', rows: [], machines: [],
        by: 'u-02', inputSource: 'SF画面',
      }, o);
      d.rows.forEach((r) => { db.seq += 1; r.id = 'r-' + db.seq; });
      db.days[cid + '|' + date] = d;
    };
    // 前の日（「前の日を写す」の元になる日）
    put('c-01', y, {
      by: 'u-self', editedAt: at(-1, 17, 30), weather: '晴', scrapTrucks: 2,
      am: '1 号棟 1 階の配管の撤去。', pm: '1 号棟の架台の吊り取り解体。', nextDayPlan: '2 号棟 2 階の配管の撤去に入る。',
      rows: [
        { kind: S, staffId: 'u-self', ninku: 1, stay: false }, { kind: S, staffId: 'u-02', ninku: 1, stay: true }, { kind: S, staffId: 'u-03', ninku: 0.5, stay: false },
        { kind: C, companyId: 'a-01', koushu: '重機解体', ninku: 4 }, { kind: C, companyId: 'a-01', koushu: '吊取解体', ninku: 2 },
        { kind: C, companyId: 'a-02', koushu: 'その他（外注）', ninku: 1 },
      ],
      machines: [{ machineId: 'm-01', count: 2 }, { machineId: 'm-02', count: 1 }],
    });
    // 今日の分を、ほかの人が先に入れてある現場
    put('c-02', t, {
      editedAt: notAfterNow(at(0, 8, 10), 30), weather: '曇', am: '基礎の斫り。',
      rows: [{ kind: S, staffId: 'u-02', ninku: 1, stay: false }, { kind: C, companyId: 'a-01', koushu: '重機解体', ninku: 3 }],
      machines: [{ machineId: 'm-04', count: 1 }],
    });
    put('c-03', t, {
      editedAt: notAfterNow(at(0, 7, 50), 40), status: this.ST_DRAFT,
      rows: [{ kind: S, staffId: 'u-03', ninku: 1, stay: false }],
    });
    Object.keys(db.days).forEach((k) => { db.days[k].restOverride = this.isHoliday(db.days[k].reportDate); });
    return db;
  },

  // ================= 引く =================
  site(id) { return this.load().sites.find((s) => s.id === id) || null; },
  user(id) { return this.load().users.find((u) => u.id === id) || null; },
  account(id) { return this.load().accounts.find((a) => a.id === id) || null; },
  nameOf(userId) {
    const u = this.user(userId);
    if (!u) return '';
    return u.id === this.SELF ? this.selfName : u.name;
  },
  manSum(day) { return (day.rows || []).reduce((s, r) => s + (Number(r.ninku) || 0), 0); },

  /** 祝日（見立て）。日付の決まっている祝日だけ。Salesforce では組織の「休日」の登録から返る */
  holidaysAround(date) {
    const y = NpUtil.parse(date).getFullYear();
    const md = ['01-01', '02-11', '02-23', '04-29', '05-03', '05-04', '05-05', '08-11', '11-03', '11-23'];
    const out = [];
    [y - 1, y, y + 1].forEach((yy) => md.forEach((x) => out.push(yy + '-' + x)));
    return out;
  },
  isHoliday(date) {
    return NpUtil.parse(date).getDay() === 0 || this.holidaysAround(date).indexOf(date) >= 0;
  },
  /** 天候の候補（見立て）。Salesforce では気象の記録から係が入れる。今日は「晴」 */
  candidateOf(date) {
    if (date > this.today() || date < NpUtil.addDays(this.today(), -14)) return null;
    if (date === this.today()) return '晴';
    return ['晴', '曇', '晴', '雨'][NpUtil.parse(date).getDate() % 4];
  },
  specsOf(kindName) {
    const set = [];
    this.load().sites.forEach((s) => s.machines.forEach((m) => {
      if (m.kind === kindName && m.specValue != null && set.indexOf(m.specValue) < 0) set.push(m.specValue);
    }));
    return set.sort((a, b) => a - b).slice(0, 30);
  },

  statusOn(cid, date) {
    const d = this.load().days[cid + '|' + date];
    return d ? d.status : '未入力';
  },

  // ================= 工事日報：読む =================
  /** 工事の一覧（自分の現場・最近入れた工事・探した結果）と、今日の日報の状態 */
  sites(q) {
    const t = this.today();
    const view = (s) => ({ id: s.id, name: s.name, ankenNo: s.ankenNo, startDate: s.start, endDate: s.end, todayStatus: this.statusOn(s.id, t) });
    const all = this.load().sites;
    const out = { today: t, mine: all.filter((s) => s.mine).map(view), recent: all.filter((s) => !s.mine && s.recent).map(view), found: null };
    const key = NpUtil.norm(q);
    if (key) out.found = all.filter((s) => NpUtil.norm(s.name).indexOf(key) >= 0 || NpUtil.norm(s.ankenNo).indexOf(key) >= 0).map(view);
    return out;
  },

  dayRow(d) {
    return {
      id: d.id, reportDate: d.reportDate, version: String(d.editedAt), weather: d.weather || null, status: d.status,
      restDay: !!d.restDay, restOverride: !!d.restOverride, am: d.am || '', pm: d.pm || '', ot: d.ot || '',
      legacyWork: '', gist: d.gist || '', gistSource: d.gist ? '手入力' : null, gistPending: false,
      scrapTrucks: d.scrapTrucks == null ? null : d.scrapTrucks, nextDayPlan: d.nextDayPlan || '', noteToManager: d.noteToManager || '',
      rows: d.rows.map((r) => ({
        id: r.id, kind: r.kind, staffId: r.staffId || null, companyId: r.companyId || null, koushu: r.koushu || null,
        workingType: null, legacyType: null, ninku: r.ninku, stay: !!r.stay, keep: false,
      })),
      machines: d.machines.map((m) => ({ machineId: m.machineId, count: m.count })),
      legacyMachines: '', legacyNote: '', sameDayCount: 1, lastModifiedBy: this.nameOf(d.by), fileCount: 0,
    };
  },

  /** その日の日報と、写す元の日（その日より前で、人数の入っているいちばん新しい日）を返す */
  sheet(cid, date) {
    const s = this.site(cid);
    if (!s) throw new Error('工事が見つかりません。');
    const all = this.db.days;
    const day = all[cid + '|' + date] || null;
    let prev = null;
    Object.keys(all).forEach((k) => {
      const x = all[k];
      if (k.indexOf(cid + '|') !== 0 || x.reportDate >= date || this.manSum(x) <= 0) return;
      if (!prev || x.reportDate > prev.reportDate) prev = x;
    });
    const used = [prev, day].filter(Boolean);
    const staffIds = s.staff.slice();
    used.forEach((x) => x.rows.forEach((r) => { if (r.kind === this.KIND_STAFF && r.staffId && staffIds.indexOf(r.staffId) < 0) staffIds.push(r.staffId); }));
    const cand = {};
    const c = this.candidateOf(date);
    if (c) cand[date] = c;
    return NpUtil.clone({
      constructionId: s.id, constructionName: s.name, ankenNo: s.ankenNo, startDate: s.start, endDate: s.end, today: this.today(),
      staff: staffIds.map((id) => ({ id: id, name: this.nameOf(id) })),
      companies: s.companies.map((x) => ({ id: x.id, name: this.account(x.id).name, inBudget: !!x.inBudget })),
      hiddenCompanies: s.hiddenCompanies.map((id) => ({ id: id, name: this.account(id).name, inBudget: false })),
      machines: s.machines.map((m) => ({ id: m.id, kind: m.kind, specValue: m.specValue, specUnit: m.specUnit, memo: m.memo, legacySlot: null, hidden: !!m.hidden })),
      kinds: this.db.kinds.map((k) => ({ name: k.name, unit: k.unit, specs: this.specsOf(k.name) })),
      koushu: this.KOUSHU.slice(), weather: this.WEATHER.slice(), holidays: this.holidaysAround(date), weatherCandidates: cand,
      days: used.map((x) => this.dayRow(x)),
    });
  },

  // ================= 工事日報：保存（KoujiNippoSheet.saveDays と同じ決まり・同じ文言） =================
  saveDays(cid, payload) {
    const U = NpUtil;
    const s = this.site(cid);
    if (!s) throw new Error('工事が見つかりません。');
    const days = U.clone(payload) || [];
    if (days.length > this.MAX_DAYS) throw new Error('1 回に保存できるのは 400 日ぶんまでです。');
    const all = this.db.days;
    const today = this.today();
    const errs = [];
    const seen = {};
    const plan = [];
    const len = (x) => (x == null ? 0 : String(x).length);
    days.forEach((d) => {
      if (!d.reportDate || !U.isDate(d.reportDate)) { errs.push('日付の無い日があります。'); return; }
      const at = U.md(d.reportDate) + '：';
      if (seen[d.reportDate]) { errs.push(at + '同じ日が 2 回送られています。'); return; }
      seen[d.reportDate] = true;
      const key = cid + '|' + d.reportDate;
      const cur = all[key] || null;
      if (d.id) {
        const hitKey = Object.keys(all).find((k) => all[k].id === d.id);
        if (!hitKey) { errs.push(at + 'この日報は見つかりません（削除された可能性があります）。画面を読み直してください。'); return; }
        if (hitKey !== key) { errs.push(at + '日報の工事か日付が一致しません。画面を読み直してください。'); return; }
        if (String(cur.editedAt) !== String(d.version)) { errs.push(at + '読み込んだあとに、ほかの人がこの日の日報を更新しました。画面を読み直してから、もう一度入れてください。'); return; }
      } else if (cur) {
        errs.push(at + '読み込んだあとに、ほかの人がこの日の日報を登録しました。画面を読み直してから、もう一度入れてください。');
        return;
      }
      if (d.reportDate > today) { errs.push(at + '先の日付の日報は保存できません。'); return; }

      const rows = (d.rows || []).filter((r) => r.keep || (r.ninku != null && Number(r.ninku) !== 0));
      const mcs = (d.machines || []).filter((m) => m.count != null && Number(m.count) !== 0);
      const hasWork = !U.blank(d.am) || !U.blank(d.pm) || !U.blank(d.ot);
      const empty = !rows.length && !mcs.length && !hasWork && U.blank(d.weather) && U.blank(d.gist)
        && !(Number(d.scrapTrucks) > 0) && U.blank(d.nextDayPlan) && U.blank(d.noteToManager) && !d.restDay && !d.restOverride;
      if (d.remove === true || empty) { plan.push({ key: key, del: true }); return; }

      if (!U.blank(d.weather) && this.WEATHER.indexOf(d.weather) < 0) errs.push(at + '天候が選択肢にありません（' + d.weather + '）。');
      if (!U.blank(d.status) && d.status !== this.ST_DRAFT && d.status !== this.ST_DONE) errs.push(at + '状態が正しくありません。');
      if (len(d.am) > this.LONG_MAX || len(d.pm) > this.LONG_MAX || len(d.ot) > this.LONG_MAX) errs.push(at + '作業内容は 1 つの欄 2000 字までです。');
      if (len(d.nextDayPlan) > this.LONG_MAX) errs.push(at + '明日の予定は 2000 字までです。');
      if (len(d.noteToManager) > this.LONG_MAX) errs.push(at + '所長への連絡は 2000 字までです。');
      if (len(d.gist) > this.GIST_MAX) errs.push(at + '要点は 40 字までです。');
      if (d.scrapTrucks != null) {
        const st = Number(d.scrapTrucks);
        if (!(st >= 0 && st <= this.MAX_COUNT) || !Number.isInteger(st)) errs.push(at + '有価物搬出の台数は 0〜999 です。');
      }
      if (d.restDay && (rows.length || mcs.length || hasWork)) errs.push(at + '入力のある日は休工日にできません。');
      if (d.restDay && d.restOverride) errs.push(at + '休工日の指定が正しくありません。');

      const staffSeen = {};
      rows.forEach((r) => {
        if (r.keep) return;
        if (r.id && !(cur && cur.rows.some((x) => x.id === r.id))) { errs.push(at + '明細の行がこの日報のものではありません。画面を読み直してください。'); return; }
        if ([this.KIND_STAFF, this.KIND_DISPATCH, this.KIND_COMPANY].indexOf(r.kind) < 0) { errs.push(at + '種別が正しくない行があります（' + r.kind + '）。'); return; }
        const n = Number(r.ninku);
        if (!(n > 0)) { errs.push(at + '人工は 0 より大きい数にしてください。'); return; }
        if (n > this.MAX_NINKU) { errs.push(at + '人工が大きすぎます（' + U.num(n) + '）。'); return; }
        if (!U.isHalfStep(n)) { errs.push(at + '人工は 0.5 刻みで入れてください（' + n + '）。'); return; }
        if (r.kind === this.KIND_STAFF) {
          if (!r.staffId || !this.user(r.staffId)) { errs.push(at + '社員の指定が正しくない行があります。'); return; }
          if (staffSeen[r.staffId]) { errs.push(at + '同じ社員が 2 行あります。'); return; }
          staffSeen[r.staffId] = true;
          if (n > 1) errs.push(at + '社員は 1 人 1 日 1 人工までです。');
        } else if (r.kind === this.KIND_COMPANY) {
          if (!r.companyId || !this.account(r.companyId)) { errs.push(at + '協力会社の指定が正しくない行があります。'); return; }
          if (!U.blank(r.koushu) && this.KOUSHU.indexOf(r.koushu) < 0) errs.push(at + '工種が選択肢にありません（' + r.koushu + '）。');
        }
      });
      const mcSeen = {};
      mcs.forEach((m) => {
        if (!s.machines.some((x) => x.id === m.machineId)) { errs.push(at + 'この現場の機械ではない列があります。画面を読み直してください。'); return; }
        if (mcSeen[m.machineId]) { errs.push(at + '同じ機械が 2 回送られています。'); return; }
        mcSeen[m.machineId] = true;
        const c = Number(m.count);
        if (!(c >= 0 && c <= this.MAX_COUNT) || !Number.isInteger(c)) errs.push(at + '機械の台数は 0〜999 です。');
      });
      plan.push({ key: key, d: d, rows: rows, mcs: mcs, cur: cur });
    });
    if (errs.length) {
      const shown = errs.slice(0, this.ERR_SHOW);
      if (errs.length > shown.length) shown.push('…ほか ' + (errs.length - shown.length) + ' 件');
      throw new Error(shown.join('\n'));
    }

    // ここまで止まらなければ、全部まとめて入れる（1 つでも止まれば何も入れない）
    let lastAt = null;
    plan.forEach((p) => {
      if (p.del) { delete all[p.key]; return; }
      const d = p.d;
      const rec = p.cur || { id: this.newId('d'), reportDate: d.reportDate, inputSource: this.SRC_APP, gist: '' };
      const stamp = Math.max(this.now(), (p.cur ? Number(p.cur.editedAt) : 0) + 1);
      rec.editedAt = stamp;
      rec.status = U.blank(d.status) ? (p.cur && p.cur.status ? p.cur.status : this.ST_DONE) : d.status;
      rec.weather = U.blank(d.weather) ? '' : d.weather;
      rec.restDay = !!d.restDay;
      rec.restOverride = !!d.restOverride;
      rec.am = d.am || ''; rec.pm = d.pm || ''; rec.ot = d.ot || '';
      rec.gist = d.gist || '';
      rec.scrapTrucks = Number(d.scrapTrucks) > 0 ? Number(d.scrapTrucks) : null;
      rec.nextDayPlan = d.nextDayPlan || '';
      rec.noteToManager = d.noteToManager || '';
      rec.rows = p.rows.filter((r) => !r.keep).map((r) => ({
        id: r.id || this.newId('r'), kind: r.kind, staffId: r.staffId || null, companyId: r.companyId || null,
        koushu: r.koushu || null, ninku: Number(r.ninku), stay: r.kind === this.KIND_STAFF ? !!r.stay : false,
      }));
      rec.machines = p.mcs.map((m) => ({ machineId: m.machineId, count: Number(m.count) }));
      rec.by = this.SELF;
      all[p.key] = rec;
      lastAt = stamp;
      // 人数の入った協力会社は、この現場の列として残る（見本 2-9「人数を入れて送ると、この会社が残ります」）
      rec.rows.forEach((r) => {
        if (r.kind !== this.KIND_COMPANY || s.companies.some((x) => x.id === r.companyId)) return;
        s.companies.push({ id: r.companyId, inBudget: false });
        const hi = s.hiddenCompanies.indexOf(r.companyId);
        if (hi >= 0) s.hiddenCompanies.splice(hi, 1);
      });
    });
    if (!s.mine) s.recent = true;
    this.commit();
    return lastAt;
  },

  /** アプリの入口：その日 1 日ぶんを保存して、その日（と写す元の日）を返す */
  saveDay(cid, dayRow) {
    const savedAt = this.saveDays(cid, [dayRow]);
    return { savedAt: savedAt, sheet: this.sheet(cid, dayRow.reportDate) };
  },

  /** 「ほかの人が先に更新」の見立て：送る直前に、工事 次郎がその日の日報を入れた・直したことにする */
  simulateOther(cid, date) {
    const all = this.load().days;
    const key = cid + '|' + date;
    const cur = all[key];
    if (cur) {
      cur.weather = cur.weather === '曇' ? '雨' : '曇';
      cur.editedAt = Math.max(this.now(), Number(cur.editedAt) + 1);
      cur.by = 'u-02';
    } else {
      all[key] = {
        id: this.newId('d'), reportDate: date, editedAt: this.now(), status: this.ST_DRAFT, weather: '曇', restDay: false,
        restOverride: this.isHoliday(date), am: '', pm: '', ot: '', gist: '', scrapTrucks: null, nextDayPlan: '', noteToManager: '',
        rows: [{ id: this.newId('r'), kind: this.KIND_STAFF, staffId: 'u-02', companyId: null, koushu: null, ninku: 1, stay: false }],
        machines: [], by: 'u-02', inputSource: 'SF画面',
      };
    }
    this.commit();
  },

  // ================= 工事日報：足す =================
  /** KoujiNippoSheet.addMachine と同じ決まり・同じ文言 */
  addMachine(cid, kind, specValue, memo) {
    const s = this.site(cid);
    if (!s) throw new Error('工事が見つかりません。');
    const k = this.db.kinds.find((x) => x.name === kind);
    if (!k) throw new Error('機械名を一覧から選んでください。');
    let spec = null;
    if (k.unit) {
      spec = specValue == null || specValue === '' ? null : Number(specValue);
      if (spec == null || !(spec > 0)) throw new Error('規格の数字を入れてください（' + k.unit + '）。');
      if (spec > 999999) throw new Error('規格の数字が大きすぎます。');
    }
    const m = String(memo == null ? '' : memo).trim();
    if (m.length > this.MEMO_MAX) throw new Error('補足は 255 字までです。');
    if (s.machines.some((x) => x.kind === kind && x.specValue === spec && (x.memo || '') === m)) throw new Error('同じ機械の列がもうあります。');
    const row = { id: this.newId('m'), kind: kind, specValue: spec, specUnit: k.unit || '', memo: m, hidden: false };
    s.machines.push(row);
    this.commit();
    return { id: row.id, kind: row.kind, specValue: row.specValue, specUnit: row.specUnit, memo: row.memo, legacySlot: null, hidden: false };
  },

  unhideCompany(cid, companyId) {
    const s = this.site(cid);
    if (!s) throw new Error('工事が見つかりません。');
    const i = s.hiddenCompanies.indexOf(companyId);
    if (i >= 0) {
      s.hiddenCompanies.splice(i, 1);
      if (!s.companies.some((x) => x.id === companyId)) s.companies.push({ id: companyId, inBudget: false });
      this.commit();
    }
    return true;
  },

  /** 取引先を、社名の一部・カナ・旧社名で探す（CompanySearchController.listAccounts の行の形） */
  searchCompanies(q) {
    const key = NpUtil.norm(q);
    if (!key) return [];
    const out = [];
    this.load().accounts.forEach((a) => {
      const inName = NpUtil.norm(a.name).indexOf(key) >= 0;
      const inKana = NpUtil.norm(a.kana).indexOf(key) >= 0;
      const inOld = !!a.oldName && NpUtil.norm(a.oldName).indexOf(key) >= 0;
      if (inName || inKana || inOld) out.push({ id: a.id, name: a.name, kana: a.kana, oldName: a.oldName, active: a.active, byOldName: !inName && !inKana && inOld });
    });
    return out.slice(0, 20);
  },

  /** 社員を、名前の一部で探す */
  searchStaff(q) {
    const key = NpUtil.norm(q);
    if (!key) return [];
    return this.load().users
      .map((u) => ({ id: u.id, name: this.nameOf(u.id) }))
      .filter((u) => NpUtil.norm(u.name).indexOf(key) >= 0)
      .slice(0, 20);
  },

  // ================= ホーム =================
  home() {
    const t = this.today();
    const isToday = (ts) => NpUtil.iso(new Date(ts)) === t;
    const recs = [];
    const all = this.load().days;
    Object.keys(all).forEach((k) => {
      const d = all[k];
      if (d.by !== this.SELF || !isToday(d.editedAt)) return;
      recs.push({ at: d.editedAt, kind: 'nippo', siteName: this.site(k.split('|')[0]).name, status: d.status });
    });
    this.db.hiyari.forEach((h) => {
      if (h.mine && isToday(h.acceptedAt)) recs.push({ at: h.acceptedAt, kind: 'hiyari', siteName: this.site(h.siteId).name, status: '奉納済み' });
    });
    recs.sort((a, b) => b.at - a.at);
    return { today: t, newReplies: this.db.hiyari.reduce((n, h) => n + (h.mine ? this.newRepliesOf(h) : 0), 0), records: recs };
  },

  // ================= ヒヤリハット神社 =================
  newRepliesOf(h) { return h.messages.filter((m) => m.who === 'them' && m.at > (h.openedAt || 0)).length; },

  /** 報告を 1 件受ける。同じ番号（requestId）の送り直しは、前の受付をそのまま返す */
  hiyariSend(p) {
    const db = this.load();
    const dup = db.hiyari.find((h) => h.requestId && h.requestId === p.requestId);
    if (dup) return { id: dup.id, acceptedAt: dup.acceptedAt, ball: dup.ball };
    if (!this.site(p.siteId)) throw new Error('現場が見つかりません。');
    if (this.HIYARI_AMOUNTS.indexOf(Number(p.amount)) < 0) throw new Error('お賽銭の額が正しくありません。');
    const at = this.now();
    const ball = this.BALLS[db.ball % this.BALLS.length];
    db.ball += 1;
    const h = {
      id: this.newId('h'), siteId: p.siteId, mine: true, anonymous: !!p.anonymous, categories: (p.categories || []).slice(),
      memo: p.memo || '', amount: Number(p.amount), state: this.HIYARI_STATE_NEW, acceptedAt: at, likeCount: 0,
      hasPhoto: !!p.photo, requestId: p.requestId || null, openedAt: at, messages: [], ball: ball,
    };
    if (!NpUtil.blank(p.comment)) h.messages.push({ who: 'me', dept: '', at: at, text: String(p.comment) });
    db.hiyari.push(h);
    this.commit();
    return { id: h.id, acceptedAt: at, ball: ball };
  },

  hiyariMine() {
    return this.load().hiyari.filter((h) => h.mine).sort((a, b) => b.acceptedAt - a.acceptedAt).map((h) => ({
      id: h.id, acceptedAt: h.acceptedAt, siteName: this.site(h.siteId).name, memo: h.memo, categories: h.categories.slice(),
      amount: h.amount, state: h.state, newReplies: this.newRepliesOf(h), likeCount: h.likeCount,
    }));
  },

  /** 1 件を開く。開いた時刻を残す（ホームの「返事 n」は、最後に開いたあとに付いた返事の数） */
  hiyariGet(id) {
    const h = this.load().hiyari.find((x) => x.id === id && x.mine);
    if (!h) throw new Error('報告が見つかりません。');
    h.openedAt = this.now();
    this.commit();
    return NpUtil.clone({
      id: h.id, acceptedAt: h.acceptedAt, siteName: this.site(h.siteId).name, categories: h.categories, memo: h.memo,
      amount: h.amount, state: h.state, messages: h.messages,
    });
  },

  hiyariReply(id, text) {
    const h = this.load().hiyari.find((x) => x.id === id && x.mine);
    if (!h) throw new Error('報告が見つかりません。');
    const m = { who: 'me', dept: '', at: this.now(), text: String(text) };
    h.messages.push(m);
    h.openedAt = m.at;
    this.commit();
    return NpUtil.clone(m);
  },
};

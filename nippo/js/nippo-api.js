/**
 * nippo-api.js - 画面が呼ぶ口（携帯 → 統合管理ツール → Salesforce の「統合管理ツール」の手前まで）
 *
 * 画面はこの NpApi だけを呼ぶ。いまの行き先は見立ての応答（NpMitate）。
 * Salesforce の受け口と Edge Function ができたら、backend を切り替えて、同じ名前・同じ形の応答を
 * Sync.getSupabase().functions.invoke(...) から返す（画面は変えない）。
 *
 * 返し方：どの口も Promise。うまくいけば中身を返す。止まったら { kind, message } を投げる。
 *   kind = 'network'  … つながらない（文はこのアプリのもの）
 *          'conflict' … ほかの人が先に登録・更新した（Salesforce の文に「読み直し」がある）
 *          'rule'     … 決まりで止まった（Salesforce の文をそのまま）
 */
const NpApi = {
  backend: 'mitate',
  DELAY_MS: 220,
  NET_MSG: '通信が届きませんでした。電波の良い所で、もう一度お試しください。',

  isMitate() { return this.backend === 'mitate'; },

  _fail(e) {
    if (e && e.kind) return e;
    const msg = (e && e.message) || '処理できませんでした。';
    return { kind: /読み直し/.test(msg) ? 'conflict' : 'rule', message: msg };
  },

  /** 見立ての応答を、通信と同じ間合いで返す。send＝送る呼び出し（「次に送るときの応答」の切り替えが効く） */
  async _mitate(fn, opt) {
    await NpUtil.wait(this.DELAY_MS);
    NpMitate.load();
    if (opt && opt.send) {
      const mode = NpMitate.nextSend;
      if (mode === 'tsunagaranai') {
        NpMitate.nextSend = 'futsu';
        throw { kind: 'network', message: this.NET_MSG };
      }
      if (mode === 'saki' && opt.other) {
        NpMitate.nextSend = 'futsu';
        opt.other();
      }
    }
    try { return fn(); } catch (e) { throw this._fail(e); }
  },

  // ---- ホーム ----
  home() { return this._mitate(() => NpMitate.home()); },

  // ---- 工事日報 ----
  /** 工事の一覧。q を渡すと found に探した結果が入る */
  sites(q) { return this._mitate(() => NpMitate.sites(q)); },

  /** その日の日報（Sheet の形。days にはその日と、写す元の日だけが入る） */
  sheet(siteId, date) { return this._mitate(() => NpMitate.sheet(siteId, date)); },

  /** その日 1 日ぶんを保存する。dayRow は DayRow の形。返り＝{ savedAt, sheet } */
  saveDay(siteId, dayRow) {
    return this._mitate(() => NpMitate.saveDay(siteId, dayRow), {
      send: true,
      other: () => NpMitate.simulateOther(siteId, dayRow.reportDate),
    });
  },

  addMachine(siteId, kind, specValue, memo) { return this._mitate(() => NpMitate.addMachine(siteId, kind, specValue, memo)); },
  unhideCompany(siteId, companyId) { return this._mitate(() => NpMitate.unhideCompany(siteId, companyId)); },
  searchCompanies(q) { return this._mitate(() => NpMitate.searchCompanies(q)); },
  searchStaff(q) { return this._mitate(() => NpMitate.searchStaff(q)); },

  // ---- ヒヤリハット神社 ----
  /** 報告を 1 件送る。返り＝{ id, acceptedAt, ball:{ color, name, line } } */
  hiyariSend(payload) { return this._mitate(() => NpMitate.hiyariSend(payload), { send: true }); },
  hiyariMine() { return this._mitate(() => NpMitate.hiyariMine()); },
  hiyariGet(id) { return this._mitate(() => NpMitate.hiyariGet(id)); },
  hiyariReply(id, text) { return this._mitate(() => NpMitate.hiyariReply(id, text), { send: true }); },
};

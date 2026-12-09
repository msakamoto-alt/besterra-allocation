/**
 * torihikisaki.js - 取引先管理タブ（取引先マスタ）
 *
 * 画面＝塩田さん画面モック（04_取引先マスタ_画面モック_260812.html）を実DB接続で再現:
 *   左サイド（会社一覧／新規登録・編集／システム連携／変更履歴）＋トップバー（検索 Ctrl K／CSV出力／CSV取込／＋新規登録）
 *   一覧＝表示列の自由選択（106項目・localStorage保存）・50社/ページ
 *   詳細＝ページ遷移型。基本情報（入力形式5種）／取引履歴／変更履歴タブ＋右パネル（AIチェック・支店・口座・連携状況）
 *
 * モックとの意図的な差分（実DBの安全機構・開発ブリーフ§3の要件）:
 *   - モックの即時保存（localStorage）ではなく「未保存バー→💾 保存」で確定（履歴を先に書き、本体失敗時は取り消す）
 *   - 口座5項目・反社は承認制（変更すると未承認へ・本人以外の admin/accounting が承認）＝入力欄はロックし専用カードから申請
 *   - 新規登録は registration_stage='temp'（申請中）で入り、本人以外の承認で 'full'
 *   - 変更履歴は取引先マスタ専用の company_history（統合管理ツールの audit_logs とは別建て・混ぜない）
 *
 * データ＝18テーブル（塩田さん設計 2026-08-12）。閲覧・書込とも admin＋accounting のみ（TAB_ROLES＋RLS）。
 * 開発中は config.local.js の Sync.TORIHIKISAKI_DB で学習用Supabaseへ。未設定なら本体と同じ（本番の形）。
 */
const TorihikisakiView = {
  // ===== データ =====
  rows: null,           // company 全列（初回取得でキャッシュ・一覧と表示列解決の源）
  typesByCid: {},       // company_id -> [type_code]
  codesByCid: {},       // company_id -> {system: code}
  oldCodes: null,       // 旧コード（company_old_code）の全件。null＝表が無い（company_old_code.sql 未実行）＝カード・CSV の列を出さない（2026-11-25）
  detail: null,         // 詳細で開いている会社のテーブル束
  histAll: null,        // 変更履歴（グローバル）ビューのキャッシュ

  // ===== 画面状態 =====
  view: 'list',         // list / detail / new / sys / history
  sel: null,            // 詳細の company_id
  dtab: 'basic',        // 詳細タブ: basic / tx / hist
  fmt: '単票フォーム',   // 入力形式（localStorage）
  fmtFocus: 0,
  listCols: null,       // 一覧の表示列（項目No配列・localStorage）
  filtQ: '',
  page: 0,
  PER: 50,
  colPopOpen: false,
  stateFilter: 'active',   // active / suspended / temp / all（実装側の追加機能・モックには無い）
  typeFilter: '',          // 種別で絞り込み（type_code・空＝すべて）（2026-09-08 坂本さん指示）
  sortNo: null,            // 一覧のソート列（項目No・1＝取引先マスタ番号・null＝並べ替えなし）
  sortDir: 1,              // 1＝昇順 / -1＝降順
  pending: {},          // 詳細の未保存編集 col -> 入力文字列
  autoPaths: {},        // そのうち「自動判定」で入れたパス（履歴のchanged_byに印を付ける）
  autoWhy: {},          // その判定理由（画面の注記に出す） path -> 理由
  apiPaths: {},         // 「APIで補完」で入れて未保存のパス path -> 出所ラベル（履歴の changed_by に印を付ける＝バッジがAPIになる）
  autoNew: {},          // 新規登録フォームで自動判定が入れた値 path -> val
  bankEdit: null,       // 口座の申請フォーム（account_id / 'new' / null）
  busy: false,          // 書込中（二重送信の防止）
  isNew: false,
  newMethod: null,
  newVals: {},          // 新規フォームの入力 col -> 文字列
  newTypes: [],         // 新規フォームの種別（ラベル）
  dupFrom: null,
  dupSeed: null,        // 複製元の値（col -> 生値）
  enrichNotice: null,   // API取得の確からしさを人に伝える文言（名刺の枚数・住所の揺れ）

  LS: { cols: 'tmk_cols', fmt: 'tmk_fmt', theme: 'tmk_theme' },
  FORMATS: ['単票フォーム', '2カラム', 'カード', 'フォーカス', 'Excel風グリッド'],
  NAV: [['list', '▦', '会社一覧'], ['new', '＋', '新規登録・編集'], ['group', '⛓', 'グループ・グループの与信'], ['asc', '🛡', '反社チェック'], ['apichk', '🔄', 'API更新チェック'],
    ['hojin', '🔢', '法人番号の無い会社'], ['bank', '🏦', '銀行マスタ'], ['sys', '⇄', 'システム連携'], ['history', '🕘', '変更履歴'], ['ilog', '📡', '連携ログ']],
  TITLES: { list: '会社一覧', new: '新規登録・編集', group: 'グループ・グループの与信', apichk: 'API更新チェック', hojin: '法人番号の無い会社', bank: '銀行マスタ', sys: 'システム連携', history: '変更履歴', ilog: '連携ログ', detail: '' },

  // ===== Box 埋め込み（2026-08-28 坂本さん指示） =====
  // 対象＝Box `030_財務経理課 / 00_取引先コード`。
  // 🔴実測した構造（2026-08-28・Box Driveのメタデータを全走査）:
  //   ここは**書類の種類ごとの親フォルダ**であり、取引先ごとのフォルダではない。直下は
  //   参考／取引先マスタ構築／取引口座申請書 修正案／取引口座申請書依頼状／取引口座申請書PDF(空)／
  //   回覧済 取引口座申請書他登録資料一式(PDF)／得意先・客先・外注先等の新規取引開始書類／
  //   新規取引開始の際に協力会社等に送付するもの の8つ。
  //   **取引先ごとのフォルダは例外的にしか無い**（コード付きの1社と、社名だけの7社のみ）。
  //   大半の原本は「<取引先コード><社名>　<日付>取引口座申請書.pdf」のように
  //   **ファイル名の先頭に取引先コードを付けて平置き**されている。
  //   → だから「会社ごとにフォルダを埋め込む」設計は成り立たない。フォルダを見せて人が辿るか、
  //     コード/社名で検索するかの2本立てにする。
  // 🔴フォルダIDはBox Driveのローカルメタデータ（sync.db の box_item）から実測して確定（推測していない）。
  //   埋め込みURLは公式の Box Embed 形式（developer.box.com/guides/embed/box-embed）。
  //   実測: /embed/folder/<id> は 200・X-Frame-Options も CSP frame-ancestors も無し＝iframe可。
  //   未サインインでもiframe内にBox専用サインインが出るだけで、親フレームは乗っ取られない。
  //   認証はBox側に委ねる（ツールにBoxの資格情報を持たせない）。
  BOX_FOLDER_ID: '396249381466',
  BOX_FOLDER_PATH: '030_財務経理課 / 00_取引先コード',
  // 原本が集まっている主要な子フォルダ（実測: 直下20件＋会社フォルダ1件）。既定の表示先にする
  BOX_SUBS: [
    ['396249381466', '00_取引先コード（親フォルダ）'],
    ['396250370293', '回覧済 取引口座申請書他登録資料一式(PDF)'],
    ['396256447110', '参考 / 送付済取引口座申請書'],
    ['396247580885', '新規取引開始書類（得意先・客先・外注先等）'],
    ['396249157739', '新規取引開始の際に協力会社等に送付するもの'],
  ],
  boxEmbedUrl(fid) {
    return `https://app.box.com/embed/folder/${fid || this.BOX_FOLDER_ID}` +
      '?view=list&sortColumn=name&sortDirection=ASC&showParentPath=true';
  },
  boxFolderUrl(fid) { return `https://app.box.com/folder/${fid || this.BOX_FOLDER_ID}`; },
  // 会社の資料を探すリンク。原本のファイル名は「<取引先コード><社名>　<日付>取引口座申請書.pdf」のように
  // **取引先コードで始まる**ため、コードでフォルダ内検索すればその会社の資料に辿り着ける（実データで確認）。
  boxSearchUrl(q) {
    return `https://app.box.com/folder/${this.BOX_FOLDER_ID}/search?query=${encodeURIComponent(String(q || ''))}`;
  },
  NEW_METHOD_LABELS: { sansan: '名刺・Sansan取込で登録', hojin: '法人番号で登録', dup: '既存社を複製して登録', quick: '名前だけ先行登録' },

  SYSTEM_BY_NO: { 60: 'tera', 61: 'obc_onpre', 62: 'obc_cloud', 63: 'salesforce', 64: 'new_erp', 128: 'bakuraku', 129: 'bill_one' },
  // tera の取引先コード（4 桁）の自動採番（2026-12-09 経理の依頼）。番号は DB が振る＝assign_tera_code（supabase/tera_code_auto.sql）:
  //   空いている一番小さい番号を振る。一度使った番号は二度と振らない（コードを直しても消しても、統合で止めた会社の番号も、台帳 tera_code_used に残る）。
  //   tera と勘定奉行オンプレの数字だけのコードは、先頭の 0 を外した形にそろえる（0859 → 859。DB も同じ形にそろえる＝同じ番号を二重に持てない）
  TERA_PATH: 'system_code[tera].code',
  CODE4_SYS: { tera: 1, obc_onpre: 1 },
  SYSTEM_LABEL: { tera: 'teraServation', obc_onpre: '勘定奉行(オンプレ)', obc_cloud: '勘定奉行クラウド', salesforce: 'Salesforce', new_erp: '新ERP', bakuraku: 'バクラク', bill_one: 'Bill One',
    salesforce_test: 'Salesforce（試験の org の取引先 Id）' }, // 2026-10-21 案 B: 取引先番号（親コード・5 桁）は会社マスタの鍵（company_id）そのもの。試験の org（dev6・dev7）の Id は本物の札と混ぜない
  // システム連携状況。
  // 🔴実態＝自動連携しているシステムは現時点で一つも無い（2026-08-26 坂本さん指摘で訂正）。
  //   tera と 勘定奉行(オンプレ) は同じ取引先コードを共有しているが、各システムへの登録は人が手で転記している。
  //   モックの「連携済（緑）」表記は自動同期と誤読されるため廃止し、コード保有の実測＋転記方法で表す。
  // mode: manual=コード共有・手動転記 / planned=今後の配信対象 / api=ハブから API で配信（2026-09-09 Salesforce dev6 で稼働）
  // 🟢2026-09-09: Salesforce dev6（検証用サンドボックス）へ Edge Function sf-export による API 配信が稼働。
  //   本番 Salesforce は未接続のまま（別行）。dev6 の Account Id はハブへ書き戻さない（system_code 'salesforce' は空のまま）。
  SYSLINK: [
    { name: 'teraServation', sys: 'tera', mode: 'manual' },
    { name: '勘定奉行(オンプレ)', sys: 'obc_onpre', mode: 'manual' },
    { name: 'Bill One', sys: 'bill_one', mode: 'manual' },
    { name: '勘定奉行(クラウド)', sys: 'obc_cloud', mode: 'planned' },
    { name: 'Salesforce dev6（検証用サンドボックス）', sys: 'salesforce', mode: 'api', key: 'sf_dev6' },
    { name: 'Salesforce（本番）', sys: 'salesforce', mode: 'planned' },
    { name: '新ERP(どっと原価/ZAC)', sys: 'new_erp', mode: 'planned' },
    { name: 'バクラク', sys: 'bakuraku', mode: 'planned' },
  ],

  // 接続の記録（登録方法・以後の状況・最終配信・接続先・版）は連携ログ表 integration_log から動的に描く
  //（2026-09-09 坂本さん指摘: コードに書いたメモは自動で更新されず陳腐化する）。人の記録は画面「連携ログ」から note として追記する。
  ILOG_SYSTEM_BY_KEY: { sf_dev6: 'salesforce' },

  // コード保有の実測と mode から、その系の状態を決める（画面2箇所で同じ判定を使う）
  sysState(sys, mode, count) {
    if (mode === 'api') return { badge: '接続（API配信）', cls: 'b-green', note: 'ハブが正本・一方向（詳細は下の接続の記録）' };
    if (count > 0) return { badge: '手動転記', cls: 'b-amber', note: mode === 'manual' ? '取引先コードは共通・登録は手作業' : 'コードあり（自動配信なし）' };
    if (mode === 'manual') return { badge: '未採番', cls: 'b-slate', note: 'このシステム用のコードはマスタ未保持' };
    return { badge: '未接続', cls: 'b-slate', note: '今後の採番・配信対象（今回スコープ外）' };
  },

  // 1社1行として扱うテーブル（editPlan の kind:'single' の対象）。
  // credit_line / compliance_survey は BIGSERIAL PK だが実データは1社1行（2026-08-26確認: 与信28社・調査票0件）
  // ＝company_billing と同じ「無ければinsert・あればupdate」で扱う。
  EDITABLE_TABLES: ['company', 'company_billing', 'company_subcontractor', 'company_customer', 'company_scrap',
    'credit_line', 'compliance_survey'],
  // 人が直せない列（システムが記録する・決める）。フォームでも CSV取込でも対象にしない。
  //   company.major_class（#55 取引先大区分）は種別から自動で決まる＝CSV の値は読まない（2026-11-25。読むと、DB の欄が空の会社が取込の下見に毎回「変更」で出る）
  LOCKED_COLS: ['company.company_id', 'company.created_at', 'company.created_by', 'company.updated_at', 'company.updated_by', 'company.major_class'],
  BANK_COLS: ['bank_name', 'bank_code', 'branch_code', 'account_type', 'account_number', 'account_holder_kana', 'payment_method', 'is_factoring'],
  BANK_LABELS: { bank_name: '銀行名', bank_code: '銀行コード', branch_code: '支店コード', account_type: '預金種別', account_number: '口座番号', account_holder_kana: '口座名義(カナ)', payment_method: '支払方法', is_factoring: 'ファクタリング' },

  // ===== 編集パス基盤（2026-08-26 未実装項目の実装で導入） =====
  // 編集の最小単位を「パス」で表す。pending / newVals のキーはすべてパス。
  //   company.name_kana                      … 通常の1列
  //   system_code[tera].code                 … キー付きテーブル（system列の値で行が決まる）
  //   permit_license[construction].permit_number
  //   company_billing.invoice_send_to#dept   … JSONB列の中の1キー
  KEY_COL: { system_code: 'system', permit_license: 'permit_type' },

  // 許認可: 項目No → [permit_type, 実列]。モックの仮想列（demolition_reg等）はDDLに無く、
  // permit_type で行を分けて permit_number に入れるのが実データの設計（construction 279行等で確認）
  PERMIT_BY_NO: { 86: ['construction', 'construction_types'], 87: ['construction', 'permit_authority'],
    89: ['demolition', 'permit_number'], 91: ['dispatch', 'permit_number'] },
  PERMIT_TYPE_LABEL: { construction: '建設業許可', demolition: '解体工事業登録', waste: '産廃収集運搬許可', dispatch: '派遣免許' },
  PERMIT_COL_LABEL: { construction_types: '業種', permit_authority: '許可区分', permit_number: '番号', valid_until: '有効期限', waste_prefecture: '自治体', valid_from: '許可日' },
  JSONB_KEY_LABEL: { dept: '部門', person: '担当', address: '住所', email: 'メール', company: '企業名', phone: '電話', fax: 'FAX' },
  DOC_BY_NO: { 115: 'permit', 116: 'contract', 118: 'meishi' },
  DOC_TYPE_LABEL: { permit: '許可証PDF', contract: '契約書PDF', meishi: '名刺画像', survey: '反社調査票' },

  // 複数欄に分解して編集する項目（項目No → サブ欄定義）。
  // gen: 'halfKana'=全角カナから自動変換 / 'nameHalf'=正式社名から半角社名の候補を作る（人が手直しできる）
  SUBFIELDS: {
    // #16 親会社（グループ＝事実・2026-11-04 credit_group.sql）: 親は社名で探して選ぶ（picker）。持株比率・確認日・確かめた資料を添える
    16: [
      { path: 'company.parent_company_id', label: '親会社', dtype: 'VARCHAR(8)', norm: 'cid', picker: 'parent' },
      { path: 'company.parent_ownership_pct', label: '持株比率(%)', dtype: 'NUMERIC(5,2)' },
      { path: 'company.parent_confirmed_on', label: '確認日', dtype: 'DATE' },
      { path: 'company.parent_source', label: '確かめた資料', dtype: 'VARCHAR(40)', optionsFrom: 'PARENT_SOURCES' },
    ],
    // #50 グループの与信（決裁・規程第20条）: 与信先と、別紙『一括手続先一覧』に載せた常務会の日・決裁番号。欄の見た目は creditModeHtml（与信の取り方）。限度額は会社ごとに #45 へ（2026-11-25）
    50: [
      { path: 'company.credit_holder_id', label: '与信先', dtype: 'VARCHAR(8)', norm: 'cid' },
      { path: 'company.credit_listing_decided_on', label: '別紙の常務会の日', dtype: 'DATE' },
      { path: 'company.credit_listing_ref', label: '決裁番号', dtype: 'VARCHAR(60)' },
    ],
    3: [
      { path: 'company.name_kana', label: '全角カナ', dtype: 'VARCHAR(200)' },
      { path: 'company.name_kana_half', label: '半角カナ', dtype: 'VARCHAR(200)', gen: 'halfKana', genLabel: '全角から変換' },
      { path: 'company.name_half', label: '半角社名', dtype: 'VARCHAR(200)', gen: 'nameHalf', genLabel: '社名から候補' },
    ],
    25: [
      { path: 'company.prefecture', label: '都道府県', dtype: 'VARCHAR(20)', optionsFrom: 'PREFS' },
      { path: 'company.address_line', label: '番地', dtype: 'VARCHAR(200)' },
      { path: 'company.building', label: '建物', dtype: 'VARCHAR(100)' },
    ],
    43: [
      { path: 'compliance_survey.sent_on', label: '送付日', dtype: 'DATE' },
      { path: 'compliance_survey.answered_on', label: '回答日', dtype: 'DATE' },
    ],
    48: [
      { path: 'credit_line.approved_on', label: '決裁日', dtype: 'DATE' },
      { path: 'credit_line.decided_by', label: '決裁者', dtype: 'VARCHAR(40)' },
    ],
    82: [
      { path: 'company_billing.invoice_send_to#dept', label: '部門', dtype: 'VARCHAR(100)' },
      { path: 'company_billing.invoice_send_to#person', label: '担当', dtype: 'VARCHAR(100)' },
      { path: 'company_billing.invoice_send_to#address', label: '住所', dtype: 'VARCHAR(300)' },
      { path: 'company_billing.invoice_send_to#email', label: 'メール', dtype: 'VARCHAR(200)' },
    ],
    88: [
      { path: 'permit_license[construction].permit_number', label: '許可番号', dtype: 'VARCHAR(40)' },
      { path: 'permit_license[construction].valid_until', label: '有効期限', dtype: 'DATE' },
    ],
    90: [
      { path: 'permit_license[waste].permit_number', label: '固有番号', dtype: 'VARCHAR(40)' },
      { path: 'permit_license[waste].waste_prefecture', label: '許可自治体', dtype: 'VARCHAR(20)' },
      { path: 'permit_license[waste].valid_until', label: '有効期限', dtype: 'DATE' },
    ],
    130: [
      { path: 'company_billing.order_send_to#company', label: '企業名', dtype: 'VARCHAR(200)' },
      { path: 'company_billing.order_send_to#address', label: '住所', dtype: 'VARCHAR(300)' },
      { path: 'company_billing.order_send_to#phone', label: '電話', dtype: 'VARCHAR(20)' },
      { path: 'company_billing.order_send_to#fax', label: 'FAX', dtype: 'VARCHAR(20)' },
      { path: 'company_billing.order_send_to#email', label: 'メール', dtype: 'VARCHAR(200)' },
    ],
    // 🔴移行データでは正規化名＝社名・代表者名の**そのままの写し**（2,563社/1,736社で実測）。
    //   「正規化」の実際の規則（株式会社の除去・空白の扱い等）は設計書に無く未確定＝塩田さん確認事項。
    //   推測でルールを作らず、写すだけのボタンにしてある（人が手直しできる）。
    131: [
      { path: 'company.search_name_normalized', label: '社名（検索用）', dtype: 'VARCHAR(200)', gen: 'searchName', genLabel: '社名から写す' },
      { path: 'company.search_rep_normalized', label: '代表者名（検索用）', dtype: 'VARCHAR(100)', gen: 'searchRep', genLabel: '代表者名から写す' },
    ],
    132: [
      { path: 'company.suspend_reason', label: '理由', dtype: 'VARCHAR(200)' },
      { path: 'company.suspend_merged_into', label: '統合先(マスタ番号)', dtype: 'VARCHAR(8)', norm: 'cid' },
    ],
  },

  // ===== 選択式の項目（プルダウン）2026-08-26 坂本さん指示 =====
  // 🔴選択肢を勝手に作らない。ここに載せるのは根拠があるものだけ:
  //   (a) 設計書03に値が明記されている  (b) 項目名そのものが選択肢の定義になっている
  //   (c) 実データの分布で確定している
  //   根拠の無い区分（取引状態・大区分・営業日調整・評価ランク・業種・上場区分・許可行政庁ほか）は
  //   自由入力のまま残し、塩田さん確認リストに載せる。推測で選択肢を作ると誤った値で運用が固まる。
  // 🔴選択肢に無い既存値は inputByDtype が「（現在値・選択肢外）」として必ず残す（値を消さない）。
  CHOICES: {
    34: ['該当', '登録なし(確認済)', '未確認'],   // 設計書03★「BOOLEANではなく3値」＋実データ2,563件が完全一致
    38: ['該当なし', '問題なし', '取引不可'],       // 反社チェック結果の手入力（2026-11-15）。DB の決まり compliance_check_result_chk と同じ言葉
    14: ['法人', '個人'],                        // 項目名「法人/個人区分」＝定義そのもの（取得元=国税庁API）
    15: ['国内', '海外'],                        // 項目名「国内/海外区分」
    35: ['課税事業者', '免税事業者'],              // 項目名「課税/免税事業者区分」
    46: ['普通', '臨時'],                        // 項目名「与信種類(普通/臨時)」
    56: ['工事', '非工事'],                      // 項目名「工事/非工事 区分」
    99: ['外注', '常用'],                        // 項目名「外注/常用区分」
    12: ['上場', '非上場'],                       // 坂本さん指示(2026-08-28)。実データは「上場」9社のみで
                                                //  「非上場」の実例は無いが、区分の対として運用で使う
    122: ['migration', 'sansan', 'hojin', 'dup', 'quick'],   // 実装の作成経路（NEW_METHOD_LABELS＋移行）
  },
  // データ出所は内部コードで持つため、表示名を別に持つ（#122）
  CHOICE_LABELS: {
    122: { migration: '移行(棚卸2026)', sansan: '名刺・Sansan取込', hojin: '法人番号で登録', dup: '既存社を複製', quick: '名前だけ先行登録' },
  },
  // 口座カード側の選択肢（メタ項目ではなく bank_account の列）。実データ1,740〜1,768件の分布で確定
  //   「その他」（2026-11-25 経理の依頼）＝振込しない先（口座振替・カード決済など）に入れる仮の口座の預金種別。
  //   tera の預金種別「その他」と同じ意味で、貯蓄預金ではない（塩田さん 2026-11-24）。口座カード・口座の CSV取込の両方がこの選択肢を見る。
  BANK_CHOICES: {
    account_type: ['普', '当', 'その他'],                 // 普1,220 / 当520（🔴他に不正値1件あり=移行の取り違え）
    payment_method: ['振込', '口座振替', 'カード決済'],     // 振込1,749 / カード決済14 / 口座振替5
  },

  // ===== #86 建設業許可 業種(29業種) チェック式入力（2026-08-28 坂本さん指示） =====
  // 保存形式は移行データと同じ「略号=般;略号=特;…」の文字列（DB・履歴・CSVは従来のまま）。
  // 2026-09-08 坂本さん指示: 般／特が分からない業種は「未」（略号=未）で持つ＝Pleasanter（新規取引会社一覧）由来の許可は般／特の情報が無いため。ボタンは 未・般・特 の3つ。
  // t=保存トークン（移行データの略号が正。🔴タイルは漢字の「夕」=移行元Excel準拠。カタカナ「タ」も読取は受ける）
  // n=表示名／full=正式名（title表示）。並びは経審の29業種順（土建大左と…清解）。経審コード01〜29は扱わない。
  K29: [
    { t: '土', n: '土木', full: '土木工事業' },
    { t: '建', n: '建築', full: '建築工事業' },
    { t: '大', n: '大工', full: '大工工事業' },
    { t: '左', n: '左官', full: '左官工事業' },
    { t: 'と', n: 'とび・土工', full: 'とび・土工・コンクリート工事業' },
    { t: '石', n: '石', full: '石工事業' },
    { t: '屋', n: '屋根', full: '屋根工事業' },
    { t: '電', n: '電気', full: '電気工事業' },
    { t: '管', n: '管', full: '管工事業' },
    { t: '夕', n: 'タイル', full: 'タイル・れんが・ブロック工事業' },
    { t: '鋼', n: '鋼構造物', full: '鋼構造物工事業' },
    { t: '筋', n: '鉄筋', full: '鉄筋工事業' },
    { t: '舗', n: '舗装', full: '舗装工事業' },
    { t: 'しゅ', n: 'しゅんせつ', full: 'しゅんせつ工事業' },
    { t: '板', n: '板金', full: '板金工事業' },
    { t: 'ガ', n: 'ガラス', full: 'ガラス工事業' },
    { t: '塗', n: '塗装', full: '塗装工事業' },
    { t: '防', n: '防水', full: '防水工事業' },
    { t: '内', n: '内装仕上', full: '内装仕上工事業' },
    { t: '機', n: '機械器具', full: '機械器具設置工事業' },
    { t: '絶', n: '熱絶縁', full: '熱絶縁工事業' },
    { t: '通', n: '電気通信', full: '電気通信工事業' },
    { t: '園', n: '造園', full: '造園工事業' },
    { t: '井', n: 'さく井', full: 'さく井工事業' },
    { t: '具', n: '建具', full: '建具工事業' },
    { t: '水', n: '水道施設', full: '水道施設工事業' },
    { t: '消', n: '消防施設', full: '消防施設工事業' },
    { t: '清', n: '清掃施設', full: '清掃施設工事業' },
    { t: '解', n: '解体', full: '解体工事業' },
  ],
  // ===== #93 対応地域(47都道府県) チェック式入力（2026-08-28 坂本さん指示） =====
  // 「後で集計しやすいように」＝**都道府県名をそのままセミコロン区切りで保存**する。
  //   コードや記号にせず名前で持つので、CSVやSQLでそのまま数えられる（LIKE '%東京都%' で足りる）。
  // 🔴文字数の裏取り: 47都道府県の名前は合計144文字＋区切り46＝**全選択でも190文字**。
  //   列は VARCHAR(200) なので収まる（余裕10文字）。超えた場合は既存の文字数検証が止める。
  // 🔴実データは空（company_subcontractor は1行のみ・service_areas は全て空）＝
  //   移行データの形式に合わせる制約が無いので、素直に読める形式を選べる。
  // 地方でまとめて選べるようにする（1つずつ47回押させない）。並びは北から南。
  AREA_GROUPS: [
    ['北海道', ['北海道']],
    ['東北', ['青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県']],
    ['関東', ['茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県']],
    ['中部', ['新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県']],
    ['近畿', ['三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県']],
    ['中国', ['鳥取県', '島根県', '岡山県', '広島県', '山口県']],
    ['四国', ['徳島県', '香川県', '愛媛県', '高知県']],
    ['九州・沖縄', ['福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県']],
  ],
  // 「都道府県名;都道府県名;…」→ { set:{名:true}, extra:[選択肢外] }
  areaParse(val) {
    const set = {}, extra = [];
    String(val || '').split(/[;；,、]/).forEach(t => {
      const v = t.trim();
      if (!v) return;
      if (this.PREFS.indexOf(v) >= 0) set[v] = true;
      else extra.push(v);       // 🔴選択肢外の値は消さない（既存の原則）
    });
    return { set, extra };
  },
  areaSerialize(set, extra) {
    return this.PREFS.filter(x => set[x]).concat(extra || []).join(';');
  },

  // 移行の旧列（学習用153/153行で現行「と」「解」と完全重複を実測）。元の値に存在した場合のみ
  // 現行トークンと同値で連動保存する（新規入力では作らない）。塩田さんへ列廃止の確認事項あり。
  K29_LEGACY: { 'とび土工(旧列)': 'と', '解体(旧列)': '解' },

  // 「略号=般;…」→ { map: {トークン: '未'|'般'|'特'}, legacy: {旧列名: true}, extra: [選択肢外トークン] }
  k29Parse(val) {
    const map = {}, legacy = {}, extra = [];
    String(val || '').split(';').forEach(tok => {
      const t = tok.trim();
      if (!t) return;
      const i = t.indexOf('=');
      const k = i < 0 ? t : t.slice(0, i);
      const v = i < 0 ? '' : t.slice(i + 1);
      if (this.K29_LEGACY[k] !== undefined) { legacy[k] = true; return; }
      const key = k === 'タ' ? '夕' : k;
      if (this.K29.some(x => x.t === key) && (v === '未' || v === '般' || v === '特')) { map[key] = v; return; }
      extra.push(t);   // 🔴選択肢外の値は消さない（既存プルダウンと同じ原則）
    });
    return { map, legacy, extra };
  },
  k29Serialize(map, legacy, extra) {
    const parts = this.K29.filter(k => map[k.t]).map(k => `${k.t}=${map[k.t]}`);
    Object.keys(this.K29_LEGACY).forEach(name => {
      const cur = map[this.K29_LEGACY[name]];
      if (legacy[name] && cur) parts.push(`${name}=${cur}`);
    });
    return parts.concat(extra || []).join(';');
  },

  // ===== 自動判定（2026-08-28 坂本さん指示） =====
  // 社名・法人番号・住所から機械的に決まる区分を、**根拠がある場合だけ**埋める。
  // 🔴材料が無ければ「判定しない」＝空欄のまま人に委ねる。無いものを推測で埋めると、
  //   もっともらしい誤りが静かに広がる（Sansanの名刺住所を本社住所にしかけた反省と同じ）。
  // 実データ2,563社での実測（この設計の根拠。#14/#15は2,562社が空欄＝必須なのに丸ごと未入力だった）:
  //   #14 法人番号あり2,210社 ∪ 社名に法人格2,396社 → **2,424社**を「法人」と言い切れる。
  //       残り139社（江東西税務署・東京都水道局・○○協力会・個人名など）は材料ゼロ＝空欄のまま。
  //       🔴「法人格が無い＝個人」とはしない（税務署や水道局が個人になってしまう）。
  //   #15 都道府県あり2,302社 ∪ 住所文字列に都道府県名58社 → **2,360社**を「国内」と言い切れる。
  //       🔴「海外」は自動判定しない（英字社名でも日本法人はある＝社名は根拠にならない）。
  CORP_FORMS: ['株式会社', '有限会社', '合同会社', '合資会社', '合名会社', '相互会社',
    '㈱', '㈲', '(株)', '（株）', '(有)', '（有）',
    '一般社団法人', '公益社団法人', '一般財団法人', '公益財団法人', '社団法人', '財団法人',
    '医療法人', '学校法人', '宗教法人', '社会福祉法人', '特定非営利活動法人', 'NPO法人',
    '独立行政法人', '国立大学法人', '地方独立行政法人',
    '監査法人', '税理士法人', '弁護士法人', '弁理士法人', '司法書士法人', '行政書士法人',
    '社会保険労務士法人',
    '生活協同組合', '農業協同組合', '協同組合', '有限責任事業組合', '共済組合', '組合',
    '信用金庫', '信用組合', '労働金庫'],
  AUTO_BY_NO: { 14: 'entity', 15: 'domestic' },

  // ===== 他の項目の値で入力できなくなる項目（2026-08-28 坂本さん指示） =====
  // 例: 上場区分が「非上場」なら 上場市場 は入れられない（矛盾した値を作らせない）。
  // 🔴既に入っている値は消さない（グレーにするだけ）。値を消すかどうかは人が決めること。
  //   ただし**その場で入力中だった未保存の変更は取り消す**（入力できない欄の編集を保存させないため）。
  LINKED_DISABLE: {
    13: { by: 'company.listing_class', when: ['非上場'], why: '上場区分が「非上場」のため入力できません' },
  },
  // その項目がいま入力できない状態か（api.get で「未保存を重ねた現在値」を見る）
  linkedOff(f, api) {
    const d = this.LINKED_DISABLE[f.no];
    if (!d) return null;
    const cur = String(api.get(d.by) === undefined || api.get(d.by) === null ? '' : api.get(d.by)).trim();
    return d.when.indexOf(cur) >= 0 ? d : null;
  },

  // ===== 承認制の印はあるが「手入力を許す」項目（2026-08-28 坂本さん指示） =====
  // 🔴口座（#66-70）は入れない。口座は承認フロー（本人以外のadmin/accountingが承認）を維持する。
  //   反社系は確定手段（RoboRobo等の反社チェックAPI）が未契約で、
  //   #39は設計上の取得元が「手入力」、#41は「社内判断(経理)」＝人が入れる前提なのに欄が無かった。
  //   誰が変えたかは変更履歴（changed_by）に残るので、履歴で追跡できる。
  //   ⚠️API自動補完の対象外である点は変えていない（torihikisaki_enrich.js は f.approval で独立に除外）。
  MANUAL_OK: { 37: 1, 38: 1, 39: 1, 41: 1, 117: 1, 131: 1 },

  // 自動判定の本体。get(path)=その時点の値。判定できなければ null（＝埋めない）
  //   戻り値 {val, why}: why はボタンのtitleとトーストで人に理由を見せるため
  autoJudge(no, get) {
    const g = p => { const v = get(p); return String(v === undefined || v === null ? '' : v).trim(); };
    const kind = this.AUTO_BY_NO[no];
    if (kind === 'entity') {
      if (g('company.corporate_number').replace(/[^0-9]/g, '').length === 13)
        return { val: '法人', why: '法人番号（13桁）が登録されているため' };
      const name = g('company.official_name');
      const hit = name && this.CORP_FORMS.find(x => name.includes(x));
      if (hit) return { val: '法人', why: `社名に「${hit}」が含まれるため` };
      return null;   // 個人とは決めつけない
    }
    if (kind === 'domestic') {
      const pref = g('company.prefecture');
      if (this.PREFS.indexOf(pref) >= 0) return { val: '国内', why: `本社住所が${pref}のため` };
      const addr = g('company.address_line') + ' ' + g('company.registered_address');
      const p2 = addr.trim() && this.PREFS.find(x => addr.includes(x));
      if (p2) return { val: '国内', why: `住所に「${p2}」が含まれるため` };
      return null;   // 海外とは決めつけない
    }
    return null;
  },

  // 編集はカードで行う項目（フォーム側は読み取り表示＋案内だけ）
  CARD_NOTE: {
    5: '右の「旧社名」カードで追加・変更できます',
    27: '右の「支店・枝番管理」カードで編集できます',
    71: '右の「振込先口座」カードで追加できます（承認制）',
    74: '右の「支払条件」カードで追加・変更できます',
    75: '右の「支払条件」カードで発注分類ごとに追加できます',
    111: '基幹（teraServation／Salesforce等）からの参照です（「取引履歴」タブ）',
    115: '右の「文書（Boxリンク）」カードで追加できます',
    116: '右の「文書（Boxリンク）」カードで追加できます',
    117: '右の「文書（Boxリンク）」カードで追加できます（種類＝反社調査票）',
    118: '右の「文書（Boxリンク）」カードで追加できます',
    120: 'システムが自動記録します',
    121: 'システムが自動記録します',
  },

  // パス文字列 → {table, keyCol, keyVal, column, jsonKey}
  parsePath(path) {
    const m = String(path || '').match(/^(\w+)(?:\[([^\]]+)\])?\.([\w]+)(?:#([\w]+))?$/);
    if (!m) return null;
    return { table: m[1], keyCol: m[2] ? this.KEY_COL[m[1]] : null, keyVal: m[2] || null,
      column: m[3], jsonKey: m[4] || null };
  },

  // パスの生値（DBの値そのまま）
  rawByPath(path, d) {
    const p = this.parsePath(path);
    if (!p || !d) return null;
    let row;
    if (p.table === 'company') row = d.company;
    else if (p.keyCol) row = (d[p.table] || []).find(r => r[p.keyCol] === p.keyVal);
    else row = (d[p.table] || [])[0];
    if (!row) return null;
    let v = row[p.column];
    if (p.jsonKey) v = (v && typeof v === 'object') ? v[p.jsonKey] : null;
    return v === undefined ? null : v;
  },

  // パス → 変更履歴の column_name（40字以内）。キー付きは「キー.列」・JSONBは「列.キー」
  histColName(p) {
    if (p.keyVal) return `${p.keyVal}.${p.column}`;
    if (p.jsonKey) return `${p.column}.${p.jsonKey}`;
    return p.column;
  },

  // #55 取引先大区分＝種別から自動で決める表示専用の項目（坂本さん 2026-09-08）。
  //   顧客・施主 → 入金先／支払先系8種別＋販管費先 → 支払先／両方 → 入金先・支払先／種別なし → 空。
  //   DB の company.major_class は種別の保存時に同期する（一覧・配信用）。手入力はしない。
  PAYEE_CODES: ['subcontractor', 'survey3d', 'analysis', 'waste', 'lease', 'material', 'fuel', 'security', 'sga'],
  majorClassOf(codes) {
    const cs = codes || [];
    const inn = cs.some(c => c === 'customer' || c === 'owner');
    const out = cs.some(c => this.PAYEE_CODES.includes(c));
    return inn && out ? '入金先・支払先' : inn ? '入金先' : out ? '支払先' : null;
  },

  // 種別のメイン（company.main_type_code・2026-11-04 坂本さん）: 発注先の種別（PAYEE_CODES）が 2 つ以上の会社で、どれがメインかを選ぶ。SF の原価要素につなぐ。
  //   発注先の種別が 1 つならそれがメイン＝選ばせない。顧客・施主・スクラップは発注の原価に関係しないので候補に入れない。sf-export も同じ決まりで計算する
  MAIN_TYPE_PATH: 'company.main_type_code',
  mainTypeCandidates() { const cur = this.pendingTypeCodes(); return this.PAYEE_CODES.filter(c => cur.includes(c)); },   // 並びは種別の欄と同じ
  mainTypeRowHtml(api) {
    const pay = this.mainTypeCandidates();
    if (pay.length < 2) return '';
    const cur = String(api.get(this.MAIN_TYPE_PATH) || '').trim();
    const label = c => this.esc(TM_META.TYPE_CODES[c] || c);
    const subs = pay.includes(cur) ? pay.filter(c => c !== cur).map(label).join('・') : '';
    return '<div class="subs" style="margin-top:6px"><div class="subrow"><span class="sublbl">メイン</span>' +
      `<select id="tmk-maintype"><option value="">（未選択）</option>${pay.map(c => `<option value="${this.esc(c)}"${c === cur ? ' selected' : ''}>${label(c)}</option>`).join('')}</select></div>` +
      (subs ? `<div class="subrow"><span class="sublbl">サブ</span><span class="mainsub">${subs}</span></div>` : '') + '</div>';
  },
  /** メインの欄を描き直す。種別を変えたときは、外された種別がメインなら空に戻す（開いただけでは未保存の変更を作らない） */
  syncMainType(host, api, f, typesChanged) {
    const box = host.querySelector('#tmk-mainbox');
    if (!box) return;
    const cur = String(api.get(this.MAIN_TYPE_PATH) || '').trim();
    if (typesChanged && cur && !this.mainTypeCandidates().includes(cur)) api.set(f, this.MAIN_TYPE_PATH, '');
    box.innerHTML = this.mainTypeRowHtml(api);
    const sel = box.querySelector('#tmk-maintype');
    if (sel) sel.addEventListener('change', () => { api.set(f, this.MAIN_TYPE_PATH, sel.value); this.syncMainType(host, api, f, false); });
  },

  // 項目の編集計画。null=編集不可（承認制・システム記録・未定義）
  //   {kind:'single', path, dtype} / {kind:'multi', subs} / {kind:'type'} / {kind:'card', note}
  editPlan(f) {
    if (f.approval && !this.MANUAL_OK[f.no]) return null;
    if (this.CARD_NOTE[f.no]) return { kind: 'card', note: this.CARD_NOTE[f.no] };
    if (this.SUBFIELDS[f.no]) return { kind: 'multi', subs: this.SUBFIELDS[f.no] };
    if (f.no === 53) return { kind: 'type' };
    if (f.no === 55) return { kind: 'card', note: '種別から自動で決まります（顧客・施主＝入金先／支払先系・販管費先＝支払先）' };
    const sys = this.SYSTEM_BY_NO[f.no];
    if (sys) return { kind: 'single', path: `system_code[${sys}].code`, dtype: 'VARCHAR(20)', norm: this.CODE4_SYS[sys] ? 'code4' : undefined };
    const pm = this.PERMIT_BY_NO[f.no];
    // #86 業種(29業種)はチェック式（般/特チップ）。パス・保存形式はsingle時代と同一
    if (pm && f.no === 86) return { kind: 'kyoka29', path: `permit_license[${pm[0]}].${pm[1]}`, dtype: f.dtype || 'VARCHAR(200)' };
    if (pm) return { kind: 'single', path: `permit_license[${pm[0]}].${pm[1]}`, dtype: f.dtype || 'VARCHAR(40)' };
    // #93 対応地域(47都道府県)もチェック式。パス・保存形式は従来の1列のまま
    if (f.no === 93 && this.isFormEditable(f)) return { kind: 'area47', path: f.col, dtype: f.dtype || 'VARCHAR(200)' };
    if (this.isFormEditable(f)) {
      return { kind: 'single', path: f.col, dtype: f.dtype,
        options: this.CHOICES[f.no], optionLabels: this.CHOICE_LABELS[f.no],
        auto: !!this.AUTO_BY_NO[f.no] };
    }
    return null;
  },

  // 項目が持つ編集パスの一覧（出所バッジ・pending判定に使う）。#53は擬似パス 'company_type'
  fieldPaths(f) {
    const plan = this.editPlan(f);
    if (!plan) return [];
    if (plan.kind === 'single' || plan.kind === 'kyoka29' || plan.kind === 'area47') return [plan.path];
    if (plan.kind === 'multi') return plan.subs.map(s => s.path);
    if (plan.kind === 'type') return ['company_type'];
    return [];
  },

  // パスの人間向けラベル（エラー表示・履歴用）
  pathLabel(f, path) {
    const plan = this.editPlan(f);
    if (plan && plan.kind === 'multi') {
      const sub = plan.subs.find(s => s.path === path);
      if (sub) return `${f.name}（${sub.label}）`;
    }
    return f.name;
  },

  // 正式社名 → 半角社名の候補（㈱表記・カナと英数を半角化。「有限責任」等の扱いは人の判断＝手直し前提）
  genNameHalf(name) {
    let s = String(name || '').trim()
      .replace(/株式会社/g, '㈱').replace(/有限会社/g, '㈲').replace(/合同会社/g, '(同)').replace(/合資会社/g, '(資)')
      .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .replace(/　/g, ' ');
    return this.toHalfKana(s);
  },

  // ===== 小道具 =====
  el(id) { return document.getElementById(id); },
  esc(text) { return Util.esc(text); },
  norm(s) { return String(s || '').normalize('NFKC').toLowerCase().replace(/[\s　-]+/g, ''); },
  whoAmI() { return String((typeof Sync !== 'undefined' && (Sync.displayName || Sync.email)) || '(不明)').slice(0, 40); },
  fieldByNo(no) { return TM_META.FIELDS.find(f => f.no === no); },
  toast(m) {
    const t = this.el('tmk-toast');
    if (!t) return;
    t.textContent = m;
    t.classList.add('on');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => t.classList.remove('on'), 2500);
  },
  isActive() {
    const p = this.el('tab-torihikisaki');
    return p && !p.classList.contains('hidden');
  },

  // 開発中は学習用Supabase・本番は本体と同じクライアント
  getClient() {
    if (this._client) return this._client;
    const cfg = Sync.TORIHIKISAKI_DB;
    this._client = (cfg && cfg.url && cfg.anonKey)
      ? supabase.createClient(cfg.url, cfg.anonKey)
      : Sync.getSupabase();
    return this._client;
  },

  // PostgRESTは1リクエスト最大1,000行 → rangeでページング全件取得
  async fetchAll(table, cols, orderCol) {
    const sb = this.getClient();
    const out = [];
    const PAGE = 1000;
    for (let start = 0; ; start += PAGE) {
      let q = sb.from(table).select(cols).range(start, start + PAGE - 1);
      if (orderCol) q = q.order(orderCol);
      const res = await q;
      if (res.error) throw new Error(`${table}: ${res.error.message}`);
      out.push(...(res.data || []));
      if ((res.data || []).length < PAGE) return out;
    }
  },

  // ===== 初期化（トップバー・サイドナビ・Ctrl+K・テーマ・CSV） =====
  init() {
    const panel = this.el('tab-torihikisaki');
    if (!panel) return;
    // localStorage の復元
    try { this.listCols = JSON.parse(localStorage.getItem(this.LS.cols)); } catch (e) { /* 破損は既定値 */ }
    if (!Array.isArray(this.listCols) || !this.listCols.length) this.listCols = [2, 6, 53, 25, 28];
    this.fmt = localStorage.getItem(this.LS.fmt) || '単票フォーム';
    if (this.FORMATS.indexOf(this.fmt) < 0) this.fmt = '単票フォーム';
    if (localStorage.getItem(this.LS.theme) === 'd') panel.setAttribute('data-theme', 'dark');

    // サイドナビ
    const snav = this.el('tmk-snav');
    // 「銀行マスタ」は DB に銀行マスタがあるときだけ出す（torihikisaki_bank.js の bmNavShow）
    snav.innerHTML = this.NAV.map(([v, i, t]) => `<a data-v="${v}"${v === 'bank' ? ' style="display:none"' : ''}><span class="i">${i}</span>${t}</a>`).join('');
    snav.querySelectorAll('a').forEach(a => a.addEventListener('click', () => this.go(a.dataset.v)));

    // トップバー
    const q = this.el('tmk-q');
    let timer = null;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        this.filtQ = q.value;
        this.page = 0;
        if (this.view !== 'list') this.go('list'); else this.renderList();
      }, 200);
    });
    this.el('tmk-kbd').textContent = navigator.platform.toLowerCase().includes('mac') ? '⌘ K' : 'Ctrl K';
    this.el('tmk-new').addEventListener('click', () => this.openChooser());
    this.el('tmk-hojin-lookup').addEventListener('click', () => this.openHojinSearch({ from: 'lookup' }));
    // 取得元の表示（国税庁の Web-API 利用規約 第6条）。国税庁の API を使う画面なので、取引先の画面の下に常に出す
    this.el('tmk-credit').innerHTML = TM_ENRICH.CREDIT.map(s => this.esc(s)).join('<br>');
    this.el('tmk-exp').addEventListener('click', () => this.openExportChooser());
    this.el('tmk-imp').addEventListener('click', () => this.el('tmk-impf').click());
    this.el('tmk-impf').addEventListener('change', e => {
      if (e.target.files[0]) this.impCSV(e.target.files[0]);
      e.target.value = '';
    });
    this.el('tmk-theme').addEventListener('click', () => {
      const dark = panel.getAttribute('data-theme') !== 'dark';
      if (dark) panel.setAttribute('data-theme', 'dark'); else panel.removeAttribute('data-theme');
      localStorage.setItem(this.LS.theme, dark ? 'd' : 'l');
    });

    // オーバーレイの閉じる（背景クリック・✕）
    panel.querySelectorAll('.ov').forEach(ov => ov.addEventListener('click', e => {
      if (e.target === ov || e.target.closest('[data-tmk-ovclose]')) ov.classList.remove('on');
    }));

    // 表示列ポップ: 外側クリックで閉じる
    document.addEventListener('click', e => {
      if (this.colPopOpen && !e.target.closest('#tmk-colpop') && !e.target.closest('#tmk-colbtn')) {
        this.colPopOpen = false;
        const p = this.el('tmk-colpop');
        if (p) p.classList.remove('on');
      }
    });

    // Ctrl+K・Escape（タブ表示中のみ）
    document.addEventListener('keydown', e => {
      if (!this.isActive()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); this.openCmd(); return; }
      if (e.key === 'Escape') {
        // 重なっているときは上（後ろに書かれた方＝新規登録の上に開いた「法人番号を探す」など）から閉じる
        const opens = panel.querySelectorAll('.ov.on');
        const open = opens[opens.length - 1];
        if (open) { open.classList.remove('on'); return; }
      }
      const cmdOv = this.el('tmk-ov-cmd');
      if (cmdOv && cmdOv.classList.contains('on')) this.cmdKey(e);
    });
  },

  async refresh() {
    // タブ表示中はメインコンテナをフル幅化（モックのフル幅レイアウトのため）
    this.setFullBleed(true);
    if (this.rows === null) {
      const wrap = this.el('tmk-wrap');
      if (wrap) wrap.innerHTML = '<p class="mf" style="padding:20px">取引先マスタを読み込み中…</p>';
      try {
        const [companies, types, codes, credits] = await Promise.all([
          this.fetchAll('company', '*', 'company_id'),
          this.fetchAll('company_type', 'company_id,type_code'),
          this.fetchAll('system_code', 'company_id,system,code'),
          this.fetchAll('credit_line', 'company_id,limit_amount,limit_type,valid_until,approved_on,decided_by,used_amount'), // 与信の期限のアラート（2026-10-28 坂本さん）・グループの合計（2026-11-04・11-25 改定）・決裁者は CSV 出力（2026-11-19）
        ]);
        this.creditByCid = {};
        credits.forEach(c => { this.creditByCid[c.company_id] = c; }); // 1社1行（複数あれば後の行）
        this.typesByCid = {};
        types.forEach(t => (this.typesByCid[t.company_id] = this.typesByCid[t.company_id] || []).push(t.type_code));
        this.codesByCid = {};
        codes.forEach(c => (this.codesByCid[c.company_id] = this.codesByCid[c.company_id] || {})[c.system] = c.code);
        // 取引先コード順（数値→英字→コード無し）で固定
        companies.sort((a, b) => {
          const ca = (this.codesByCid[a.company_id] || {}).tera || '', cb = (this.codesByCid[b.company_id] || {}).tera || '';
          const na = /^\d+$/.test(ca) ? +ca : Infinity, nb = /^\d+$/.test(cb) ? +cb : Infinity;
          return na !== nb ? na - nb : String(ca).localeCompare(String(cb));
        });
        this.rows = companies;
        await this.loadNotices(); // 承認の知らせ・試験の与信（2026-10-30・表が無ければ出さない）
        await this.loadOldCodes(); // 旧コード（2026-11-25・表が無ければ出さない）
        this.bmLoad(); // 銀行マスタ（2026-11-26・表が無ければ左の並びに出さない。読み終わるのは待たない）
        const fc = this.el('tmk-foot-count');
        if (fc) fc.textContent = companies.length.toLocaleString();
        // 接続先の表示は固定文にしない（本番サイトで「学習用DB」と出ていた・2026-09-09）
        const fdb = this.el('tmk-foot-db');
        if (fdb) fdb.textContent = (Sync.TORIHIKISAKI_DB && Sync.TORIHIKISAKI_DB.url) ? '学習用DB' : '本番DB';
      } catch (e) {
        const wrap = this.el('tmk-wrap');
        if (wrap) wrap.innerHTML = `<div class="alert warn">取引先マスタの読み込みに失敗しました: ${this.esc(String(e.message || e))}</div>`;
        return;
      }
    }
    this.go(this.view === 'detail' && !this.detail ? 'list' : this.view);
  },

  setFullBleed(on) {
    const m = document.querySelector('#main-screen main');
    if (!m) return;
    ['max-w-7xl', 'mx-auto', 'p-3', 'sm:p-6'].forEach(c => m.classList.toggle(c, !on));
  },

  // ===== ビュー切替 =====
  go(v) {
    if (v === 'new') { this.openChooser(); return; }
    // 未保存の編集・新規入力の取りこぼし防止
    if (!this.guardUnsaved()) return;
    this.view = v;
    this.markNav();
    this.el('tmk-title').textContent = this.TITLES[v] || '';
    if (v === 'list') this.renderList();
    else if (v === 'apichk') this.renderApiCheck();
    else if (v === 'hojin') this.renderHojinBulk();
    else if (v === 'bank') this.renderBankGlobal();
    else if (v === 'sys') this.renderSysGlobal();
    else if (v === 'history') this.renderHistGlobal();
    else if (v === 'ilog') this.renderIlogGlobal();
    else if (v === 'asc') this.renderAscGlobal();
    else if (v === 'group') this.renderGroupGlobal();
    else if (v === 'detail') this.renderDetail();
  },

  markNav() {
    const cur = this.view === 'detail' ? 'list' : (this.isNew ? 'new' : this.view);
    this.el('tmk-snav').querySelectorAll('a').forEach(a => a.classList.toggle('on', a.dataset.v === cur));
  },

  guardUnsaved() {
    if (this.isNew && (Object.keys(this.newVals).some(k => String(this.newVals[k]).trim() !== '') || this.newTypes.length)) {
      if (!confirm('入力中の新規登録が保存されていません。破棄して移動しますか？')) return false;
      this.isNew = false; this.newVals = {}; this.autoNew = {}; this.newTypes = []; this.newMethod = null; this.dupFrom = null; this.dupSeed = null;
    }
    const keys = Object.keys(this.pending);
    // 自動判定だけ（人は何も触っていない）なら黙って捨てる。見ただけで毎回聞かれるのを避ける
    if (keys.length && !keys.every(k => this.autoPaths[k])) {
      if (!confirm('未保存の変更があります。破棄して移動しますか？')) return false;
    }
    this.pending = {}; this.autoPaths = {}; this.autoWhy = {}; this.apiPaths = {};
    return true;
  },

  // ===== 一覧の値解決（company全列キャッシュ＋種別＋システムコードから） =====
  fmtVal(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v === true) return 'はい';
    if (v === false) return 'いいえ';
    if (typeof v === 'number') return v.toLocaleString();
    const s = String(v);
    // 日時（#120登録日時・#121最終更新日など）はUTC保存なので日本時間に直す。日付だけの値は触らない
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return this.jstStamp(s);
    return s;
  },

  getListVal(row, f) {
    if (f.no === 1) return String(+row.company_id);                       // 取引先マスタ番号（通し番号）
    if (this.SYSTEM_BY_NO[f.no]) return (this.codesByCid[row.company_id] || {})[this.SYSTEM_BY_NO[f.no]] || null;
    if (f.col === 'company_type.type_code')
      return (this.typesByCid[row.company_id] || []).map(t => TM_META.TYPE_CODES[t] || t).join('・') || null;
    if (f.no === 55) return this.majorClassOf(this.typesByCid[row.company_id] || []);
    const m = (f.col || '').match(/^company\.(.+)$/);
    if (!m) return null;                                                  // 1対多テーブルの項目は一覧では出せない（詳細で確認）
    const vals = m[1].split('/').map(s => this.fmtVal(row[s.trim()])).filter(Boolean);
    return vals.length ? vals.join(' ') : null;
  },

  matches(r, q, hits) {
    // 試験の会社（is_test＝dev6・dev7 などから来た箱・帯 00001〜09999）は「テストのみ」「すべて」のときだけ出す（2026-10-21）
    if (this.stateFilter === 'test') { if (!r.is_test) return false; }
    else if (this.stateFilter !== 'all' && this.stateFilter !== 'credit' && this.stateFilter !== 'notice' && r.is_test) return false;
    if (this.stateFilter === 'notice' && !this.noticeFor(r.company_id)) return false; // 承認の知らせが届いている（2026-10-30）
    if (this.stateFilter === 'credit' && !this.creditAlert(r.company_id)) return false; // 与信期限切れ・間近（2026-10-28）
    if (this.stateFilter === 'active' && r.is_suspended) return false;
    if (this.stateFilter === 'suspended' && !r.is_suspended) return false;
    if (this.stateFilter === 'temp' && (r.registration_stage !== 'temp' || r.is_suspended)) return false;
    if (this.typeFilter && !(this.typesByCid[r.company_id] || []).includes(this.typeFilter)) return false;
    if (!q) return true;
    if (hits && hits[r.company_id]) return true;   // 打った番号とぴったり同じコード・旧コード（2026-11-25）
    const code = (this.codesByCid[r.company_id] || {}).tera || '';
    return this.norm(r.official_name).includes(q) || this.norm(r.name_kana).includes(q)
      || this.norm(r.name_half).includes(q) || this.norm(r.corporate_number).includes(q)
      || this.norm(code).includes(q) || this.norm(String(r.company_id)).includes(q);
  },

  filtered() {
    const q = this.norm(this.filtQ);
    const hits = this._codeHits = this.codeHits(q);
    const a = (this.rows || []).filter(r => this.matches(r, q, hits));
    // 列見出しクリックのソート（空は末尾・数値は数値順・文字は日本語順）
    if (this.sortNo) {
      const f = this.sortNo === 1 ? null : this.fieldByNo(this.sortNo);
      const key = r => this.sortNo === 1 ? +r.company_id : (f ? this.getListVal(r, f) : null);
      const empty = v => v === null || v === undefined || v === '';
      const dir = this.sortDir;
      a.sort((x, y) => {
        const kx = key(x), ky = key(y);
        if (empty(kx)) return empty(ky) ? 0 : 1;
        if (empty(ky)) return -1;
        if (typeof kx === 'number' && typeof ky === 'number') return (kx - ky) * dir;
        return String(kx).localeCompare(String(ky), 'ja') * dir;
      });
    }
    return q ? this.hitsFirst(a, hits) : a;   // 打った番号とぴったり同じコードの会社をいちばん上に
  },

  // ===== 旧コード（2026-11-25 経理の依頼・見本「旧コード・社名の履歴・インボイスの日付」）=====
  //   寄せる前の取引先コード（tera と勘定奉行は全社同じ番号）。会社に何件でも持てる・番号は今のコードと合わせて 1 社だけ（DB のトリガも止める）。
  //   統合で寄せた会社（統合先のある欠番）のコードは、入れ直さずに寄せた先へ自動で出す。Salesforce へは送らない。
  async loadOldCodes() {
    try { this.oldCodes = await this.fetchAll('company_old_code', 'old_code_id,company_id,code,memo,created_by,created_at', 'old_code_id'); }
    catch (e) { this.oldCodes = null; }   // 表がまだ無い
  },
  /** 統合で寄せた会社から自動で出す旧コード（その会社の今のコードと、その会社に入っていた旧コード） */
  mergedOldCodes(cid, merged) {
    const out = [];
    ((merged || this.mergedSourcesMap())[cid] || []).forEach(x => {
      const t = (this.codesByCid[x.company_id] || {}).tera;
      if (t) out.push({ code: t, from: x, memo: '' });
      (this.oldCodes || []).filter(o => o.company_id === x.company_id).forEach(o => out.push({ code: o.code, from: x, memo: o.memo || '' }));
    });
    return out;
  },
  /** 打った番号とぴったり同じコードの会社: company_id → { rank, code, why }（rank 0＝今のコード・1＝旧コード） */
  codeHits(nq) {
    const out = {};
    if (!nq) return out;
    const put = (cid, rank, code, why) => { if (!out[cid] || rank < out[cid].rank) out[cid] = { rank, code: String(code), why: why || '' }; };
    const q4 = this.code4(nq);                           // 0859 と打っても 859 の会社が当たる（2026-12-09）
    const eq = code => this.code4(this.norm(code)) === q4;
    Object.keys(this.codesByCid).forEach(cid => { const t = this.codesByCid[cid].tera; if (t && eq(t)) put(cid, 0, t); });
    (this.oldCodes || []).forEach(o => { if (eq(o.code)) put(o.company_id, 1, o.code, o.memo); });
    const merged = this.mergedSourcesMap();
    Object.keys(merged).forEach(cid => this.mergedOldCodes(cid, merged).forEach(m => {
      if (eq(m.code)) put(cid, 1, m.code, `統合で寄せた ${m.from.company_id} ${m.from.official_name || ''}`);
    }));
    return out;
  },
  hitsFirst(arr, hits) {
    const rank = r => hits[r.company_id] ? hits[r.company_id].rank : 9;
    return arr.slice().sort((x, y) => rank(x) - rank(y));   // 同じ順位は元の並びのまま
  },
  oldCodeBadge(cid, hits) {
    const h = (hits || this._codeHits || {})[cid];
    return h && h.rank === 1 ? `<span class="badge b-red" style="margin-left:5px" title="${this.esc(h.why)}">旧コード ${this.esc(h.code)}</span>` : '';
  },
  /** その番号を今のコード・旧コードに持つ会社（skipId＝直している行）。無ければ null */
  codeOwner(code, skipId) {
    const n = this.code4(this.norm(code));               // 0034 と 34 は同じ番号（2026-12-09）
    const eq = x => this.code4(this.norm(x)) === n;
    const cid = Object.keys(this.codesByCid).find(c => ['tera', 'obc_onpre'].some(s => this.codesByCid[c][s] && eq(this.codesByCid[c][s])));
    if (cid) return { kind: '今のコード', row: this.rowById(cid), cid };
    const o = (this.oldCodes || []).find(x => eq(x.code) && x.old_code_id !== skipId);
    return o ? { kind: '旧コード', row: this.rowById(o.company_id), cid: o.company_id } : null;
  },

  /** 一覧の上の与信アラートの札＝期限切れ n 社・30 日以内 m 社（押すと絞り込み・もう一度で戻す）。無ければ出さない */
  creditAlertSummary() {
    let over = 0, soon = 0;
    (this.rows || []).forEach(r => { const a = this.creditAlert(r.company_id); if (!a) return; if (a.days < 0) over++; else soon++; });
    if (!over && !soon) return '';
    const parts = [];
    if (over) parts.push(`<span class="badge b-red">与信期限切れ ${over}</span>`);
    if (soon) parts.push(`<span class="badge b-amber">${this.CREDIT_WARN_DAYS}日以内 ${soon}</span>`);
    return `<button class="btn btn-sm" id="tmk-credit-alert" title="与信の有効期限が切れた・切れそうな会社だけに絞る（もう一度押すと戻す）">⚠ ${parts.join(' ')}</button>`;
  },

  // ===== 会社一覧 =====
  renderList() {
    const wrap = this.el('tmk-wrap');
    if (!wrap || this.rows === null) return;
    this.el('tmk-title').textContent = '会社一覧';
    const a = this.filtered();
    const pages = Math.max(1, Math.ceil(a.length / this.PER));
    if (this.page >= pages) this.page = pages - 1;
    if (this.page < 0) this.page = 0;
    const cols = this.listCols.map(no => this.fieldByNo(no)).filter(Boolean);

    const sortMark = no => this.sortNo === no ? (this.sortDir > 0 ? ' ▲' : ' ▼') : '';
    const thCls = no => 'sortable' + (this.sortNo === no ? ' sorted' : '');
    let html = `<div class="sub">棚卸で洗い出した <b>${this.rows.length.toLocaleString()}社</b>を全件収載（50社/ページ）。表示列は「表示列」で自由に選択。列見出しをクリックすると並べ替え（昇順→降順→解除）。取引先番号＝親コード（5 桁・10001〜。先頭が 0 は試験の会社＝「テストのみ」で表示）、コード＝teraServation／勘定奉行／Bill One 共通のシステムコード（取引先番号とは別物）。</div>
    <div class="tool">
      <button class="btn" id="tmk-colbtn">▤ 表示列（${cols.length}）</button>
      <select class="inp" id="tmk-state" title="状態で絞り込み">
        <option value="active"${this.stateFilter === 'active' ? ' selected' : ''}>有効のみ</option>
        <option value="suspended"${this.stateFilter === 'suspended' ? ' selected' : ''}>欠番のみ</option>
        <option value="temp"${this.stateFilter === 'temp' ? ' selected' : ''}>申請中のみ</option>
        <option value="test"${this.stateFilter === 'test' ? ' selected' : ''}>テストのみ</option>
        <option value="credit"${this.stateFilter === 'credit' ? ' selected' : ''}>与信期限切れ・間近</option>
        <option value="notice"${this.stateFilter === 'notice' ? ' selected' : ''}>与信の稟議あり</option>
        <option value="all"${this.stateFilter === 'all' ? ' selected' : ''}>すべて</option>
      </select>
      <select class="inp" id="tmk-type" title="種別で絞り込み">
        <option value=""${this.typeFilter === '' ? ' selected' : ''}>すべての種別</option>
        ${Object.keys(TM_META.TYPE_CODES).map(c => `<option value="${c}"${this.typeFilter === c ? ' selected' : ''}>${this.esc(TM_META.TYPE_CODES[c])}</option>`).join('')}
      </select>
      <span class="count">${a.length.toLocaleString()} 社</span>
      ${this.creditAlertSummary()}${this.noticeSummary()}
      <div class="pop ${this.colPopOpen ? 'on' : ''}" id="tmk-colpop"></div>
    </div>
    ${this.noticePanelHtml()}
    <div class="tblwrap"><table class="tbl"><thead><tr><th class="${thCls(1)}" data-sort="1" title="クリックで並べ替え">取引先番号${sortMark(1)}</th>${cols.map(f => `<th class="${thCls(f.no)}" data-sort="${f.no}" title="クリックで並べ替え">${this.esc(f.name)}${sortMark(f.no)}</th>`).join('')}</tr></thead><tbody>`;
    a.slice(this.page * this.PER, (this.page + 1) * this.PER).forEach(r => {
      const stateB = (r.is_test ? '<span class="badge b-slate" style="margin-left:5px" title="試験の org（dev6・dev7）から来た箱。作った org にだけ配り、本番 SF・PROCES.S には出ない">テスト' + (r.source_org_label ? '（' + this.esc(r.source_org_label) + '）' : '') + '</span>' : '')
        + (r.is_suspended ? '<span class="badge b-red" style="margin-left:5px">欠番</span>'
        : r.registration_stage === 'temp' ? '<span class="draftb">申請中</span>' : '')
        + this.creditBadge(r.company_id) + this.noticeBadge(r.company_id) + this.oldCodeBadge(r.company_id);
      html += `<tr data-cid="${this.esc(r.company_id)}"><td class="num">${this.esc(r.company_id)}</td>` +
        cols.map((f, i) => {
          const v = this.getListVal(r, f);
          const nm = i === 0 || f.no === 2 ? 'nm' : '';
          return `<td class="${nm}">${f.no === 2 ? this.esc(v || '') + stateB : (this.esc(v || '') || '<span class="mf">—</span>')}</td>`;
        }).join('') + '</tr>';
    });
    html += `</tbody></table></div>
    <div class="pager"><button class="btn" id="tmk-pgp" ${this.page === 0 ? 'disabled' : ''}>← 前へ</button><span class="mf tnum">${this.page + 1} / ${pages}</span><button class="btn" id="tmk-pgn" ${this.page >= pages - 1 ? 'disabled' : ''}>次へ →</button></div>`;
    wrap.innerHTML = html;

    this.el('tmk-colbtn').onclick = e => { e.stopPropagation(); this.colPopOpen = !this.colPopOpen; this.renderList(); };
    if (this.colPopOpen) this.renderColPop();
    this.el('tmk-state').onchange = e => { this.stateFilter = e.target.value; this.page = 0; this.renderList(); };
    const crBtn = this.el('tmk-credit-alert');
    if (crBtn) crBtn.onclick = () => { this.stateFilter = this.stateFilter === 'credit' ? 'all' : 'credit'; this.page = 0; this.renderList(); };
    const ntBtn = this.el('tmk-notice-filter');
    if (ntBtn) ntBtn.onclick = () => { this.stateFilter = this.stateFilter === 'notice' ? 'active' : 'notice'; this.page = 0; this.renderList(); };
    wrap.querySelectorAll('[data-nopen]').forEach(b => b.onclick = e => { e.stopPropagation(); this.openNotice(+b.dataset.nopen); });
    this.el('tmk-type').onchange = e => { this.typeFilter = e.target.value; this.page = 0; this.renderList(); };
    wrap.querySelectorAll('th[data-sort]').forEach(th => th.onclick = () => {
      const no = +th.dataset.sort;
      if (this.sortNo === no) { if (this.sortDir === 1) this.sortDir = -1; else { this.sortNo = null; this.sortDir = 1; } }
      else { this.sortNo = no; this.sortDir = 1; }
      this.page = 0; this.renderList();
    });
    wrap.querySelectorAll('tr[data-cid]').forEach(tr => tr.onclick = () => this.openDetail(tr.dataset.cid));
    this.el('tmk-pgp').onclick = () => { this.page--; this.renderList(); };
    this.el('tmk-pgn').onclick = () => { this.page++; this.renderList(); };
  },

  renderColPop() {
    const pop = this.el('tmk-colpop');
    if (!pop) return;
    let h = '<div style="font-size:11px;color:var(--mf);margin-bottom:6px">一覧に表示する項目を選択（会社の項目・種別・システムコードが一覧に出せます。一覧形式の項目は詳細で確認）</div>';
    TM_META.BLOCK_ORDER.forEach(b => {
      const fs = TM_META.FIELDS.filter(f => f.block === b && f.no !== 1);
      if (!fs.length) return;
      h += `<h5>${this.esc(b)}</h5>`;
      fs.forEach(f => {
        h += `<label class="ck"><input type="checkbox" data-col="${f.no}" ${this.listCols.includes(f.no) ? 'checked' : ''}>${this.esc(f.name)}</label>`;
      });
    });
    pop.innerHTML = h;
    pop.querySelectorAll('input[data-col]').forEach(cb => cb.onchange = () => {
      const no = +cb.dataset.col;
      if (cb.checked) { if (!this.listCols.includes(no)) this.listCols.push(no); }
      else this.listCols = this.listCols.filter(x => x !== no);
      this.listCols.sort((a, b) => a - b);
      localStorage.setItem(this.LS.cols, JSON.stringify(this.listCols));
      this.renderList();
    });
    pop.onclick = e => e.stopPropagation();
  },

  // ===== 詳細（ページ遷移型） =====
  // opt.keepPending: 承認の知らせの窓・試験の与信の［消す］のあとに同じ会社を開き直す＝会社の画面の未保存の変更（自動判定の分を含む）は
  //   窓の保存と別物なので混ぜずに残し、「破棄しますか」も出さない。知らせの窓も自動では出し直さない（2026-10-31 坂本さん）
  async openDetail(cid, opt) {
    const keep = !!(opt && opt.keepPending && this.detail && this.detail.company && this.detail.company.company_id === cid);
    if (!keep && !this.guardUnsaved()) return;
    const kept = keep ? { pending: this.pending, autoPaths: this.autoPaths, autoWhy: this.autoWhy, apiPaths: this.apiPaths, basisDraft: this.basisDraft } : null;
    const wrap = this.el('tmk-wrap');
    if (wrap) wrap.innerHTML = '<p class="mf" style="padding:20px">読み込み中…</p>';
    try {
      const sb = this.getClient();
      const one = t => sb.from(t).select('*').eq('company_id', cid);
      const [co, ty, sc, ba, bi, pl, cc, cl, st, cu, sp, br, hi, pt, nh, dc, cs] = await Promise.all([
        one('company'), one('company_type'), one('system_code'), one('bank_account'),
        one('company_billing'), one('permit_license'),
        sb.from('compliance_check').select('*').eq('company_id', cid).order('checked_on', { ascending: false }).order('check_id', { ascending: false }),
        one('credit_line'), one('company_subcontractor'), one('company_customer'), one('company_scrap'),
        sb.from('branch').select('*').eq('company_id', cid).order('branch_no'),
        sb.from('company_history').select('*').eq('company_id', cid).order('changed_at', { ascending: false }).limit(1000),
        sb.from('payment_term').select('*').eq('company_id', cid).order('priority'),
        sb.from('company_name_history').select('*').eq('company_id', cid).order('changed_on'),
        sb.from('document').select('*').eq('company_id', cid).order('document_id'),
        one('compliance_survey'),
      ]);
      const err = [co, ty, sc, ba, bi, pl, cc, cl, st, cu, sp, br, hi, pt, nh, dc, cs].find(r => r.error);
      if (err) throw new Error(err.error.message);
      this.detail = {
        company: (co.data || [])[0] || {},
        company_type: ty.data || [], system_code: sc.data || [], bank_account: ba.data || [],
        company_billing: bi.data || [], permit_license: pl.data || [],
        compliance_check: cc.data || [], credit_line: cl.data || [],
        company_subcontractor: st.data || [], company_customer: cu.data || [], company_scrap: sp.data || [],
        branch: br.data || [], company_history: hi.data || [],
        payment_term: pt.data || [], company_name_history: nh.data || [],
        document: dc.data || [], compliance_survey: cs.data || [],
      };
      await this.bmWarm(this.detail.bank_account);   // 口座カードに銀行マスタの名前を出す（2026-11-26・銀行マスタが無い／空なら何もしない）
      // 試験の与信・届いている承認の知らせ（2026-10-30）。表が無い（credit_notice.sql 未実行）なら null＝出さない
      const [tc, nt] = await Promise.all([
        sb.from('credit_line_test').select('*').eq('company_id', cid).order('org_id'),
        sb.from('credit_notice').select('*').eq('company_id', cid).is('done_at', null).order('received_at'),
      ]);
      this.detail.credit_line_test = tc.error ? null : (tc.data || []);
      this.detail.notices = nt.error ? null : (nt.data || []);
      // AIの点検の最新 1 件（2026-11-02）。表が無い（company_ai_check.sql 未実行）なら null
      const ac = await sb.from('company_ai_check').select('*').eq('company_id', cid).order('requested_at', { ascending: false }).limit(1);
      this.aiCheck = ac.error ? null : ((ac.data || [])[0] || null);
      // 旧コード（2026-11-25）。表が無い（company_old_code.sql 未実行）なら null＝カードを出さない
      const oc = await sb.from('company_old_code').select('*').eq('company_id', cid).order('old_code_id');
      this.detail.company_old_code = oc.error ? null : (oc.data || []);
      if (!oc.error) this.oldCodes = (this.oldCodes || []).filter(o => o.company_id !== cid).concat(oc.data || []);
      await this.loadAscDetail(cid);  // 反社チェック（2026-11-15）。表が無ければ null＝枠に「まだ入っていない」
      this.sel = cid;
      this.dtab = 'basic';
      this.fmtFocus = 0;
      this.pending = {}; this.autoPaths = {}; this.autoWhy = {}; this.apiPaths = {};
      if (kept) Object.assign(this, kept); // 窓のあと＝会社の画面の未保存の変更をそのまま
      this.bankEdit = null;
      this.rowEdit = null;
      this.branchEdit = null;
      this.isNew = false;
      this.enrichNotice = null;
      this._cmodeDraft = null;   // 与信の取り方の radio で「グループ」を押しただけ（与信先はまだ）の状態は会社ごと
      this.view = 'detail';
      this.markNav();
      this.applyAutoJudgeDetail();
      this.renderDetail();
      const firstOpen = (this.detail.notices || []).find(n => this.noticeShown(n));
      if (!keep && firstOpen) this.showNoticeWindow(firstOpen); // 会社を開いたら稟議の窓（審査中・承認済み。差し戻し中は与信の段に 1 行だけ）
      const scroller = document.scrollingElement || document.documentElement;
      scroller.scrollTop = 0;
    } catch (e) {
      if (wrap) wrap.innerHTML = `<div class="alert warn">詳細の読み込みに失敗しました: ${this.esc(String(e.message || e))}</div>`;
    }
  },

  // 項目の適用判定（モックのapplicable: 共通(*)＋種別のブロック）
  applicable(f, types) {
    if (f.types.includes('*')) return true;
    const blocks = new Set();
    (types || []).forEach(t => (TM_META.TYPE_BLOCKS[t] || []).forEach(b => blocks.add(b)));
    return blocks.has(f.block);
  },
  appFields(types) { return TM_META.FIELDS.filter(f => this.applicable(f, types)); },
  isRequired(f, types) {
    return f.must === '必須' && (f.types.includes('*') || (types || []).some(t => f.types.includes(t)));
  },

  detailTypes() {
    return ((this.detail && this.detail.company_type) || []).map(t => TM_META.TYPE_CODES[t.type_code]).filter(Boolean);
  },

  // DBの生値（表示用の resolveField と違い、加工しない）
  rawValue(f, d) {
    const m = (f.col || '').match(/^(\w+)\.([^/]+)$/);
    if (!m) return null;
    const row = m[1] === 'company' ? d.company : (d[m[1]] || [])[0];
    if (!row) return null;
    const v = row[m[2].trim()];
    return v === undefined ? null : v;
  },

  // 項目の値をDBから解決（閲覧表示用・複数行は改行）
  resolveField(f, d) {
    if (!f.col || f.col === '-.-') return null;
    if (f.no === 1) return d.company.company_id ? String(+d.company.company_id) : null;
    const m = f.col.match(/^(\w+)\.(.+)$/);
    if (!m) return null;
    const table = m[1];
    const cols = m[2].split('/').map(s => s.trim()).filter(c => c && c !== '*');
    if (table === 'system_code') {
      const sys = this.SYSTEM_BY_NO[f.no];
      const row = (d.system_code || []).find(r => r.system === sys);
      return row ? row.code : null;
    }
    if (table === 'company_type') {
      return (d.company_type || []).map(t => TM_META.TYPE_CODES[t.type_code] || t.type_code).join('・') || null;
    }
    if (table === 'permit_license') {
      const typeByNo = { 86: 'construction', 87: 'construction', 88: 'construction', 89: 'demolition', 90: 'waste', 91: 'dispatch' };
      const rows = (d.permit_license || []).filter(r => !typeByNo[f.no] || r.permit_type === typeByNo[f.no]);
      const vals = rows.map(r => cols.map(c => this.fmtVal(r[c] !== undefined ? r[c] : r.permit_number)).filter(Boolean).join(' ／ ')).filter(Boolean);
      return vals.length ? vals.join('\n') : null;
    }
    if (table === 'payment_term') {
      // 構造化列（締日/支払日/サイト）から読める要約を組む。term_code は名称・備考
      const vals = (d.payment_term || []).slice().sort((a, b) => (a.priority || 1) - (b.priority || 1))
        .map(r => this.termSummary(r)).filter(Boolean);
      return vals.length ? vals.join('\n') : null;
    }
    if (table === 'document') {
      const dt = this.DOC_BY_NO[f.no] || (f.no === 117 ? 'survey' : null);
      const vals = (d.document || []).filter(r => !dt || r.doc_type === dt)
        .map(r => [r.file_url, r.valid_until ? `（期限 ${r.valid_until}）` : ''].join('')).filter(Boolean);
      return vals.length ? vals.join('\n') : null;
    }
    if (table === 'compliance_survey' && f.no === 43) {
      // モックの仮想列 collected_on はDDLに無い＝送付日/回答日で回収状況を表す
      const r = (d.compliance_survey || [])[0];
      if (!r || (!r.sent_on && !r.answered_on)) return null;
      return [r.sent_on ? `送付 ${r.sent_on}` : null, r.answered_on ? `回答 ${r.answered_on}` : '未回答'].filter(Boolean).join(' ／ ');
    }
    let rows;
    if (table === 'company') rows = d.company ? [d.company] : [];
    else rows = d[table] || [];
    if (table === 'compliance_check') rows = rows.filter(r => !r.is_test).slice(0, 1);  // 試し（テスト環境）の回は欄に出さない
    const vals = rows.map(r => cols.map(c => this.fmtVal(r[c])).filter(Boolean).join(' ／ ')).filter(Boolean);
    return vals.length ? vals.join('\n') : null;
  },

  // 編集できる項目か（1社1行テーブル・承認不要・非ロック・非JSONB・単一列）
  // フォーム内で編集できるか。承認制でも MANUAL_OK の項目（反社系）は通す。
  // 🔴isEditable() 自体は緩めない＝CSV取込の対象列判定にも使われており、
  //   承認制の項目がCSVで一括更新できるようになるのは意図しないため。
  MANUAL_TABLES: ['company', 'compliance_check'],
  isFormEditable(f) {
    // 最新の反社チェックが RoboRobo の回なら、その欄は直せない（結果は DB が決める・判断は RoboRobo の画面で）
    if (f.col && f.col.startsWith('compliance_check.') && this.detail) {
      const cur = (this.detail.compliance_check || []).filter(r => !r.is_test)[0];
      if (cur && cur.source === 'roborobo') return false;
    }
    if (this.isEditable(f)) return true;
    if (!this.MANUAL_OK[f.no]) return false;
    if (!f.col || f.col === '-.-' || f.col.includes('/')) return false;
    if (this.LOCKED_COLS.includes(f.col)) return false;
    if ((f.dtype || '').toUpperCase().includes('JSONB')) return false;
    return this.MANUAL_TABLES.includes(f.col.split('.')[0]);
  },

  isEditable(f) {
    if (!f.col || f.col === '-.-') return false;
    if (f.approval) return false;
    if (f.col.includes('/')) return false;
    if (this.LOCKED_COLS.includes(f.col)) return false;
    if ((f.dtype || '').toUpperCase().includes('JSONB')) return false;
    return this.EDITABLE_TABLES.includes(f.col.split('.')[0]);
  },

  // 日付の文字列 → 'YYYY-MM-DD'。日付として読めなければ null（2026-11-25）。
  //   CSV を Excel で開いて保存すると 2025-04-01 が 2025/4/1 になる＝CSV取込で「同じ値」と見なせるよう形をそろえる。
  //   受ける形: 2025-04-01／2025/4/1／2025.4.1／2025年4月1日（全角の数字も）。暦に無い日（2/30 など）は読めない扱い
  isoDate(s) {
    const t = String(s == null ? '' : s).normalize('NFKC').trim();
    const m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/.exec(t) || /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(t);
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (y < 1000 || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return m[1] + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  },
  isDateDt(dtype) { const dt = (dtype || '').toUpperCase(); return dt.startsWith('DATE') && !dt.startsWith('DATETIME'); },

  // 入力文字列 → DB値（dtype文字列で判定。f.dtype でも sub.dtype でも使えるよう分離）
  normInDt(dtype, s, norm) {
    const dt = (dtype || '').toUpperCase();
    let t = String(s == null ? '' : s).trim();
    if (t === '') return null;
    if (norm === 'cid' && /^\d{1,5}$/.test(t)) t = t.padStart(5, '0');   // 取引先番号は 5 桁ゼロ埋め（試験の帯は先頭 0）
    if (norm === 'code4') t = this.code4(t);   // tera・勘定奉行オンプレのコードは、先頭の 0 を外した形にそろえる（2026-12-09）
    if (dt.startsWith('BOOLEAN')) return t === 'true' || t === 'はい';
    if (/^(BIGINT|INTEGER|SMALLINT)/.test(dt)) {
      const n = Number(t.replace(/,/g, ''));
      return Number.isFinite(n) ? n : null;
    }
    if (/^NUMERIC/.test(dt)) {   // 持株比率(%) など小数あり（2026-11-04）
      const n = Number(t.replace(/,/g, '').replace(/％|%/g, ''));
      return Number.isFinite(n) ? n : null;
    }
    if (this.isDateDt(dtype)) return this.isoDate(t) || t;   // 2025/4/1 → 2025-04-01。読めない値はそのまま返す（inputErrorDt が断る）
    return t;
  },
  normIn(f, s) { return this.normInDt(f.dtype, s); },
  /** tera・勘定奉行オンプレのコードの形（2026-12-09）: 数字だけ（全角も可）で 0〜9999 なら、先頭の 0 を外す（0859 → 859）。ほか（X0001・5 桁以上）は打ったまま。
   *  DB も同じ決まりでそろえる（supabase/tera_code_auto.sql の tera_code_no） */
  code4(s) {
    const raw = String(s === null || s === undefined ? '' : s).trim();
    const t = raw.normalize('NFKC').trim();
    return /^0*\d{1,4}$/.test(t) ? String(Number(t)) : raw;
  },
  isCode4Path(path) { const p = this.parsePath(path); return !!(p && p.table === 'system_code' && this.CODE4_SYS[p.keyVal] && p.column === 'code'); },

  inputErrorDt(dtype, s) {
    const dt = (dtype || '').toUpperCase();
    const t = String(s == null ? '' : s).trim();
    if (t === '') return null;
    if (/^(BIGINT|INTEGER|SMALLINT)/.test(dt) && !/^-?[\d,]+$/.test(t)) return '数値で入力してください';
    if (/^NUMERIC/.test(dt) && !/^-?\d+(\.\d+)?\s*[%％]?$/.test(t)) return '数値で入力してください（例: 62.5）';
    if (this.isDateDt(dtype) && !this.isoDate(t)) return '日付で入力してください（例: 2026-04-01）';
    const m = dt.match(/^(VARCHAR|CHAR)\((\d+)\)/);
    if (m) {
      const len = [...t].length, max = +m[2];
      if (m[1] === 'CHAR' && len !== max) return `${max}桁で入力してください（現在${len}桁）`;
      if (len > max) return `${max}文字以内で入力してください（現在${len}文字）`;
    }
    return null;
  },
  inputError(f, s) { return this.inputErrorDt(f.dtype, s); },

  // 金額欄（BIGINT）の値と表示。値=数字だけ（全角数字・カンマ・空白を剥がす）／表示=3桁ごとのカンマ。
  //   数字以外が混じる値は触らずそのまま返す（保存時にDBが弾く＝今までと同じ）。桁数に上限を置かないよう文字列で整形する
  amtRaw(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .replace(/[,，\s]/g, '');
  },
  amtFmt(v) {
    const s = this.amtRaw(v);
    if (!/^-?\d+$/.test(s)) return s;
    const neg = s.startsWith('-'), d = neg ? s.slice(1) : s;
    return (neg ? '-' : '') + d.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  },
  // 項目が金額欄なら表示用に整える（API候補の前→後・確認ダイアログで使う）
  amtIf(f, v) { return /^BIGINT/i.test((f && f.dtype) || '') ? this.amtFmt(v) : v; },

  sameVal(a, b) {
    const n = v => (v === null || v === undefined || v === '') ? null : v;
    const x = n(a), y = n(b);
    if (x === null && y === null) return true;
    if (x === null || y === null) return false;
    return String(x) === String(y);
  },

  // ※モックの「入力元→配布先」表示（SRC/srcKey/ioPill/背景色）は 2026-08-26 坂本さん指示で廃止。
  //   設計上の取得元は各項目の f.source（メタデータ）に残っており、必要になれば再表示できる。

  // 凡例＝データの出所（値の右のバッジの読み方）。設計上の入力元凡例は廃止（坂本さん指示で整理）
  ioLegend() {
    return '<div style="font-size:11px;color:var(--mf2);margin-bottom:12px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;background:var(--muted);border:1px solid var(--border);border-radius:8px;padding:7px 12px">' +
      '<b>データの出所:</b>' +
      '<span><span class="src mig">移行</span> 棚卸2026の移行データのまま</span>' +
      '<span><span class="src edit">手入力</span> 画面・CSVで人が入力</span>' +
      '<span><span class="src pleasanter">Pleasanter</span> 新規取引会社一覧（Pleasanter）から取込</span>' +
      '<span><span class="src api">国税庁API・gBizINFO API</span> 外部API（登記情報）から取得（人が採用）</span>' +
      '<span><span class="src code">コード</span> 取引先番号（親コード）の採番・各システム側のコード</span>' +
      '<span class="mf">🔒＝承認が必要な項目（右の口座カードから申請）</span></div>';
  },

  // ===== 出所バッジ  // ===== 出所バッジ＝「この値が実際どこから来たか」（坂本さん指示 2026-08-26・再改訂） =====
  // 🔴設計上の取得元（モックのsrcKey）ではなく、**実際の出所**を表示する。
  //   判定材料: company_history（項目ごとの変更記録・changed_byに経路の印）＋ data_source（作成時の経路）。
  //   現状はほぼ全て移行データ（2,563社=data_source'migration'）＝既定は「移行」で正しい（坂本さん確認済み）。
  //   履歴が付いた項目から「手入力」「gBizINFO API」等に変わっていく。

  // changed_by の文字列 → バッジ。API経路は applyCsv の sourceTag で「(gBizINFO)」の形の印が残る
  provenanceOf(changedBy) {
    const s = String(changedBy || '');
    if (/\(gBizINFO/i.test(s)) return ['api', 'gBizINFO API'];
    if (/\(郵便番号API/.test(s)) return ['api', '郵便番号API'];   // 〒⇄住所の入力補助（2026-09-11）
    if (/\(Sansan/i.test(s)) return ['api', 'Sansan API'];
    if (/\(国税庁|\(invoice/i.test(s)) return ['api', '国税庁API'];
    if (/\(AIの点検\)/.test(s)) return ['api', 'AIの点検'];   // AIの点検の［案を入れる］→ 経理が保存（2026-11-02）
    if (/\(自動判定\)/.test(s)) return ['auto', '自動判定'];
    if (/\(自動採番\)/.test(s)) return ['auto', '自動採番'];   // tera の取引先コードを DB が振った（assign_tera_code・2026-12-09）
    if (/Pleasanter/i.test(s)) return ['pleasanter', 'Pleasanter'];   // 新規取引会社一覧（Pleasanter）からの取込（2026-09-08）
    if (/migration/i.test(s)) return ['mig', '移行'];
    if (/一括/.test(s)) return ['auto', '一括処理'];   // 「坂本(表記統一・一括)」等＝スクリプトによる一括反映（2026-09-09・手入力と区別）
    return ['edit', '手入力'];   // 人名（画面編集・手動CSV取込）
  },

  // 項目に対応する履歴の最新行を引く。
  //   編集パスがある項目 → 各パスの histColName（キー付き='key.col'・JSONB='col.key'）で照合
  //   それ以外（承認制・カード系）→ 従来どおり col の '/' 分解で照合
  latestHistoryFor(f, d) {
    const paths = this.fieldPaths(f);
    const cands = [];   // {table, col}
    if (f.no === 53) cands.push({ table: 'company_type', col: 'type_code' });
    if (paths.length) {
      paths.forEach(path => {
        const p = this.parsePath(path);
        if (p) cands.push({ table: p.table, col: this.histColName(p) });
      });
    } else if (!cands.length) {
      const m = (f.col || '').match(/^(\w+)\.(.+)$/);
      if (!m) return null;
      m[2].split('/').map(c => c.trim()).forEach(c => cands.push({ table: m[1], col: c }));
    }
    // company_history は changed_at 降順で取得済み → 最初に見つかった行が最新
    return (d.company_history || []).find(h =>
      cands.some(c => h.table_name === c.table && h.column_name === c.col)) || null;
  },

  srcOf(f) {
    if (f.approval) return ['lock', '🔒承認'];
    const d = this.detail;
    const pend = this.fieldPaths(f).filter(p => this.pending[p] !== undefined);
    // 自動判定で入った（人が触っていない）未保存値は「自動判定」と見せる。人が触れば「編集中」
    if (pend.length) {
      if (pend.every(p => this.apiPaths[p])) return ['api', this.apiPaths[pend[0]] + '（未保存）'];
      return pend.every(p => this.autoPaths[p]) ? ['auto', '自動判定'] : ['edit', '編集中'];
    }
    if (f.no === 1) return ['code', 'コード'];
    if (f.no === 55) return this.majorClassOf(this.pendingTypeCodes()) ? ['auto', '種別から自動'] : ['none', '—'];
    const v = this.fieldDisplay(f, d);
    if (v === null || String(v).trim() === '') return ['none', '—'];
    // システムが自動記録する項目（#120 登録日時/登録者・#121 最終更新日/更新者）は履歴行を持たない
    // → その値を書いた主体（created_by / updated_by）で出所を出す（2026-09-09 坂本さん指摘: 編集後も「移行」のままだった）
    if (f.no === 120) return this.provenanceOf(d.company.created_by);
    if (f.no === 121) return this.provenanceOf(d.company.updated_by);
    // 値がある → 実際の出所を履歴から判定。履歴が無ければ移行データのまま
    const h = this.latestHistoryFor(f, d);
    if (h) return this.provenanceOf(h.changed_by);
    if (this.SYSTEM_BY_NO[f.no]) return ['code', 'コード'];   // 移行で入った各システムコード
    return ['mig', (d.company.data_source || '') === 'migration' ? '移行' : '手入力'];
  },

  // 項目の表示値（読み取り用）。編集パスがある項目は各パスの生値・無ければ resolveField
  fieldDisplay(f, d) {
    if (f.no === 55) return this.majorClassOf(this.pendingTypeCodes());
    const plan = this.editPlan(f);
    if (plan && plan.kind === 'single') return this.fmtVal(this.rawByPath(plan.path, d));
    if (plan && plan.kind === 'multi') {
      const vals = plan.subs.map(s => this.fmtVal(this.rawByPath(s.path, d))).filter(Boolean);
      return vals.length ? vals.join(' ／ ') : null;
    }
    return this.resolveField(f, d);
  },

  // ===== 入力チェック（決まった規則・その場で出す）＝2026-11-02 まで「AIチェック」と呼んでいたもの（AI は使っていない）。AIの点検は aiCheckHtml =====
  aiChecks(getv, types) {
    const out = [];
    const hj = getv(this.fieldByNo(6)) || '';
    if (!String(hj).trim()) out.push(['warn', '法人番号が未入力']);
    else if (!/^\d{13}$/.test(String(hj))) out.push(['err', '法人番号が13桁でない（' + String(hj).length + '文字）']);
    else out.push(['ok', '法人番号OK（T' + hj + ' 生成可）']);
    if (!String(getv(this.fieldByNo(7)) || '').trim()) out.push(['warn', '代表者名が未入力']);
    const missing = TM_META.FIELDS.filter(f => this.isRequired(f, types) && !String(getv(f) || '').trim());
    missing.slice(0, 8).forEach(f => out.push(['warn', '必須未入力: ' + f.name]));
    if (missing.length > 8) out.push(['warn', `…ほか必須未入力 ${missing.length - 8}件`]);
    if (!out.some(x => x[0] !== 'ok')) out.push(['ok', '点検OK']);
    return out;
  },
  aiHtml(getv, types) {
    return this.aiChecks(getv, types).map(([k, m]) => `<div class="airow ${k}">${k === 'ok' ? '✓' : k === 'err' ? '✕' : '⚠'} ${this.esc(m)}</div>`).join('');
  },

  // ===== フィールドレンダラ（モックの5形式・共有） =====
  // api = {
  //   get(path)          → 入力欄の現在値（未保存の編集を含む・文字列）
  //   set(f, path, val)  → 編集の反映（pending / newVals へ）
  //   val(f)             → 読み取り表示の文字列（編集不可・カード系の項目）
  //   srcOf(f)           → 出所バッジ [cls, label]
  //   types()            → 現在の種別ラベル配列（#53の表示に使う）
  //   setTypes(codes)    → #53チェックボックスの反映。新規画面は種別チップで選ぶため null
  // }
  // 🔴背景色（入力元の色分け）は廃止（坂本さん指示 2026-08-26）。
  //   色は「設計上の取得元」を表していたが、実際の出所は右の出所バッジが正となったため、
  //   二重の表現をやめて入力欄は白に統一する。
  inputByDtype(path, dtype, val, opts, off) {
    const dt = (dtype || '').toUpperCase();
    const p = this.esc(path);
    const v = val === null || val === undefined ? '' : String(val);
    const o = opts || {};
    // 連動グレーアウト（他項目の値で入力できない）。値は残したまま操作だけ止める
    const dis = off ? ' disabled' : '';
    if (dt.startsWith('BOOLEAN')) {
      const cur = v === 'true' || v === 'はい' ? 'true' : (v === 'false' || v === 'いいえ' ? 'false' : '');
      return `<select data-path="${p}"${dis}>` +
        `<option value=""${cur === '' ? ' selected' : ''}>（未設定）</option>` +
        `<option value="true"${cur === 'true' ? ' selected' : ''}>はい</option>` +
        `<option value="false"${cur === 'false' ? ' selected' : ''}>いいえ</option></select>`;
    }
    if (dt.startsWith('DATE') && !dt.startsWith('DATETIME')) return `<input type="date" data-path="${p}" value="${this.esc(v.slice(0, 10))}"${dis}>`;
    if (o.options) {
      // 🔴選択肢に無い既存値は必ず option として残す。消すと編集した瞬間に元の値が失われる
      //   （移行データには不正値も混じっている＝見えるようにして人が直せる状態にする）
      const lbl = x => (o.optionLabels && o.optionLabels[x]) || x;
      const unknown = v !== '' && o.options.indexOf(v) < 0;
      return `<select data-path="${p}"${dis}><option value=""${v === '' ? ' selected' : ''}>（未設定）</option>` +
        (unknown ? `<option value="${this.esc(v)}" selected>${this.esc(v)}（現在値・選択肢外）</option>` : '') +
        o.options.map(x => `<option value="${this.esc(x)}"${v === x ? ' selected' : ''}>${this.esc(lbl(x))}</option>`).join('') + '</select>';
    }
    // 自由記述（TEXT）は3行のテキストエリア＝改行して書ける（2026-09-08 坂本さん指示・備考など）
    if (dt === 'TEXT') return `<textarea data-path="${p}" rows="3"${dis}>${this.esc(v)}</textarea>`;
    // 金額（BIGINT: 資本金・売上高・与信限度額・与信使用状況）は3桁ごとのカンマ付きで見せる（2026-09-11 坂本さん指示）。
    //   保存する値は数字だけ＝入力時に amtRaw で剥がし、欄を離れたときに amtFmt で整える（入力中はカーソルを動かさない）
    if (dt === 'BIGINT') return `<input type="text" inputmode="numeric" class="amt" data-path="${p}" data-amt="1" value="${this.esc(this.amtFmt(v))}"${dis}>`;
    const m = dt.match(/^(?:VARCHAR|CHAR)\((\d+)\)/);
    return `<input type="text" data-path="${p}" value="${this.esc(v)}" ${m ? `maxlength="${m[1]}"` : ''}${dis}>`;
  },
  // 🔴DBの日時列は TIMESTAMP（タイムゾーンなし）で、Supabaseの now() は **UTC** で入る。
  //   そのまま出すと9時間前にずれる（2026-08-28に坂本さん指摘→実測で確認）ため、
  //   UTCとみなして日本時間に直して表示する。
  //   将来 timestamptz に移行したらオフセット付きで来るので、その場合は素直に解釈する。
  jstStamp(v) {
    const raw = String(v === null || v === undefined ? '' : v).trim();
    if (!raw) return '';
    const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw);
    const d = new Date(hasTz ? raw : raw.replace(' ', 'T') + 'Z');
    if (isNaN(d.getTime())) return raw.replace('T', ' ').slice(0, 16);
    const p = new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d).reduce((o, x) => (o[x.type] = x.value, o), {});
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  },

  roInput(text) {
    return `<input type="text" value="${this.esc(text === null || text === undefined ? '' : String(text))}" disabled>`;
  },

  // 🔴詳細を開いた時点で、空欄の #14/#15 に判定値を流し込む（2026-08-28 坂本さん指示＝ボタンを押させない）。
  //   ・空欄のときだけ＝人が入れた値・移行値は絶対に上書きしない
  //   ・未保存の変更として積むので、保存を押せば履歴に「自動判定」の印つきで残る
  //   ・人が触っていない自動判定だけの状態なら、離脱時に確認せず黙って捨てる（guardUnsaved）
  applyAutoJudgeDetail() {
    Object.keys(this.AUTO_BY_NO).forEach(noStr => {
      const no = Number(noStr);
      const f = this.fieldByNo(no);
      const plan = f && this.editPlan(f);
      if (!plan || !plan.path) return;
      if (String(this.editValOf(plan.path) || '').trim() !== '') return;   // 既に値がある＝触らない
      const j = this.autoJudge(no, p => this.editValOf(p));
      if (!j) return;
      this.pending[plan.path] = j.val;
      this.autoPaths[plan.path] = true;
      this.autoWhy[plan.path] = j.why;
    });
  },

  // #86 29業種チェックグリッド。値は hidden input（data-path）に「略号=般;…」で持ち、
  // チップ操作のたびに再直列化して input イベントを発火＝既存の pending/保存/出所バッジ機構に乗る
  k29ControlHtml(path, val) {
    const st = this.k29Parse(val);
    const v = val === null || val === undefined ? '' : String(val);
    const cells = this.K29.map(k => {
      const cur = st.map[k.t] || '';
      return `<div class="k29c${cur ? ' sel' : ''}" data-k29t="${this.esc(k.t)}" title="${this.esc(k.full)}">` +
        `<span class="k29n">${this.esc(k.n)}</span>` +
        ['未', '般', '特'].map(x => `<button type="button" class="k29b${cur === x ? ' on' : ''}" data-k29v="${x}" title="${x === '未' ? '許可あり・一般か特定かは未確認' : x === '般' ? '一般建設業' : '特定建設業'}">${x}</button>`).join('') +
        '</div>';
    }).join('');
    const notes = [];
    if (Object.keys(st.legacy).length) notes.push('移行の旧列（とび土工/解体）は「と」「解」と連動して保存されます');
    if (st.extra.length) notes.push(`選択肢外の値（そのまま保持）: ${this.esc(st.extra.join(';'))}`);
    return `<div class="k29" data-k29-legacy="${this.esc(JSON.stringify(st.legacy))}" data-k29-extra="${this.esc(JSON.stringify(st.extra))}">` +
      `<input type="hidden" data-path="${this.esc(path)}" value="${this.esc(v)}">` +
      `<div class="k29g">${cells}</div>` +
      `<div class="k29f"><span class="k29cnt"></span><span class="k29lg">未＝許可あり・一般／特定は未確認</span>${notes.length ? `<span class="k29lg">${notes.join(' ／ ')}</span>` : ''}</div></div>`;
  },

  // #93 47都道府県のチェックグリッド。値は hidden input（data-path）に
  // 「都道府県名;都道府県名;…」で持ち、操作のたびに再直列化して既存の pending/保存/履歴に乗せる。
  area47ControlHtml(path, val) {
    const st = this.areaParse(val);
    const v = val === null || val === undefined ? '' : String(val);
    const groups = this.AREA_GROUPS.map(([g, prefs]) => {
      const on = prefs.filter(x => st.set[x]).length;
      const all = on === prefs.length;
      return `<div class="a47g"><button type="button" class="a47h${all ? ' on' : (on ? ' part' : '')}" data-a47g="${this.esc(g)}"` +
        ` title="${this.esc(g)}をまとめて選ぶ／外す">${this.esc(g)}<span class="a47n">${on}/${prefs.length}</span></button>` +
        '<div class="a47p">' + prefs.map(x =>
          `<button type="button" class="a47b${st.set[x] ? ' on' : ''}" data-a47="${this.esc(x)}">${this.esc(x)}</button>`).join('') +
        '</div></div>';
    }).join('');
    const note = st.extra.length
      ? `<span class="a47x">選択肢外の値（そのまま保持）: ${this.esc(st.extra.join(';'))}</span>` : '';
    return `<div class="a47" data-a47-extra="${this.esc(JSON.stringify(st.extra))}">` +
      `<input type="hidden" data-path="${this.esc(path)}" value="${this.esc(v)}">` +
      '<div class="a47t"><button type="button" class="btn btn-sm" data-a47all="1">全国（47件）</button>' +
      '<button type="button" class="btn btn-sm" data-a47all="0">すべて外す</button>' +
      `<span class="a47c"></span>${note}</div>` +
      `<div class="a47gs">${groups}</div></div>`;
  },

  // 項目の値エリア（編集計画に応じて出し分け）
  fieldControl(f, api) {
    const plan = this.editPlan(f);
    if (!plan) return this.roInput(api.val(f));
    // #50 与信の取り方（単体で与信／グループの与信／与信不要）＝詳細の画面だけ。新規登録では会社を作ってから（2026-11-04）
    if (f.no === 50) {
      if (this.view !== 'detail' || this.isNew || !this.detail) return this.roInput('') + '<div class="mf subnote">会社を作ってから、詳細の画面の「与信の取り方」で入れます</div>';
      return `<div class="fctl">${this.creditModeHtml(f, api)}</div>`;   // .row は横並びの flex＝子を 1 つにまとめないと欄が潰れる
    }
    if (plan.kind === 'card') return this.roInput(api.val(f)) + `<div class="mf subnote">${this.esc(plan.note)}</div>`;
    if (plan.kind === 'single') {
      if (f.no === 60 && this.isNew) return this.teraNewHtml(plan, api);   // 新規登録の tera の取引先コード＝「空いている番号を自動で振る」（既定はオン・2026-12-09）
      const off = this.linkedOff(f, api);
      const inp = this.inputByDtype(plan.path, plan.dtype, api.get(plan.path),
        plan.options ? { options: plan.options, optionLabels: plan.optionLabels } : null, off);
      if (f.no === 34) return inp + `<span class="tmk-invexp" style="flex:none">${this.invoiceExpiryBadge(api.get('company.invoice_expired_on'))}</span>`;   // 失効の札（2026-11-25）
      // 自動判定の説明は出所バッジ「自動判定」だけでよい（坂本さん指示 2026-08-28）
      return off ? inp + `<div class="mf subnote">${this.esc(off.why)}</div>` : inp;
    }
    if (plan.kind === 'kyoka29') return this.k29ControlHtml(plan.path, api.get(plan.path));
    if (plan.kind === 'area47') return this.area47ControlHtml(plan.path, api.get(plan.path));
    if (plan.kind === 'multi') {
      let html = '<div class="subs">' + plan.subs.map(s => {
        const opts = s.optionsFrom ? { options: this[s.optionsFrom] } : {};
        const gen = s.gen ? `<button type="button" class="btn btn-sm sgen" data-gen="${this.esc(s.gen)}" data-gtarget="${this.esc(s.path)}" title="自動生成した値を入れます（手直しできます）">⚙ ${this.esc(s.genLabel)}</button>` : '';
        // 会社を選ぶ欄（親会社）は社名で探して選ぶ（2026-11-04）
        const inp = s.picker ? this.cidPickerHtml(s.path, api.get(s.path), s.picker) : this.inputByDtype(s.path, s.dtype, api.get(s.path), opts);
        return `<div class="subrow"><span class="sublbl">${this.esc(s.label)}</span>${inp}${gen}</div>`;
      }).join('') + '</div>';
      // #16 親会社の下にグループの木（頂点からこの会社まで・保存済みの親子から計算）
      if (f.no === 16 && this.view === 'detail' && !this.isNew && this.detail) {
        const tree = this.groupTreeHtml(this.detail.company.company_id);
        if (tree) html = `<div class="fctl">${html}<div class="mf subnote" style="margin-top:6px">グループ</div>${tree}</div>`;   // .row は横並びの flex＝子を 1 つにまとめる
      }
      return html;
    }
    if (plan.kind === 'type') {
      if (!api.setTypes) return this.roInput((api.types() || []).join('・')) + '<div class="mf subnote">上の「取引先種別」チップで選びます</div>';
      const cur = api.types() || [];
      return '<div class="fctl"><div class="typeck">' + TM_META.TYPES.map(t => {   // .row は横並びの flex＝子を 1 つにまとめる
        const code = Object.keys(TM_META.TYPE_CODES).find(c => TM_META.TYPE_CODES[c] === t);
        return `<label class="ck"><input type="checkbox" data-tmk-type="${this.esc(code)}" ${cur.includes(t) ? 'checked' : ''}>${this.esc(t)}</label>`;
      }).join('') + '</div><div id="tmk-mainbox"></div></div>';
    }
    return this.roInput(api.val(f));
  },

  /** 適格請求書の失効の札: 失効日が今日まで＝「失効 日付」・先の日付＝「失効予定 日付」・無ければ出さない（2026-11-25）。失効しても登録番号は消さない */
  invoiceExpiryBadge(v) {
    const d = String(v === null || v === undefined ? '' : v).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
    const past = d <= this.jstToday();
    return `<span class="badge ${past ? 'b-red' : 'b-amber'}" style="white-space:nowrap">${past ? '失効' : '失効予定'} ${d}</span>`;
  },

  renderFieldsGeneric(host, fields, api) {
    fields = this.detailFields(host, fields, api);   // 詳細の「与信」の段の組み替え（与信の取り方・2026-11-04）
    const blocks = [];
    fields.forEach(f => { if (!blocks.includes(f.block)) blocks.push(f.block); });
    const inputFor = f => {
      const [sc, sl] = api.srcOf(f);
      return `<div class="row">${this.fieldControl(f, api)}<span class="src ${sc}" data-src="${this.esc(f.col)}" data-fno="${f.no}">${sl}</span></div>`;
    };
    // 項目名の横は 必須マークのみ。設計上の「入力元→配布先」タグ(ioPill)は撤去
    //（実際の出所は値の右のバッジが示す。二重表示は混乱の元＝坂本さん指示で整理）
    const ff = f => `<div class="ff"><label>${this.esc(f.name)}${f.must === '必須' ? '<span class="req">*</span>' : ''}</label>${inputFor(f)}</div>`;
    let html = this.fmt === 'フォーカス' ? '' : this.ioLegend();
    if (this.fmt === '単票フォーム' || this.fmt === '2カラム') {
      const grid = this.fmt === '2カラム' ? 'fgrid2' : 'fgrid1';
      blocks.forEach(b => {
        html += `<div class="blkh">${this.esc(b)}</div><div class="${grid}">` + fields.filter(f => f.block === b).map(ff).join('') + '</div>' + (b === '与信' ? this.creditExtraHtml(host) : '');
      });
    } else if (this.fmt === 'カード') {
      html += '<div class="cards">' + blocks.map(b => `<div class="fcard"><h4>${this.esc(b)}</h4>` + fields.filter(f => f.block === b).map(ff).join('') + (b === '与信' ? this.creditExtraHtml(host) : '') + '</div>').join('') + '</div>';
    } else if (this.fmt === 'Excel風グリッド') {
      html += '<div class="tblwrap"><table class="xl"><thead><tr><th>項目</th><th>値</th><th style="width:74px;text-align:center">出所</th></tr></thead><tbody>' +
        fields.map(f => {
          const [sc, sl] = api.srcOf(f);
          return `<tr><td class="lbl"><span class="no">${f.no}</span>${this.esc(f.name)}${f.must === '必須' ? ' <span style="color:var(--accent)">*</span>' : ''}</td>` +
            `<td>${this.fieldControl(f, api)}</td>` +
            `<td class="sc"><span class="src ${sc}" data-src="${this.esc(f.col)}" data-fno="${f.no}">${sl}</span></td></tr>`;
        }).join('') + '</tbody></table></div>';
    } else if (this.fmt === 'フォーカス') {
      if (this.fmtFocus >= fields.length) this.fmtFocus = fields.length - 1;
      if (this.fmtFocus < 0) this.fmtFocus = 0;
      const f = fields[this.fmtFocus];
      const [sc, sl] = api.srcOf(f);
      html += `<div class="focus"><div class="fno">${this.esc(f.block)}</div><div class="flabel">${this.esc(f.name)}${f.must === '必須' ? ' <span style="color:var(--accent)">*</span>' : ''} <span class="src ${sc}" data-src="${this.esc(f.col)}" data-fno="${f.no}" style="vertical-align:middle">${sl}</span></div>` +
        this.fieldControl(f, api) +
        `<div class="navr"><button class="btn" id="tmk-fprev" ${this.fmtFocus === 0 ? 'disabled' : ''}>← 前</button><span class="prog">${this.fmtFocus + 1} / ${fields.length}</span><button class="btn btn-primary" id="tmk-fnext">${this.fmtFocus === fields.length - 1 ? '完了' : '次 →'}</button></div>` +
        '<div class="mf" style="font-size:11px;margin-top:8px">Enterで次へ。1項目ずつ集中して入力できます。</div></div>';
    }
    host.innerHTML = html;
    this.wireFieldInputs(host, fields, api);
    this.wireCreditExtra(host);
    this.wireGroupControls(host, fields, api);   // 親会社の picker・与信の取り方の radio・グループの木のリンク（2026-11-04）
    if (this.fmt === 'フォーカス') {
      const fi = host.querySelector('[data-path]');
      if (fi) fi.focus();
      const go = d => { this.fmtFocus += d; if (this.fmtFocus < 0) this.fmtFocus = 0; if (this.fmtFocus >= fields.length) { this.fmtFocus = fields.length - 1; this.toast('最後の項目です'); } this.renderFieldsGeneric(host, fields, api); };
      const fp = host.querySelector('#tmk-fprev'), fn = host.querySelector('#tmk-fnext');
      if (fp) fp.onclick = () => go(-1);
      if (fn) fn.onclick = () => go(1);
      if (fi) fi.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(1); } });
    }
  },

  // API由来の値を入力欄に入れ、出所の印を付ける（詳細=apiPaths／新規=apiPrefill）。人が触れば api.set 側で印が外れる
  setApiValue(host, api, f, path, val, label) {
    api.set(f, path, val);
    if (this.isNew) { this.apiPrefill = this.apiPrefill || {}; this.apiPrefill[path] = { val: String(val), label }; }
    else if (this.pending[path] !== undefined) this.apiPaths[path] = label;   // 現在値と同じ（保存する変更が無い）なら印も残さない＝印は必ず未保存の変更と対で持つ
    const el = host.querySelector(`[data-path="${CSS.escape(path)}"]`);
    if (el) { const show = el.dataset.amt ? this.amtFmt(val) : String(val); if (el.value !== show) el.value = show; }
  },

  // 〒⇄住所の入力補助（郵便番号API・2026-09-11）。#24 本社郵便番号の欄の下に案内を出す。
  //   〒を7桁打ち終えた → 〒→住所を引いて整合を見せ、「住所に反映」で都道府県・市区郡・町名を入れる
  //   〒が空で住所がある → 「住所から〒を探す」で町域の候補（ビル階層別・事業所個別は除く）を出し、押した候補を入れる
  //   🔴API未接続なら何も出さない（画面は手入力で動き続ける）。開いただけでは照会しない（既存データの点検はバッチ postal_check.py の役目）。
  //   値は人が押したときだけ未保存の変更に入る（保存で確定・履歴の changed_by に「(郵便番号API)」の印）
  wirePostalAssist(host, ownerOf, api, refreshBadge) {
    const ZIP = 'company.postal_code', PREF = 'company.prefecture', LINE = 'company.address_line';
    const zipEl = host.querySelector(`[data-path="${ZIP}"]`);
    const fZip = ownerOf[ZIP], fAddr = ownerOf[PREF];
    if (!zipEl || zipEl.disabled || !fZip || !fAddr) return;
    let box = zipEl.parentElement.querySelector('.zipassist');
    if (!box) { box = document.createElement('div'); box.className = 'mf subnote zipassist'; zipEl.parentElement.appendChild(box); }
    const label = TM_ENRICH.badgeLabel('jpost');
    const norm7 = v => String(v || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\D/g, '');
    const put = (f, path, val) => { this.setApiValue(host, api, f, path, val, label); refreshBadge(f); };
    const esc = s => this.esc(s);
    let timer = null;

    const showZip = async (zip) => {
      box.textContent = '〒を照会中…';
      try {
        const r = await TM_ENRICH.zipToAddress(zip);
        const a = (r.addresses || [])[0];
        if (!a) { box.innerHTML = `<span class="badge b-amber">該当なし</span> 〒${esc(zip)} は郵便番号データにありません（廃止・桁ずれの可能性）`; return; }
        const pref = String(api.get(PREF) || '').trim(), line = String(api.get(LINE) || '').trim();
        const apiTown = `${a.city_name || ''}${a.is_business || a.is_building ? '' : (a.town_name || '')}`;
        const tag = a.is_business ? `<span class="badge b-slate">事業所個別〒: ${esc(a.biz_name)}</span>`
          : a.is_building ? `<span class="badge b-slate">ビル階層別〒: ${esc(a.town_name)}</span>` : '';
        const prefNg = pref && pref !== a.pref_name;
        const cityNg = line && a.city_name && TM_ENRICH.normAddr(line).indexOf(TM_ENRICH.normAddr(a.city_name)) < 0;
        const state = !pref && !line ? '<span class="badge b-amber">住所が空</span>'
          : prefNg ? `<span class="badge b-amber">都道府県が違う（入力=${esc(pref)}）</span>`
          : cityNg ? '<span class="badge b-amber">市区郡が住所に見当たらない</span>'
          : '<span class="badge b-green">住所と整合</span>';
        const btnLabel = !pref && !line ? '住所に反映（都道府県＋市区郡・町名）' : (prefNg || cityNg) ? '都道府県だけ反映（住所は目視で直す）' : '';
        box.innerHTML = `〒${esc(zip)} → <b>${esc(a.pref_name || '')}${esc(apiTown)}</b> ${tag} ${state}` +
          (r.count > 1 ? `<span class="mf">（他 ${r.count - 1} 町域）</span>` : '') +
          (btnLabel ? ` <button type="button" class="btn btn-sm" data-zipapply>${esc(btnLabel)}</button>` : '');
        const b = box.querySelector('[data-zipapply]');
        if (b) b.onclick = () => {
          if (a.pref_name) put(fAddr, PREF, a.pref_name);
          if (!line && apiTown) put(fAddr, LINE, apiTown);
          box.innerHTML = `<span class="badge b-green">反映しました</span> 番地・建物を続けて入力し、「保存」で確定します（出所は「${esc(label)}」と記録されます）`;
        };
      } catch (e) { box.innerHTML = `<span class="badge b-amber">照会失敗</span> ${esc(String(e.message || e))}`; }
    };

    const showReverse = () => {
      const pref = String(api.get(PREF) || '').trim(), line = String(api.get(LINE) || '').trim();
      const town = TM_ENRICH.townPart(line);
      if (!pref && !town) { box.innerHTML = ''; return; }
      box.innerHTML = `<button type="button" class="btn btn-sm" data-zipsearch>住所から〒を探す（${esc(pref + town)}）</button>`;
      box.querySelector('[data-zipsearch]').onclick = async () => {
        box.textContent = '〒を照会中…';
        try {
          const r = await TM_ENRICH.addressToZip(pref, town);
          const cands = r.town_codes || [];
          if (!cands.length) {
            box.innerHTML = `<span class="badge b-amber">候補なし</span> 「${esc(pref + town)}」は郵便番号データと合いません（表記・旧町名の可能性）` +
              ((r.building_codes || []).length ? `<span class="mf">　ビル階層別〒 ${r.building_codes.length}件は除外</span>` : '');
            return;
          }
          const shown = cands.slice(0, 8);
          box.innerHTML = `候補 ${cands.length}件${cands.length > 8 ? '（先頭8件）' : ''}: ` +
            shown.map((c, i) => `<button type="button" class="btn btn-sm" data-zippick="${i}">〒${esc(c.zip_code)} ${esc(c.city_name || '')}${esc(c.town_name || '')}</button>`).join(' ') +
            (cands.length > 1 ? '<span class="mf">　町名まで確定してから選んでください</span>' : '');
          box.querySelectorAll('[data-zippick]').forEach(bt => bt.onclick = () => {
            const c = shown[+bt.dataset.zippick];
            put(fZip, ZIP, c.zip_code);
            box.innerHTML = `<span class="badge b-green">〒${esc(c.zip_code)} を入れました</span> 「保存」で確定します（出所は「${esc(label)}」と記録されます）`;
          });
        } catch (e) { box.innerHTML = `<span class="badge b-amber">照会失敗</span> ${esc(String(e.message || e))}`; }
      };
    };

    const render = async (auto) => {
      await TM_ENRICH.probe();
      if (!TM_ENRICH.available('jpost')) { box.innerHTML = ''; return; }
      const zip = norm7(zipEl.value);
      if (/^\d{7}$/.test(zip)) {
        if (auto) { showZip(zip); return; }
        box.innerHTML = '<button type="button" class="btn btn-sm" data-ziplookup>〒から住所を確認</button>';
        box.querySelector('[data-ziplookup]').onclick = () => showZip(zip);
        return;
      }
      if (!zip) { showReverse(); return; }
      box.innerHTML = '';
    };
    zipEl.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => render(true), 400); });
    [PREF, LINE].forEach(p => { const el = host.querySelector(`[data-path="${p}"]`); if (el) el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => render(false), 400); }); });
    render(false);
  },

  // 法人番号の欄の横の「社名で探す」（入口 C・2026-12-07 第 2 段）。会社の詳細（既存社）だけ。新規登録は②の「社名で探す」（入口 A）。
  //   窓は台帳の社名と本社住所（都道府県・市区町村）で絞って開き、すぐ探す。「入れる」で欄に入れる＝未保存の変更（保存で確定・履歴に「(国税庁API)」の印）
  wireHojinAssist(host, ownerOf, api, refreshBadge) {
    if (this.isNew || !this.detail) return;
    const CN = 'company.corporate_number';
    const el = host.querySelector(`[data-path="${CN}"]`);
    const f = ownerOf[CN];
    if (!el || el.disabled || !f) return;
    let box = el.parentElement.querySelector('.hojinassist');
    if (!box) { box = document.createElement('div'); box.className = 'mf subnote hojinassist'; el.parentElement.appendChild(box); }
    box.innerHTML = '<a href="#" data-hs-edit>🔎 社名で探す</a>（国税庁に問い合わせます）';
    box.querySelector('[data-hs-edit]').onclick = e => {
      e.preventDefault();
      this.openHojinSearch({ from: 'edit', ctx: {
        host, api, f, refreshBadge, box, cid: this.detail.company.company_id,
        name: this.hbQueryName(api.get('company.official_name')), pref: api.get('company.prefecture'),
        line: api.get('company.address_line'), reg: api.get('company.registered_address'), current: String(api.get(CN) || '').trim(),
      } });
    };
  },

  // ===== tera の取引先コード（4 桁）を自動で振る（2026-12-09 経理の依頼）=====
  //   きっかけ: 経理は Excel の一覧を見て 4 桁を決めていた。Excel をやめると、新しい会社のコードが決められない。
  //   番号を選ぶのは DB（assign_tera_code）＝空いている一番小さい番号。一度使った番号・統合で止めた会社の番号は二度と振らない。
  //   新規登録: #60 の欄の横の「空いている番号を自動で振る」（既定はオン）。登録のときに振る＝やめた登録で番号を使わない。
  //            外すと欄に番号を入れられる（tera にもうある番号を使うとき）。空のままなら、今までどおりコードなしで登録する。
  //   会社の詳細: コードが空の会社（試験・停止中を除く）の欄の横に「空いている番号を振る」。押して確かめてから振る。
  teraAutoOn() { return this.newTeraAuto !== false; },
  teraNewHtml(plan, api) {
    const on = this.teraAutoOn();
    return '<div class="fctl"><div class="terarow">' + this.inputByDtype(plan.path, plan.dtype, on ? '' : api.get(plan.path), null, on) +
      `<label class="ck"><input type="checkbox" id="tmk-tera-auto"${on ? ' checked' : ''}>空いている番号を自動で振る</label></div></div>`;
  },
  wireTeraAssist(host, ownerOf, api, refreshBadge) {
    const el = host.querySelector(`[data-path="${CSS.escape(this.TERA_PATH)}"]`);
    const f = ownerOf[this.TERA_PATH];
    if (!el || !f) return;
    if (this.isNew) {
      const cb = host.querySelector('#tmk-tera-auto');
      if (!cb) return;
      const sync = () => {
        const on = cb.checked;
        this.newTeraAuto = on;
        el.disabled = on;
        el.placeholder = on ? '登録のときに自動で入ります' : 'tera にある番号を入れます';
        if (on && String(api.get(this.TERA_PATH) || '') !== '') api.set(f, this.TERA_PATH, '');   // 自動で振る間は、打ってあった番号を使わない
        if (on) el.value = '';
        refreshBadge(f);
      };
      cb.addEventListener('change', () => { sync(); if (!cb.checked) el.focus(); });
      sync();
      return;
    }
    if (!this.detail || el.disabled) return;
    const c = this.detail.company;
    if (c.is_test || c.is_suspended || (this.detail.system_code || []).some(r => r.system === 'tera' && r.code)) return;
    let box = el.parentElement.querySelector('.teraassist');
    if (!box) { box = document.createElement('div'); box.className = 'mf subnote teraassist'; el.parentElement.appendChild(box); }
    box.innerHTML = '<a href="#" data-tera-assign>空いている番号を振る</a>';
    box.querySelector('[data-tera-assign]').onclick = e => { e.preventDefault(); this.assignTeraCode(); };
  },
  /** assign_tera_code を呼ぶ。{ code, assigned } か { error } を返す（関数がまだ入っていない DB では、分かる言葉にする） */
  async callAssignTera(cid) {
    try {
      const res = await this.getClient().rpc('assign_tera_code', { p_company_id: cid, p_actor: this.whoAmI() });
      if (res.error) {
        const m = String(res.error.message || res.error);
        return { error: /PGRST202|Could not find the function|schema cache/i.test(`${res.error.code || ''} ${m}`) ? '自動で振る仕組み（tera_code_auto.sql）が、この DB にまだ入っていません' : m };
      }
      const d = res.data || {};
      if (!d.code) return { error: '番号が返ってきませんでした' };
      return { code: String(d.code), assigned: !!d.assigned };
    } catch (e) { return { error: String(e.message || e) }; }
  },
  /** 会社の詳細の「空いている番号を振る」。DB が今のコード（tera）と変更履歴に書く。振った番号は、あとで消しても空き番には戻らない */
  async assignTeraCode() {
    if (this.busy || !this.detail) return;
    const c = this.detail.company;
    const cid = c.company_id;
    if (Object.keys(this.pending).some(k => !this.autoPaths[k])) { alert('未保存の変更があります。先に「保存」か「破棄」をしてから押してください。'); return; }
    if (!confirm(`「${c.official_name}」に、tera の取引先コードを振ります。\n\n空いている一番小さい番号が入ります。振った番号は、あとで消しても空き番には戻りません。よろしいですか？`)) return;
    this.busy = true;
    const r = await this.callAssignTera(cid);
    this.busy = false;
    if (r.error) { alert('取引先コードを振れませんでした: ' + r.error); return; }
    (this.codesByCid[cid] = this.codesByCid[cid] || {}).tera = r.code;
    this.toast(r.assigned ? `取引先コード ${r.code} を振りました` : `取引先コードは ${r.code} です（もう入っていました）`);
    await this.openDetail(cid, { keepPending: true });
  },

  // 入力欄の配線（パス方式）。data-path=編集値・data-gen=自動生成・data-tmk-type=種別チェック
  wireFieldInputs(host, fields, api) {
    const ownerOf = {};
    fields.forEach(f => this.fieldPaths(f).forEach(p => { ownerOf[p] = f; }));
    const refreshBadge = f => {
      const badge = host.querySelector(`.src[data-fno="${f.no}"]`);   // 項目の番号で探す（各システムのコードの 7 項目は列の名前が同じ＝列の名前で探すと先頭の札に当たる・2026-12-09）
      if (badge) { const [sc, sl] = api.srcOf(f); badge.className = 'src ' + sc; badge.textContent = sl; }
    };
    // 連動グレーアウトの反映。再描画せずDOMだけ触る（入力中のフォーカスを奪わないため）
    const syncLinked = () => {
      fields.forEach(f => {
        if (!this.LINKED_DISABLE[f.no]) return;
        const plan = this.editPlan(f);
        if (!plan || plan.kind !== 'single') return;
        const el = host.querySelector(`[data-path="${CSS.escape(plan.path)}"]`);
        if (!el) return;
        const off = this.linkedOff(f, api);
        if (!!el.disabled === !!off) return;                 // 変化なし
        el.disabled = !!off;
        if (off) {
          // 入力できない欄の未保存の編集は取り消す（保存に乗せない）。保存済みの値は消さない。
          // 新規登録フォームには「保存済みの値」が無いので空に戻す
          const back = this.isNew ? '' : (this.editValOf(plan.path) || '');
          api.set(f, plan.path, back);
          el.value = el.dataset.amt ? this.amtFmt(back) : back;
        }
        refreshBadge(f);
        const row = el.closest('.ff') || el.parentElement;
        const note = row && row.querySelector('.subnote');
        if (off && !note && row) {
          const dv = document.createElement('div');
          dv.className = 'mf subnote';
          dv.textContent = off.why;
          (el.parentElement || row).appendChild(dv);
        } else if (!off && note) { note.remove(); }
      });
    };

    host.querySelectorAll('[data-path]').forEach(inp => {
      const f = ownerOf[inp.dataset.path];
      if (!f) return;
      const handler = () => {
        api.set(f, inp.dataset.path, inp.dataset.amt ? this.amtRaw(inp.value) : inp.value); refreshBadge(f);
        syncLinked();                       // 連動でグレーになる欄をその場で切り替える
        if (inp.dataset.path === 'company.invoice_expired_on') host.querySelectorAll('.tmk-invexp').forEach(el => { el.innerHTML = this.invoiceExpiryBadge(inp.value); });
      };
      inp.addEventListener('input', handler);
      if (inp.dataset.amt) inp.addEventListener('blur', () => { inp.value = this.amtFmt(inp.value); });
      // tera・勘定奉行オンプレのコード＝欄を離れたときに、先頭の 0 を外した形を見せる（0859 → 859・2026-12-09）
      if (this.isCode4Path(inp.dataset.path)) inp.addEventListener('blur', () => { const t = this.code4(inp.value); if (t !== inp.value) { inp.value = t; handler(); } });
      if (inp.tagName === 'SELECT') inp.addEventListener('change', handler);
      if (this.fmt === 'Excel風グリッド') inp.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const rows = [...host.querySelectorAll('[data-path]')];
          const i = rows.indexOf(inp);
          const nx = rows[e.key === 'ArrowUp' ? i - 1 : i + 1];
          if (nx) { e.preventDefault(); nx.focus(); if (nx.setSelectionRange) nx.setSelectionRange(nx.value.length, nx.value.length); }
        }
      });
    });
    this.wirePostalAssist(host, ownerOf, api, refreshBadge);   // 〒⇄住所の入力補助（郵便番号API）
    this.wireHojinAssist(host, ownerOf, api, refreshBadge);    // 法人番号の欄の横の「社名で探す」（入口 C・国税庁）
    this.wireTeraAssist(host, ownerOf, api, refreshBadge);     // tera の取引先コードを自動で振る（新規登録のチェック・会社の詳細の「空いている番号を振る」）
    // 自動生成: 半角カナ=全角カナから機械変換（99.2%一致を実測済み）・半角社名=正式社名から候補
    host.querySelectorAll('[data-gen]').forEach(btn => {
      btn.onclick = () => {
        const targetPath = btn.dataset.gtarget;
        const f = ownerOf[targetPath];
        let out;
        if (btn.dataset.gen === 'searchName' || btn.dataset.gen === 'searchRep') {
          const srcPath = btn.dataset.gen === 'searchName' ? 'company.official_name' : 'company.representative_name';
          let src = api.get(srcPath);
          if (!String(src || '').trim() && this.detail && this.detail.company) {
            src = this.detail.company[srcPath.replace('company.', '')];
          }
          if (!String(src || '').trim()) { this.toast(btn.dataset.gen === 'searchName' ? '正式社名が空です' : '代表者名が空です'); return; }
          out = String(src).trim();
        } else if (btn.dataset.gen === 'halfKana') {
          const src = api.get('company.name_kana');
          if (!String(src || '').trim()) { this.toast('先に全角カナを入れてください'); return; }
          out = this.toHalfKana(src);
        } else {
          let src = api.get('company.official_name');
          if (!String(src || '').trim() && this.detail && this.detail.company) src = this.detail.company.official_name;
          if (!String(src || '').trim()) { this.toast('正式社名が空です'); return; }
          out = this.genNameHalf(src);
        }
        const inp = host.querySelector(`[data-path="${CSS.escape(targetPath)}"]`);
        if (inp) inp.value = out;
        if (f) { api.set(f, targetPath, out); refreshBadge(f); }
      };
    });
    host.querySelectorAll('[data-tmk-type]').forEach(cb => {
      cb.addEventListener('change', () => {
        const codes = [...host.querySelectorAll('[data-tmk-type]')].filter(x => x.checked).map(x => x.dataset.tmkType);
        if (api.setTypes) api.setTypes(codes);
        const f = fields.find(x => x.no === 53);
        if (f) { if (api.setTypes) this.syncMainType(host, api, f, true); refreshBadge(f); }
      });
    });
    const f53 = fields.find(x => x.no === 53);
    if (f53 && api.setTypes) this.syncMainType(host, api, f53, false);
    // #93 47都道府県のチェックグリッド（県ボタン／地方まとめ／全国／全解除）
    host.querySelectorAll('.a47').forEach(box => {
      const inp = box.querySelector('input[data-path]');
      const apply = () => {
        const set = {};
        box.querySelectorAll('.a47b.on').forEach(b => { set[b.dataset.a47] = true; });
        let extra = [];
        try { extra = JSON.parse(box.dataset.a47Extra || '[]'); } catch (e) { /* 属性破損時は空扱い */ }
        this.AREA_GROUPS.forEach(([g, prefs]) => {
          const on = prefs.filter(x => set[x]).length;
          const h = box.querySelector(`[data-a47g="${CSS.escape(g)}"]`);
          if (!h) return;
          h.classList.toggle('on', on === prefs.length);
          h.classList.toggle('part', on > 0 && on < prefs.length);
          const nn = h.querySelector('.a47n');
          if (nn) nn.textContent = `${on}/${prefs.length}`;
        });
        const c = box.querySelector('.a47c');
        const n = Object.keys(set).length;
        if (c) c.textContent = n ? `選択中: ${n}都道府県` : '未選択';
        inp.value = this.areaSerialize(set, extra);
        inp.dispatchEvent(new Event('input'));   // 既存の[data-path]ハンドラ（pending）に乗せる
      };
      box.querySelectorAll('.a47b').forEach(b => b.addEventListener('click', () => {
        b.classList.toggle('on'); apply();
      }));
      box.querySelectorAll('[data-a47g]').forEach(h => h.addEventListener('click', () => {
        const prefs = (this.AREA_GROUPS.find(x => x[0] === h.dataset.a47g) || [null, []])[1];
        const all = prefs.every(x => box.querySelector(`[data-a47="${CSS.escape(x)}"]`).classList.contains('on'));
        prefs.forEach(x => box.querySelector(`[data-a47="${CSS.escape(x)}"]`).classList.toggle('on', !all));
        apply();
      }));
      box.querySelectorAll('[data-a47all]').forEach(b => b.addEventListener('click', () => {
        const on = b.dataset.a47all === '1';
        box.querySelectorAll('.a47b').forEach(x => x.classList.toggle('on', on));
        apply();
      }));
      apply();
    });
    // #86 29業種チェックグリッド（般/特チップ。同じチップ再クリックで解除）
    host.querySelectorAll('.k29').forEach(box => {
      const inp = box.querySelector('input[data-path]');
      const count = () => {
        const n = box.querySelectorAll('.k29b.on').length;
        const c = box.querySelector('.k29cnt');
        if (c) c.textContent = n ? `選択中: ${n}業種` : '未選択';
      };
      box.querySelectorAll('.k29b').forEach(b => b.addEventListener('click', () => {
        const was = b.classList.contains('on');
        const cell = b.closest('.k29c');
        cell.querySelectorAll('.k29b').forEach(x => x.classList.remove('on'));
        if (!was) b.classList.add('on');
        const map = {};
        box.querySelectorAll('.k29c').forEach(c => {
          const on = c.querySelector('.k29b.on');
          c.classList.toggle('sel', !!on);
          if (on) map[c.dataset.k29t] = on.dataset.k29v;
        });
        let legacy = {}, extra = [];
        try { legacy = JSON.parse(box.dataset.k29Legacy || '{}'); extra = JSON.parse(box.dataset.k29Extra || '[]'); } catch (e) { /* 属性破損時は空扱い */ }
        inp.value = this.k29Serialize(map, legacy, extra);
        count();
        inp.dispatchEvent(new Event('input'));   // 既存の[data-path]ハンドラ（api.set→pending）に乗せる
      }));
      count();
    });
  },

  fmtBarHtml() {
    return `<div class="fmtbar"><span class="lb">入力形式</span>${this.FORMATS.map(f => `<button class="seg ${f === this.fmt ? 'on' : ''}" data-fmt="${this.esc(f)}">${this.esc(f)}</button>`).join('')}<span class="fmthint">好みの形式で入力できます（選択は保存されます）</span></div>`;
  },
  wireFmtBar(host, rerender) {
    host.querySelectorAll('.seg[data-fmt]').forEach(s => s.onclick = () => {
      this.fmt = s.dataset.fmt;
      localStorage.setItem(this.LS.fmt, this.fmt);
      this.fmtFocus = 0;
      host.querySelectorAll('.seg').forEach(x => x.classList.toggle('on', x.dataset.fmt === this.fmt));
      rerender();
    });
  },

  // ===== 詳細ページ本体 =====
  renderDetail() {
    const wrap = this.el('tmk-wrap');
    const d = this.detail;
    if (!wrap || !d) { this.go('list'); return; }
    const c = d.company;
    this.el('tmk-title').textContent = c.official_name || '';
    const code = ((d.system_code || []).find(r => r.system === 'tera') || {}).code || '';
    const me = this.whoAmI();

    const stateB = (c.is_test ? '<span class="badge b-slate" style="margin-left:8px;vertical-align:middle" title="試験の org（dev6・dev7）から来た箱。作った org にだけ配り、本番 SF・PROCES.S には出ない">テスト' + (c.source_org_label ? '（' + this.esc(c.source_org_label) + '）' : '') + '</span>' : '') + (c.is_suspended
      ? `<span class="badge b-red" style="margin-left:8px;vertical-align:middle">欠番${c.suspend_reason ? '：' + this.esc(c.suspend_reason) : ''}</span>`
      : c.registration_stage === 'temp'
      ? '<span class="badge b-amber" style="margin-left:8px;vertical-align:middle">申請中（承認待ち）</span>'
      : '<span class="badge b-green" style="margin-left:8px;vertical-align:middle">有効</span>')
      + this.creditBadge(c.company_id, 'margin-left:8px;vertical-align:middle')
      + this.groupBadge(c.company_id, 'margin-left:8px;vertical-align:middle');
    const approveBtn = c.registration_stage === 'temp'
      ? ((c.created_by || null) !== me
        ? '<button class="btn btn-success btn-sm" id="tmk-approve-reg" style="margin-left:10px">✓ 登録を承認</button>'
        : '<span class="mf" style="margin-left:10px;font-size:11px" title="登録した本人は承認できません">本人以外の承認待ち</span>')
      : '';

    wrap.innerHTML = `
    <button class="btn btn-ghost btn-sm" id="tmk-back" style="margin-bottom:10px">← 一覧へ戻る</button>
    <div class="grid2">
     <div>
      <div class="dhead">
        <h2>${this.esc(c.official_name || '')}</h2>${stateB}${approveBtn}
        <button class="btn btn-sm" id="tmk-dup" style="float:right" title="この会社の枠組みを複製して新規登録">⧉ 複製</button>
        <div class="codes"><span>取引先マスタ番号 <b>${this.esc(c.company_id || '—')}</b></span>
          <span>取引先コード <b>${this.esc(code || '未採番')}</b></span></div>
      </div>
      <div class="tabbar">
        <button class="tb ${this.dtab === 'basic' ? 'on' : ''}" data-t="basic">基本情報（項目）</button>
        <button class="tb ${this.dtab === 'tx' ? 'on' : ''}" data-t="tx">取引履歴</button>
        <button class="tb ${this.dtab === 'box' ? 'on' : ''}" data-t="box">Box資料</button>
        <button class="tb ${this.dtab === 'hist' ? 'on' : ''}" data-t="hist">変更履歴</button>
      </div>
      <div id="tmk-dbody"></div>
     </div>
     <div>
      <div class="sec"><h3>AIの点検（Claude）</h3><div id="tmk-aiside"></div></div>
      <div class="sec"><h3>反社チェック（RoboRobo）</h3><div id="tmk-asc"></div></div>
      <div class="sec"><h3>支店・枝番管理</h3><div class="mf" style="font-size:11px;margin-bottom:8px">本社=枝番000。支店は枝番を自動連番（マスタ番号‑枝番）。⚙で住所・電話も入れられます</div>
        <div id="tmk-branches"></div>
        <button class="btn btn-sm" id="tmk-addbranch" style="margin-top:6px">＋ 支店を追加</button></div>
      <div class="sec"><h3>振込先口座 <span class="badge b-amber">承認フロー</span></h3>
        <div class="mf" style="font-size:11px;margin-bottom:8px">変更・登録すると未承認になり、<b>本人以外</b>の admin/accounting の承認で有効になります（詐欺対策）</div>
        <div id="tmk-banks"></div></div>
      <div class="sec"><h3>支払条件</h3>
        <div class="mf" style="font-size:11px;margin-bottom:8px">発注分類区分ごとに複数持てます。締日・支払日は「月末=31」で入力</div>
        <div id="tmk-rc-payment_term"></div></div>
      ${this.detail.company_old_code ? '<div class="sec"><h3>旧コード</h3><div id="tmk-rc-company_old_code"></div></div>' : ''}
      <div class="sec"><h3>旧社名・社名変更履歴</h3><div id="tmk-rc-company_name_history"></div></div>
      <div class="sec"><h3>Boxの原本</h3>
        <div class="mf" style="font-size:11px;margin-bottom:8px">取引口座申請書・履歴事項全部証明書・建設業許可証などの原本は
          経理の <b>${this.esc(this.BOX_FOLDER_PATH)}</b> にあります</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn btn-sm btn-primary" id="tmk-goto-box">📁 Box資料タブを開く</button>
          <a class="btn btn-sm" href="${this.boxFolderUrl()}" target="_blank" rel="noopener">↗ Boxで開く</a>
        </div></div>
      <div class="sec"><h3>文書（Boxリンク）</h3>
        <div class="mf" style="font-size:11px;margin-bottom:8px">許可証PDF・契約書PDF・名刺画像のBox共有リンクを登録します（ファイル本体はBoxに置く）</div>
        <div id="tmk-rc-document"></div></div>
      <div class="sec"><h3>外部APIで照合・補完</h3>
        <div class="mf" style="font-size:11px;margin-bottom:8px">法人番号（国税庁・gBizINFO）／社名（Sansan名刺）で照会し、取得できた値を現在の値と突き合わせます。<b>空欄の補完・マスタ側の誤りは既定で選択、不一致は既定で外れています</b>。採用は人が選び、保存で確定します（履歴に前の値と出所が残ります）</div>
        <button class="btn btn-sm" id="tmk-enrich-run" ${(c.corporate_number || c.official_name) ? '' : 'disabled title="法人番号も社名も無いため照会できません"'}>🔎 APIで照合・補完</button>
        <div id="tmk-enrich-result" style="margin-top:8px"></div></div>
      <div class="sec"><h3>システム連携状況</h3><div class="mf" style="font-size:11px;margin-bottom:8px">人は編集不可・システム側の状態</div>${this.slinkHtml()}</div>
     </div>
    </div>`;

    this.el('tmk-back').onclick = () => this.go('list');
    this.el('tmk-dup').onclick = () => this.startDup();
    const ap = this.el('tmk-approve-reg');
    if (ap) ap.onclick = () => this.approveRegistration();
    wrap.querySelectorAll('.tb').forEach(b => b.onclick = () => { this.dtab = b.dataset.t; this.renderDbody(); });
    this.el('tmk-addbranch').onclick = () => this.addBranch();
    const er = this.el('tmk-enrich-run');
    if (er) er.onclick = () => this.runEnrich();
    const gb = this.el('tmk-goto-box');
    if (gb) gb.onclick = () => { this.dtab = 'box'; this.renderDbody(); };
    this.renderDbody();
    this.renderBranches();
    this.renderBanks();
    this.renderRowCards();
    this.refreshAiSide();
    this.refreshAsc();
  },

  refreshAiSide() {
    const a = this.el('tmk-aiside');
    if (!a || !this.detail) return;
    // 入力チェック（規則の 3 つ）は枠に出さない＝必須の空欄は欄の赤い線で分かる（2026-11-02 坂本さん「邪魔すぎる」）
    a.innerHTML = this.aiCheckHtml();
    const cid = this.detail.company.company_id;
    a.querySelectorAll('[data-airun]').forEach(b => { b.onclick = () => this.runAiCheck(cid, b.dataset.airun); });
    a.querySelectorAll('[data-aiput]').forEach(b => { b.onclick = () => this.applyAiFix(+b.dataset.aiput); });
  },

  // ===== 反社チェック（RoboRobo・2026-11-15 坂本さん「仕組みを構築しましょう」）=====
  // 調べるのは RoboRobo、決めるのは経理（RoboRobo の画面で取引判断を打つ）、残すのはツール。
  // 頼む・送る・取り込むのは関数 antisocial-check。回の結果と今の状態は DB（supabase/antisocial_check.sql）が決める。
  ASC_FN: 'antisocial-check',
  ascBusy: {},       // 会社ごとの「処理中」（関数の返事待ち）
  ascFilter: 'todo', // 一覧の絞り込み
  ASC_ITEM_COLS: 'item_id,check_id,subject,name_sent,state,hit_total,hit_high,hit_middle,hit_low,newspaper_count,blacklist_hit,compliance_url,articles,decision,decision_comment,decision_at,error_text,sent_at,received_at',
  ASC_BADGE: { '該当なし': 'b-green', '問題なし': 'b-green', '要確認': 'b-amber', '取引不可': 'b-red', '期限切れ': 'b-red', 'エラー': 'b-red' },
  ascBadge(s) { return s ? `<span class="badge ${this.ASC_BADGE[s] || ''}">${this.esc(s)}</span>` : '<span class="mf">—</span>'; },

  async loadAscDetail(cid) {
    if (!this.detail) return;
    const sb = this.getClient();
    const [it, st] = await Promise.all([
      sb.from('compliance_check_item').select(this.ASC_ITEM_COLS).eq('company_id', cid).order('item_id', { ascending: false }).limit(40),
      sb.from('v_compliance_status').select('status,status_checked_on,status_valid_until,latest_result,latest_trigger').eq('company_id', cid).maybeSingle(),
    ]);
    this.detail.cc_items = it.error ? null : (it.data || []);
    this.detail.asc_status = st.error ? null : (st.data || null);
  },

  // 与信の知らせの窓の 1 行
  ascStatusInline() {
    const s = (this.detail && this.detail.asc_status) || {};
    return this.ascBadge(s.status || '未実施') + (s.status_valid_until ? ` <span class="mf tnum">期限 ${this.esc(s.status_valid_until)}</span>` : '');
  },

  refreshAsc() {
    const box = this.el('tmk-asc');
    if (!box || !this.detail) return;
    box.innerHTML = this.ascHtml();
    const cid = this.detail.company.company_id;
    box.querySelectorAll('[data-ascrun]').forEach(b => { b.onclick = () => this.runAsc(cid, b.dataset.ascrun); });
  },

  ascHtml() {
    const d = this.detail;
    if (d.cc_items === null || d.cc_items === undefined) return '<div class="mf" style="font-size:11px">反社チェックの仕組み（supabase/antisocial_check.sql）がまだ入っていません。</div>';
    const cid = d.company.company_id;
    const busy = !!this.ascBusy[cid];
    const can = ['admin', 'accounting'].includes(Sync.role) && !d.company.is_test;
    const s = d.asc_status || {};
    const rounds = (d.compliance_check || []).filter(r => r.source === 'roborobo').sort((a, b) => b.check_id - a.check_id);
    const latest = rounds[0] || null;
    let html = `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px">${this.ascBadge(s.status || '未実施')}`
      + (s.status_valid_until ? `<span class="mf tnum" style="font-size:11px">調べた日 ${this.esc(s.status_checked_on || '—')}・期限 ${this.esc(s.status_valid_until)}</span>` : '') + '</div>';
    if (latest) {
      const items = d.cc_items.filter(x => x.check_id === latest.check_id).sort((a, b) => a.item_id - b.item_id);
      html += `<div class="mf" style="font-size:11px;margin-bottom:4px">最新の回 ${this.esc(latest.checked_on || '')}・${this.esc(latest.trigger_kind || '')}`
        + `${latest.trigger_ref ? '（' + this.esc(latest.trigger_ref) + '）' : ''}${latest.is_test ? '・<b>試し（テスト環境）</b>' : ''} ${this.ascBadge(latest.result)}</div>`
        + items.map(x => this.ascItemHtml(x)).join('');
    }
    if (can) {
      html += `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">`
        + `<button class="btn btn-sm" style="flex:0 0 auto" data-ascrun="request"${busy ? ' disabled' : ''}>${busy ? '処理中…' : '🛡 反社チェックを流す'}</button>`
        + (latest ? `<button class="btn btn-sm" style="flex:0 0 auto" data-ascrun="sync"${busy ? ' disabled' : ''} title="RoboRobo の結果と取引判断を今すぐ取り込みます（ふだんは 10 分ごと）">↻ 判断を取り込む</button>` : '') + '</div>';
    }
    if ((d.compliance_check || []).length > (latest ? 1 : 0)) html += this.ascHistoryHtml(d.compliance_check || []);
    return html;
  },

  ascItemHtml(x) {
    const hits = x.hit_total == null ? '' : `ヒット ${x.hit_total} 件（高 ${x.hit_high || 0}・中 ${x.hit_middle || 0}・低 ${x.hit_low || 0}）・新聞 ${x.newspaper_count || 0} 件`
      + (x.blacklist_hit ? '・<b style="color:var(--primary)">ブラックリスト一致</b>' : '');
    const top = (x.articles || []).filter(a => a.risk === 0 || a.risk === 1).slice(0, 3)
      .map(a => `<div style="font-size:11px;line-height:1.4">・<a href="${this.esc(a.url || '#')}" target="_blank" rel="noopener">${this.esc(String(a.title || '').slice(0, 60))}</a> <span class="mf">${this.esc(a.site || '')}・${a.risk === 0 ? '高' : '中'}</span></div>`).join('');
    const dec = x.decision == null ? '' : `<div class="mf" style="font-size:11px">取引判断: ${['保留', '承認', '否認'][x.decision]}`
      + `${x.decision_at ? '（' + this.esc(String(x.decision_at).slice(0, 10)) + '）' : ''}${x.decision_comment ? '・' + this.esc(String(x.decision_comment).slice(0, 80)) : ''}</div>`;
    const err = x.error_text ? `<div style="font-size:11px;color:var(--primary)">${this.esc(x.error_text)}</div>` : '';
    const link = x.compliance_url ? `<div style="margin-top:4px"><a class="btn btn-sm" href="${this.esc(x.compliance_url)}" target="_blank" rel="noopener" title="判断（承認・否認）は RoboRobo の画面で打ちます">RoboRobo で見る ↗</a></div>` : '';
    return `<div class="fcard" style="padding:6px 8px;margin:4px 0">
      <div style="display:flex;justify-content:space-between;gap:6px;align-items:center"><span><b style="font-size:12px">${this.esc(x.subject)}</b> <span style="font-size:12px">${this.esc(x.name_sent)}</span></span>${this.ascBadge(x.state)}</div>
      ${hits ? `<div class="mf" style="font-size:11px">${hits}</div>` : ''}${top}${dec}${err}${link}</div>`;
  },

  ascHistoryHtml(rows) {
    const list = rows.slice(0, 8).map(r => `<tr><td class="tnum">${this.esc(r.checked_on || '')}</td>`
      + `<td>${this.esc(r.source === 'roborobo' ? (r.trigger_kind || '') : (r.method || '手入力・移行'))}${r.is_test ? '（試し）' : ''}</td>`
      + `<td>${r.result ? this.esc(r.result) : '<span class="mf">記録のみ</span>'}</td><td class="tnum">${this.esc(r.valid_until || '')}</td></tr>`).join('');
    return `<details style="margin-top:8px"><summary class="mf" style="font-size:11px;cursor:pointer">これまでの記録（${rows.length} 件）</summary>
      <table class="xl" style="font-size:11px;margin-top:4px"><tr><th>調べた日</th><th>きっかけ・方法</th><th>結果</th><th>有効期限</th></tr>${list}</table></details>`;
  },

  // 関数を呼ぶ（2xx 以外も本文の理由を返す）
  async ascCall(body) {
    const res = await Sync.getSupabase().functions.invoke(this.ASC_FN, { body });
    if (!res.error) return res.data || {};
    let r = null;
    try { r = await res.error.context.json(); } catch (_) { r = null; }
    const m = String((r && r.error) || res.error.message || res.error);
    return Object.assign({}, r || {}, { ok: false, error: (!r && /Failed to send|not found|404/i.test(m)) ? '反社チェックの関数が未配備です' : m.slice(0, 200) });
  },

  async runAsc(cid, action) {
    if (!cid || this.ascBusy[cid]) return;
    if (action === 'request' && !confirm('RoboRobo へ反社チェックを頼みます（会社と代表者で最大 2 件を使います）。よろしいですか？')) return;
    this.ascBusy[cid] = true;
    this.refreshAsc();
    let msg;
    try {
      const r = await this.ascCall({ action, company_id: cid });
      msg = r.skipped ? r.reason : r.error ? r.error
        : action === 'request' ? `RoboRobo へ頼みました（${r.sent || 0} 件）。結果は数分で届きます` : `取り込みました（結果 ${r.applied || 0} 件・判断 ${r.decisions || 0} 件）`;
    } catch (e) { msg = String(e && e.message || e).slice(0, 200); }
    this.ascBusy[cid] = false;
    if (this.detail && this.detail.company.company_id === cid) {
      const cc = await this.getClient().from('compliance_check').select('*').eq('company_id', cid).order('checked_on', { ascending: false }).order('check_id', { ascending: false });
      if (!cc.error) this.detail.compliance_check = cc.data || [];
      await this.loadAscDetail(cid);
      this.refreshAsc();
      this.renderDbody();
    }
    this.toast(msg);
  },

  // ===== 反社チェック（グローバル・左サイド） =====
  async renderAscGlobal() {
    const wrap = this.el('tmk-wrap');
    if (!wrap) return;
    wrap.innerHTML = '<p class="mf" style="padding:12px">読み込み中…</p>';
    const sb = this.getClient();
    let rows = [], setting = null;
    try {
      for (let from = 0; from < 20000; from += 1000) {   // Supabase の select は 1 回 1,000 行まで
        const r = await sb.from('v_compliance_status')
          .select('company_id,official_name,registration_stage,is_suspended,is_test,type_codes,status,status_checked_on,status_valid_until,latest_result,latest_checked_on,latest_trigger')
          .order('company_id').range(from, from + 999);
        if (r.error) throw r.error;
        rows = rows.concat(r.data || []);
        if ((r.data || []).length < 1000) break;
      }
      const s = await sb.from('antisocial_setting').select('*').eq('id', 1).maybeSingle();
      setting = s.error ? null : s.data;
    } catch (e) {
      wrap.innerHTML = `<div class="alert warn">反社チェックの表を読めませんでした（${this.esc(String(e && e.message || e).slice(0, 100))}）。<code>supabase/antisocial_check.sql</code> を SQL Editor で流すと使えます。管理者・経理のみ閲覧できます。</div>`;
      return;
    }
    rows = rows.filter(r => !r.is_suspended && !r.is_test);
    const soonDay = new Date(Date.parse(this.jstToday() + 'T00:00:00Z') + 30 * 86400e3).toISOString().slice(0, 10);
    const F = {
      todo: ['要対応', r => ['要確認', '調査中', 'エラー', '取引不可'].includes(r.status)],
      soon: ['期限が 30 日以内', r => ['該当なし', '問題なし'].includes(r.status) && r.status_valid_until && r.status_valid_until <= soonDay],
      expired: ['期限切れ', r => r.status === '期限切れ'],
      none: ['未実施', r => r.status === '未実施'],
      ok: ['該当なし・問題なし', r => ['該当なし', '問題なし'].includes(r.status)],
      all: ['すべて', () => true],
    };
    const f = F[this.ascFilter] ? this.ascFilter : 'todo';
    const hit = rows.filter(F[f][1]);
    const MAX = 300;
    const typeLabel = c => ((typeof TM_META !== 'undefined' && TM_META.TYPE_CODES && TM_META.TYPE_CODES[c]) || c);
    const canAdmin = Sync.role === 'admin';
    const chk = (k, label) => `<label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" data-asset="${k}"${setting && setting[k] ? ' checked' : ''}${canAdmin ? '' : ' disabled'}>${label}</label>`;
    const num = (k, w, min, max) => `<input type="number" class="inp" data-asset="${k}" value="${this.esc(String(setting[k]))}" min="${min}" max="${max}" style="width:${w}px;min-width:0;flex:none;display:inline-block"${canAdmin ? '' : ' disabled'}>`;
    const settingHtml = !setting ? '' : `<details class="fcard" style="margin:8px 0"><summary style="cursor:pointer;font-size:12px"><b>設定</b> <span class="mf">自動で頼む ${setting.enabled ? 'オン' : 'オフ'}・${setting.use_prod_token ? '本番のトークン' : 'テスト環境のトークン（試し）'}・変えた人 ${this.esc(setting.updated_by || '—')}</span></summary>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 16px;margin-top:6px">
        ${chk('enabled', '決まりに沿って自動で頼む')}${chk('use_prod_token', '本番のトークンを使う（契約のあと）')}
        ${chk('on_credit', '① SF の与信の稟議・取引開始申請（申請中）で頼む')}${chk('on_register', '② ツールに会社を登録したら頼む')}
        ${chk('periodic', '③ 1 年ごとの見直し')}${chk('check_rep', '代表者も調べる')}
        <label style="font-size:12px">該当なしにする線 <select class="inp" data-asset="auto_rule"${canAdmin ? '' : ' disabled'}><option value="zero_hits"${setting.auto_rule === 'zero_hits' ? ' selected' : ''}>どの検索もヒット 0 件のときだけ</option><option value="no_high"${setting.auto_rule === 'no_high' ? ' selected' : ''}>注目度「高」0 件・新聞 0 件のとき</option></select></label>
        <label style="font-size:12px;display:flex;gap:6px;align-items:center">見直しの月の上限 ${num('periodic_monthly_cap', 80, 0, 1000)} 社</label>
        <label style="font-size:12px;display:flex;gap:6px;align-items:center">有効期限の ${num('periodic_days_before', 64, 0, 120)} 日前に見直しを頼む</label>
      </div>${canAdmin ? '<div style="margin-top:6px"><button class="btn btn-sm btn-primary" id="tmk-asc-save">設定を保存</button></div>' : ''}</details>`;
    const table = !hit.length ? '<div class="fcard mf">該当する会社はありません。</div>'
      : '<table class="xl"><tr><th>番号</th><th>社名</th><th>種別</th><th>状態</th><th>調べた日</th><th>有効期限</th><th>最新の回</th></tr>'
        + hit.slice(0, MAX).map(r => `<tr data-ascopen="${this.esc(r.company_id)}" style="cursor:pointer"><td class="tnum">${this.esc(r.company_id)}</td>`
          + `<td>${this.esc(r.official_name || '')}${r.registration_stage === 'temp' ? ' <span class="badge">仮登録</span>' : ''}</td>`
          + `<td style="font-size:11px">${this.esc((r.type_codes || []).map(typeLabel).join('・'))}</td><td>${this.ascBadge(r.status)}</td>`
          + `<td class="tnum">${this.esc(r.status_checked_on || r.latest_checked_on || '')}</td><td class="tnum">${this.esc(r.status_valid_until || '')}</td>`
          + `<td style="font-size:11px">${this.esc(r.latest_trigger || '')}${r.latest_result && r.latest_result !== r.status ? '（' + this.esc(r.latest_result) + '）' : ''}</td></tr>`).join('')
        + '</table>' + (hit.length > MAX ? `<div class="mf" style="font-size:11px;margin-top:4px">ほか ${hit.length - MAX} 社</div>` : '');
    wrap.innerHTML = `<div class="sub">有効な会社の反社チェックの状態（停止の会社・試験の会社を除く ${rows.length} 社）</div>`
      + `<div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">${Object.keys(F).map(k => `<button class="btn btn-sm${k === f ? ' btn-primary' : ''}" data-ascf="${k}">${F[k][0]} ${rows.filter(F[k][1]).length}</button>`).join('')}</div>`
      + `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:6px 0"><button class="btn btn-sm" id="tmk-asc-probe">つながりを確かめる</button><button class="btn btn-sm" id="tmk-asc-tick">今すぐ回す</button><span class="mf" id="tmk-asc-msg" style="font-size:11px"></span></div>`
      + settingHtml + table;
    wrap.querySelectorAll('[data-ascf]').forEach(b => { b.onclick = () => { this.ascFilter = b.dataset.ascf; this.renderAscGlobal(); }; });
    wrap.querySelectorAll('[data-ascopen]').forEach(tr => { tr.onclick = () => this.openDetail(tr.dataset.ascopen); });
    const msgEl = this.el('tmk-asc-msg');
    this.el('tmk-asc-probe').onclick = async () => {
      msgEl.textContent = '確かめています…';
      const r = await this.ascCall({ action: 'probe' });
      if (!r.roborobo) { msgEl.textContent = r.error || '返事がありません'; return; }
      const one = (x, name) => !x ? '' : !x.token ? `${name}: トークンなし` : x.error ? `${name}: ${x.error}` : `${name}: つながる（今月 ${(x.month_count && x.month_count.check) || 0} 件）`;
      msgEl.textContent = [one(r.roborobo.test, 'テスト環境'), one(r.roborobo.prod, '本番'), r.callback_secret ? '' : '結果の送付の合言葉が未設定',
        `依頼待ち ${r.queued || 0}・要確認 ${r.reviewing || 0}`].filter(Boolean).join('／');
    };
    this.el('tmk-asc-tick').onclick = async () => {
      msgEl.textContent = '回しています…';
      const r = await this.ascCall({ action: 'tick' });
      msgEl.textContent = r.error && r.sent === undefined ? r.error
        : `頼んだ ${r.enqueued || 0}・送った ${r.sent || 0}・結果 ${r.applied || 0}・判断 ${r.decisions || 0}${(r.errors || []).length ? '・失敗: ' + r.errors[0] : ''}`;
    };
    const save = this.el('tmk-asc-save');
    if (save) save.onclick = async () => {
      const up = {};
      wrap.querySelectorAll('[data-asset]').forEach(el => {
        up[el.dataset.asset] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Math.max(0, parseInt(el.value || '0', 10) || 0) : el.value;
      });
      if (up.use_prod_token && !setting.use_prod_token && !confirm('本番のトークンに切り替えます（RoboRobo の契約の件数を使います）。よろしいですか？')) return;
      const res = await Sync.getSupabase().from('antisocial_setting').update(up).eq('id', 1);   // 変えた人と時刻は DB が付ける
      if (res.error) { alert('保存できませんでした: ' + res.error.message); return; }
      this.toast('設定を保存しました');
      this.renderAscGlobal();
    };
  },

  // ===== AIの点検（Claude・2026-11-02 坂本さん）=====
  // ［AIで点検］を押すと関数 torihikisaki-aicheck が保存済みの内容を点検し、company_ai_check に残す（手動＝11/02 坂本さん）。
  // AI は値を書き換えない。直す値が決まる指摘は［案を入れる］で未保存の変更に入れ、経理が「💾 保存」で確定する（履歴に「(AIの点検)」）。
  AI_LABEL: 'AIの点検',
  aiBusy: {},      // 会社ごとの「点検中」（関数の返事待ち）
  aiCheck: null,   // 開いている会社の最新の点検
  aiFnName() { return (typeof Sync !== 'undefined' && Sync.AICHECK_FN) || 'torihikisaki-aicheck'; },
  // 人が入れた未保存の変更があるか（自動判定だけなら無いとみなす）
  aiHumanPending() { return Object.keys(this.pending || {}).some(p => !(this.autoPaths || {})[p]); },

  async runAiCheck(cid, trigger) {
    if (!cid || this.aiBusy[cid]) return;
    this.aiBusy[cid] = true;
    if (this.detail && this.detail.company.company_id === cid) this.refreshAiSide();
    let rec = null;
    try {
      const res = await Sync.getSupabase().functions.invoke(this.aiFnName(), { body: { action: 'check', company_id: cid, trigger } });
      if (res.error) {
        const msg = String(res.error.message || res.error);
        rec = { status: 'error', error: /Failed to send|not found|404/i.test(msg) ? 'AIの点検の関数が未配備です' : msg.slice(0, 200) };
      } else {
        rec = (res.data && res.data.check) || { status: 'error', error: (res.data && res.data.error) || '返事が空でした' };
      }
    } catch (e) {
      rec = { status: 'error', error: String(e.message || e).slice(0, 200) };
    }
    this.aiBusy[cid] = false;
    if (this.detail && this.detail.company.company_id === cid) { this.aiCheck = rec; this.refreshAiSide(); }
  },

  // 指摘の案が今の画面で直せる欄か（直せなければボタンを出さない）
  aiFixable(f) {
    return !!(f && f.path && f.value !== undefined && String(f.value).trim() !== '' && this.pathMeta(f.path));
  },

  // ［案を入れる］＝未保存の変更へ（DB には書かない）。確定は「💾 保存」＝履歴に「(AIの点検)」の印
  applyAiFix(idx) {
    const f = ((this.aiCheck && this.aiCheck.findings) || [])[idx];
    if (!this.aiFixable(f)) return;
    const meta = this.pathMeta(f.path);
    const val = String(f.value).trim();
    const msg = this.inputErrorDt(meta.dtype, val);
    if (msg) { alert(`案をそのまま入れられません（${meta.label}: ${msg}）。欄で直してください。`); return; }
    if (this.sameVal(this.rawByPath(f.path, this.detail), this.normInDt(meta.dtype, val, meta.norm))) {
      delete this.pending[f.path]; delete this.apiPaths[f.path];
    } else {
      this.pending[f.path] = val;
      this.apiPaths[f.path] = this.AI_LABEL;
      delete this.autoPaths[f.path]; delete this.autoWhy[f.path];
    }
    this.renderDbody();
    this.renderSavebar();
    this.refreshAiSide();
    this.toast(`${meta.label}に案を入れました（「💾 保存」で確定します）`);
  },

  aiCheckHtml() {
    const cid = this.detail.company.company_id;
    const pend = this.aiHumanPending();
    const runBtn = (label, trig) => `<button class="btn btn-sm" data-airun="${trig}"${pend ? ' disabled' : ''}>${label}</button>`
      + (pend ? '<div class="aifoot">未保存の変更は点検に入りません。保存してから押してください。</div>' : '');
    let c = this.aiCheck;
    // 関数が途中で落ちて running のまま残った記録（5 分を過ぎた）は、終わらなかったものとして扱う
    if (!this.aiBusy[cid] && c && c.status === 'running' && Date.now() - new Date(c.requested_at).getTime() > 5 * 60 * 1000) {
      c = Object.assign({}, c, { status: 'error', error: '点検が終わりませんでした' });
    }
    if (this.aiBusy[cid] || (c && c.status === 'running')) {
      return '<div class="airow run">… 保存済みの内容を点検しています</div>';
    }
    if (!c) return runBtn('AIで点検', 'manual');
    const when = c.requested_at ? `<div class="aifoot">${this.esc(this.jstStamp(c.requested_at))} に点検${c.requested_by ? '（' + this.esc(String(c.requested_by).split('@')[0]) + '）' : ''}</div>` : '';
    if (c.status === 'error') {
      return `<div class="airow err">✕ 点検できませんでした（${this.esc(c.error || '理由不明')}）</div>` + runBtn('もう一度点検', 'retry') + when;
    }
    const fs = Array.isArray(c.findings) ? c.findings : [];
    const body = fs.length
      ? fs.map((f, i) => {
        let put = '';
        if (this.aiFixable(f)) {
          const inPending = this.pending[f.path] !== undefined && this.apiPaths[f.path] === this.AI_LABEL && String(this.pending[f.path]) === String(f.value).trim();
          const meta = this.pathMeta(f.path);
          const same = !inPending && this.sameVal(this.rawByPath(f.path, this.detail), this.normInDt(meta.dtype, String(f.value).trim(), meta.norm));
          put = inPending ? '<span class="aidone">入れました（未保存）</span>'
            : same ? '<span class="aidone">保存済みの値と同じです</span>'
            : `<button class="btn btn-sm aiput" data-aiput="${i}">案を入れる</button>`;
        }
        return `<div class="airow ${f.level === 'err' ? 'err' : 'warn'}">${f.level === 'err' ? '✕' : '⚠'} <b>${this.esc(f.field)}</b>`
          + `<span class="aiwhy">${this.esc(f.why)}</span>${f.fix ? `<span class="aifix">案：${this.esc(f.fix)}</span>` : ''}${put}</div>`;
      }).join('')
      : '<div class="airow ok">✓ 気になる点はありません</div>';
    // 点検のあとに保存された（別の人の保存を含む）＝今の内容は点検していない
    const cu = this.detail.company.updated_at, ck = c.company_updated_at;
    const after = (cu && ck && String(cu).slice(0, 19) !== String(ck).slice(0, 19))
      ? '<div class="aifoot">点検のあとに保存された内容は、まだ点検していません。</div>' : '';
    return body + after + when + runBtn('もう一度点検', 'manual');
  },

  // 項目の値（未保存の編集を重ねた状態）。AIチェック・必須判定に使う
  fieldValueWithPending(f) {
    if (f.no === 53) return this.pendingTypeCodes().map(c => TM_META.TYPE_CODES[c]).filter(Boolean).join('・');
    const paths = this.fieldPaths(f);
    if (paths.length) {
      const vals = paths.map(p => this.pending[p] !== undefined ? this.pending[p] : this.editValOf(p))
        .filter(v => String(v).trim() !== '');
      return vals.length ? vals.join(' ／ ') : (this.fieldDisplay(f, this.detail) || '');
    }
    return this.fieldDisplay(f, this.detail) || '';
  },

  // パス → {f, dtype, label, norm}（保存時の検証・履歴ラベルに使う）
  pathMeta(path) {
    for (const f of TM_META.FIELDS) {
      const plan = this.editPlan(f);
      if (!plan) continue;
      if (plan.kind === 'type' && path === this.MAIN_TYPE_PATH) return { f, dtype: 'VARCHAR(20)', label: '種別のメイン' };
      if ((plan.kind === 'single' || plan.kind === 'kyoka29' || plan.kind === 'area47') && plan.path === path) return { f, dtype: plan.dtype, label: f.name, norm: plan.norm };
      if (plan.kind === 'multi') {
        const s = plan.subs.find(x => x.path === path);
        if (s) return { f, dtype: s.dtype, label: `${f.name}（${s.label}）`, norm: s.norm };
      }
    }
    return null;
  },

  // この会社が各システムのコードを持っているか。「連携済」ではなく実態（手動転記）で表す。
  slinkHtml() {
    const d = this.detail;
    const codes = {};
    (d.system_code || []).forEach(r => codes[r.system] = r.code);
    const sansanOn = !!d.company.sansan_soc;
    let html = `<div class="slink"><span class="nm2">Sansan（名刺）</span>${sansanOn ? '<span class="badge b-sansan">取得あり</span>' : '<span class="badge b-slate">未接続</span>'}</div>`;
    html += this.SYSLINK.map(s => {
      const code = codes[s.sys];
      let badge;
      if (s.mode === 'api') {
        // API配信は有効な会社を全件 upsert する（書き戻し無効のため個社の SF Id は持たない）
        badge = (d.company.is_suspended
          ? '<span class="badge b-slate" title="欠番。SF に既存があれば有効フラグ=false で更新のみ">対象外（欠番）</span>'
          : '<span class="badge b-green" title="ハブ→Salesforce dev6 へ API 配信（保存のたびに即時・冪等）">配信対象（API）</span>') +
          '<span id="tmk-slink-last" class="mf" style="font-size:10.5px;margin-left:6px"></span>';
        setTimeout(() => this.loadSlinkLast(d.company.company_id), 0);
      } else {
        badge = code
          ? `<span class="tnum mf" style="font-size:11px">${this.esc(code)}</span><span class="badge b-amber">手動</span>`
          : `<span class="badge b-slate">${s.mode === 'manual' ? '未採番' : '未接続'}</span>`;
      }
      return `<div class="slink"><span class="nm2">${this.esc(s.name)}</span>${badge}</div>`;
    }).join('');
    return html;
  },

  renderDbody() {
    const wrap = this.el('tmk-wrap');
    wrap.querySelectorAll('.tb').forEach(b => b.classList.toggle('on', b.dataset.t === this.dtab));
    const b = this.el('tmk-dbody');
    if (!b) return;
    if (this.dtab === 'tx') return this.renderTx(b);
    if (this.dtab === 'hist') return this.renderHistTab(b);
    if (this.dtab === 'box') return this.renderBoxTab(b);
    // 基本情報: 入力形式バー＋フィールド（常時編集可・未保存バーで確定）
    b.innerHTML = this.fmtBarHtml() + '<div id="tmk-fields"></div><div id="tmk-savebar"></div>';
    const host = this.el('tmk-fields');
    const render = () => this.renderFieldsGeneric(host, this.appFields(this.detailTypes()), this.detailApi());
    this._fieldsRender = render;   // 与信の取り方の radio・与信先の選択が自分の段を描き直すために持つ（2026-11-04）
    this.wireFmtBar(b, render);
    render();
    this.renderSavebar();
  },

  // パスの現在値を入力欄用の文字列にする
  editValOf(path) {
    const v = this.rawByPath(path, this.detail);
    return v === null || v === undefined ? '' : (v === true ? 'true' : v === false ? 'false' : String(v));
  },
  // 保存済みの種別コード（ソート済み）と、未保存編集を含む種別コード
  savedTypeCodes() { return ((this.detail && this.detail.company_type) || []).map(t => t.type_code).sort(); },
  pendingTypeCodes() {
    if (this.pending['company_type'] !== undefined) { try { return JSON.parse(this.pending['company_type']); } catch (e) { /* fallthrough */ } }
    return this.savedTypeCodes();
  },

  // 詳細画面の編集api（pending連動）
  detailApi() {
    return {
      get: p => this.pending[p] !== undefined ? this.pending[p] : this.editValOf(p),
      set: (f, p, val) => {
        // 自動判定ボタン経由なら印を付ける。人が触ったら印を外す＝出所が「手入力」に戻る
        if (this._autoSet) this.autoPaths[p] = true;
        else { delete this.autoPaths[p]; delete this.autoWhy[p]; delete this.apiPaths[p]; }
        if (String(val) === this.editValOf(p)) delete this.pending[p];
        else this.pending[p] = val;
        this.renderSavebar();
        this.refreshAiSide();
      },
      val: f => this.fieldDisplay(f, this.detail),
      srcOf: f => this.srcOf(f),
      types: () => this.pendingTypeCodes().map(c => TM_META.TYPE_CODES[c]).filter(Boolean),
      setTypes: codes => {
        const next = codes.slice().sort();
        if (JSON.stringify(next) === JSON.stringify(this.savedTypeCodes())) delete this.pending['company_type'];
        else this.pending['company_type'] = JSON.stringify(next);
        this.renderSavebar();
      },
    };
  },

  renderSavebar() {
    const bar = this.el('tmk-savebar');
    if (!bar) return;
    const keys = Object.keys(this.pending);
    const n = keys.length;
    if (!n) { bar.innerHTML = ''; return; }
    const auto = keys.filter(k => this.autoPaths[k]).length;
    const note = auto === n ? `自動判定で入れた${auto}件です。保存すると確定します（違っていれば選び直してください）`
      : auto ? `うち自動判定 ${auto}件。変わった項目だけが変更履歴に記録されます`
        : '変わった項目だけが変更履歴に記録されます';
    // AIの点検の案は、確定する前に中身が見えるように「項目：今の値 → 案」を並べる（2026-11-02）
    const aiKeys = keys.filter(k => this.apiPaths[k] === this.AI_LABEL);
    const aiList = aiKeys.length ? '<div class="aichg">' + aiKeys.map(k => {
      const m = this.pathMeta(k);
      return `<div>AIの点検の案　${this.esc(m ? m.label : k)}：「${this.esc(this.editValOf(k))}」→「${this.esc(this.pending[k])}」</div>`;
    }).join('') + '</div>' : '';
    bar.innerHTML = `<div class="savebar"><span>未保存の変更 <b>${n}件</b>（${note}）${aiList}</span>${this.basisInputHtml()}<span style="flex:1"></span>` +
      `<button class="btn" id="tmk-discard" ${this.busy ? 'disabled' : ''}>破棄</button>` +
      `<button class="btn btn-primary" id="tmk-save" ${this.busy ? 'disabled' : ''}>${this.busy ? '保存中…' : '💾 保存'}</button></div>`;
    this.el('tmk-discard').onclick = () => {
      if (!confirm('未保存の変更を破棄しますか？')) return;
      this.pending = {}; this.autoPaths = {}; this.autoWhy = {}; this.apiPaths = {}; this.basisDraft = '';
      this.renderDbody();
      this.refreshAiSide();
    };
    this.el('tmk-save').onclick = () => this.savePending();
    const bi = this.el('tmk-basis');
    if (bi) bi.oninput = e => { this.basisDraft = e.target.value; };
  },

  // 保存: 変更履歴を先に書き、本体更新が失敗したらその分の履歴を取り消す（段階Aの確定パターン）
  // 2026-08-26拡張: パス方式（キー付きテーブル・JSONB・複数欄）と種別フラグを同じ経路で保存する
  async savePending() {
    if (this.busy || !this.detail) return;
    const d = this.detail;
    const cid = d.company.company_id;
    const types = this.detailTypes();
    const errs = [];
    const changes = [];   // {path, p, f, label, oldV, newV, group}

    // ① 種別フラグ（擬似パス company_type）
    let typeChange = null;
    if (this.pending['company_type'] !== undefined) {
      const now = this.savedTypeCodes();
      const next = this.pendingTypeCodes();
      if (!next.length) { alert('取引先種別は1つ以上必要です。'); return; }
      const add = next.filter(c => !now.includes(c));
      const rem = now.filter(c => !next.includes(c));
      if (add.length || rem.length) {
        const lbl = cs => cs.map(c => TM_META.TYPE_CODES[c] || c).join('・');
        typeChange = { add, rem, oldL: lbl(now), newL: lbl(next), next };
      }
    }

    // ② パスの変更を集める
    Object.keys(this.pending).forEach(path => {
      if (path === 'company_type') return;
      const meta = this.pathMeta(path);
      if (!meta) return;
      const p = this.parsePath(path);
      const msg = this.inputErrorDt(meta.dtype, this.pending[path]);
      if (msg) { errs.push(`・${meta.label}: ${msg}`); return; }
      const oldV = this.rawByPath(path, d);
      const newV = this.normInDt(meta.dtype, this.pending[path], meta.norm);
      if (this.sameVal(oldV, newV)) return;
      changes.push({ path, p, f: meta.f, label: meta.label, oldV, newV });
    });
    // 🔴compliance_check.checked_on は NOT NULL。行がまだ無い会社で「結果」「有効期限」だけを
    //   保存しようとすると insert が失敗するため、保存前に分かる言葉で止める。
    const ccCh = changes.filter(c => c.p.table === 'compliance_check');
    if (ccCh.length && !(this.detail.compliance_check || []).length
        && !ccCh.some(c => c.p.column === 'checked_on' && c.newV)) {
      errs.push('・反社チェック: 先に「反社チェック実施日」を入れてください（実施日がないと記録を作れません）');
    }
    if (errs.length) { alert('入力を確認してください。\n\n' + errs.join('\n')); return; }
    // ②' 与信の根拠（2026-10-30・会社 10487 の件）: 今の欄で与信の判断の欄を変える＝稟議によらない与信（棚卸など）。根拠は必須・YS- は断る
    //   （Salesforce の稟議の結果は「承認の知らせ」の窓から入れる＝どの Salesforce の稟議かをツールが知らせで決める）。試験の会社は聞かない
    const crCh = changes.filter(c => c.p.table === 'credit_line' && !c.p.keyVal && !c.p.jsonKey && this.CREDIT_GUARD_COLS.includes(c.p.column));
    if (crCh.length && !d.company.is_test) {
      const basis = String(this.basisDraft || '').trim();
      if (!basis) { alert('与信を変えるときは、保存の帯の「根拠」を入れてください（例: 棚卸 2026-11）。'); return; }
      if (/^\s*YS[-‐－\s]?\d/i.test(basis)) { alert('YS- の番号は Salesforce の稟議です。稟議の結果は、一覧の「届いている承認の知らせ」から入れてください（どの Salesforce の稟議かで、入れる先が決まります）。'); return; }
      const cur = ((d.credit_line || [])[0] || {}).basis || null;
      if (cur !== basis) changes.push({ path: 'credit_line.basis', p: { table: 'credit_line', column: 'basis' }, f: null, label: '与信の根拠', oldV: cur, newV: basis.slice(0, 60) });
    }
    // ②'' グループの与信（2026-11-04）: 与信先を付ける・替えるときは「別紙に載せた常務会の日」が要る（規程第20条＝別紙の記録の根拠）
    const hCh = changes.find(c => c.p.table === 'company' && c.p.column === 'credit_holder_id' && !c.p.jsonKey);
    if (hCh && hCh.newV) {
      const dOn = this.pending['company.credit_listing_decided_on'] !== undefined ? this.pending['company.credit_listing_decided_on'] : this.editValOf('company.credit_listing_decided_on');
      if (!String(dOn || '').trim()) { alert('グループの与信にするときは「別紙に載せた常務会」の日を入れてください（与信管理規程 第20条・別紙の記録に残ります）。'); return; }
    }
    if (!changes.length && !typeChange) { this.pending = {}; this.autoPaths = {}; this.autoWhy = {}; this.apiPaths = {}; this.renderSavebar(); return; }

    const clearing = changes.filter(c => c.newV === null && this.isRequired(c.f, types));
    if (clearing.length && !confirm('必須項目を空にしようとしています。\n\n' + clearing.map(c => '・' + c.label).join('\n') + '\n\nこのまま保存しますか？')) return;
    if (typeChange && typeChange.rem.length &&
      !confirm(`種別「${typeChange.rem.map(c => TM_META.TYPE_CODES[c] || c).join('・')}」を外します。\nその種別専用の入力値は消えませんが、画面に表示されなくなります。\n\nよろしいですか？`)) return;
    // 法人番号の二重登録ガード
    const cn = changes.find(c => c.p.table === 'company' && c.p.column === 'corporate_number' && !c.p.jsonKey);
    if (cn && cn.newV) {
      const dup = (this.rows || []).find(r => r.corporate_number === cn.newV && r.company_id !== cid);
      if (dup) { alert(`この法人番号は登録済みです：${dup.official_name}\n二重登録はできません。`); return; }
    }

    // ②''' 正式社名が変わるとき: 前の社名を履歴に残すかを窓で選ぶ（2026-11-25 経理の依頼）。窓をやめたら保存しない
    const nm = changes.find(c => c.p.table === 'company' && c.p.column === 'official_name' && !c.p.jsonKey && c.oldV && c.newV);
    let rename = null;
    if (nm) {
      this.busy = true;   // 窓が開いている間は、保存をもう一度走らせない（Enter で後ろの［保存］が押されると窓が二重に出る）
      try { rename = await this.askRename(nm.oldV, nm.newV); } finally { this.busy = false; }
      if (!rename) return;
    }

    // ③ 書込グループを組み立てる
    //   plain … 1社1行テーブル（JSONBはキーをマージしてオブジェクトごと更新）
    //   keyed … system_code / permit_license（キー値で行が決まる・無ければinsert）
    const plainPatch = {};    // table -> {col: val}
    const keyedPatch = {};    // 'table|keyVal' -> {table, keyCol, keyVal, patch}
    const jsonBuf = {};       // 'table|column' -> マージ後オブジェクト
    changes.forEach(c => {
      if (c.p.jsonKey) {
        const k = `${c.p.table}|${c.p.column}`;
        if (!jsonBuf[k]) {
          const cur = this.rawByPath(`${c.p.table}.${c.p.column}`, d);
          jsonBuf[k] = Object.assign({}, (cur && typeof cur === 'object') ? cur : {});
        }
        if (c.newV === null) delete jsonBuf[k][c.p.jsonKey];
        else jsonBuf[k][c.p.jsonKey] = c.newV;
        c.group = c.p.table;
      } else if (c.p.keyVal) {
        const k = `${c.p.table}|${c.p.keyVal}`;
        keyedPatch[k] = keyedPatch[k] || { table: c.p.table, keyCol: c.p.keyCol, keyVal: c.p.keyVal, patch: {} };
        keyedPatch[k].patch[c.p.column] = c.newV;
        c.group = k;
      } else {
        (plainPatch[c.p.table] = plainPatch[c.p.table] || {})[c.p.column] = c.newV;
        c.group = c.p.table;
      }
    });
    Object.keys(jsonBuf).forEach(k => {
      const kk = k.split('|');
      (plainPatch[kk[0]] = plainPatch[kk[0]] || {})[kk[1]] = Object.keys(jsonBuf[k]).length ? jsonBuf[k] : null;
    });

    const who = this.whoAmI();
    const sb = this.getClient();
    this.busy = true;
    this.renderSavebar();
    const histRows = changes.map(c => ({
      company_id: cid, table_name: c.p.table, column_name: this.histColName(c.p),
      old_value: c.oldV === null || c.oldV === undefined ? null : String(c.oldV),
      new_value: c.newV === null ? null : String(c.newV),
      // 自動判定で入れた値は印を残す → 出所バッジが「自動判定」になる（人が直せば次は印なし＝手入力）
      changed_by: this.apiPaths[c.path] ? who + '(' + this.apiPaths[c.path] + ')'
        : (this.autoPaths[c.path] ? who + '(自動判定)' : who),
    }));
    // 種別のメインは履歴を種別の名前で残す（コードのままだと経理が読めない）
    histRows.filter(h => h.table_name === 'company' && h.column_name === 'main_type_code').forEach(h => {
      h.old_value = TM_META.TYPE_CODES[h.old_value] || h.old_value;
      h.new_value = TM_META.TYPE_CODES[h.new_value] || h.new_value;
    });
    // #55 取引先大区分は種別から自動＝種別が変わったら company.major_class も同期（表示は常に種別から導く）
    if (typeChange) (plainPatch['company'] = plainPatch['company'] || {}).major_class = this.majorClassOf(typeChange.next);
    if (typeChange) histRows.push({
      company_id: cid, table_name: 'company_type', column_name: 'type_code',
      old_value: typeChange.oldL, new_value: typeChange.newL, changed_by: who,
    });
    const idByKey = {};
    const done = [];      // 書き終えたグループ
    try {
      const ins = await sb.from('company_history').insert(histRows).select('history_id,table_name,column_name');
      if (ins.error) throw new Error('変更履歴の記録に失敗しました: ' + ins.error.message);
      (ins.data || []).forEach(r => { idByKey[`${r.table_name}.${r.column_name}`] = r.history_id; });

      // plain（company / 1社1行テーブル）
      for (const table of Object.keys(plainPatch)) {
        const patch = plainPatch[table];
        let res;
        if (table === 'company') {
          patch.updated_at = new Date().toISOString();
          patch.updated_by = who;
          res = await sb.from('company').update(patch).eq('company_id', cid);
        } else if ((d[table] || []).length) {
          res = await sb.from(table).update(patch).eq('company_id', cid);
        } else {
          res = await sb.from(table).insert(Object.assign({ company_id: cid }, patch));
        }
        if (res.error) throw new Error(`${table} の保存に失敗しました: ${res.error.message}`);
        done.push(table);
      }
      // keyed（system_code / permit_license）
      for (const k of Object.keys(keyedPatch)) {
        const g = keyedPatch[k];
        const row = (d[g.table] || []).find(r => r[g.keyCol] === g.keyVal);
        let res;
        if (g.table === 'system_code' && g.patch.code === null) {
          // code は NOT NULL ＝ 空にする＝行ごと消す（採番の取り消し）
          res = row ? await sb.from('system_code').delete().eq('company_id', cid).eq('system', g.keyVal) : { error: null };
        } else if (row) {
          res = await sb.from(g.table).update(g.patch).eq('company_id', cid).eq(g.keyCol, g.keyVal);
        } else {
          const ins2 = Object.assign({ company_id: cid }, g.patch);
          ins2[g.keyCol] = g.keyVal;
          res = await sb.from(g.table).insert(ins2);
        }
        if (res.error) {
          const msg = /duplicate|23505/i.test(res.error.message || '')
            ? `このコードは既に他の会社で使われています（${this.SYSTEM_LABEL[g.keyVal] || g.keyVal}）` : res.error.message;
          throw new Error(`${g.table} の保存に失敗しました: ${msg}`);
        }
        done.push(k);
      }
      // 種別フラグ（削除→追加。行が消えても入力値は各サブテーブルに残る＝再チェックで戻る）
      if (typeChange) {
        for (const c of typeChange.rem) {
          const res = await sb.from('company_type').delete().eq('company_id', cid).eq('type_code', c);
          if (res.error) throw new Error('種別の削除に失敗しました: ' + res.error.message);
        }
        if (typeChange.add.length) {
          const res = await sb.from('company_type').insert(typeChange.add.map(c => ({ company_id: cid, type_code: c })));
          if (res.error) throw new Error('種別の追加に失敗しました: ' + res.error.message);
        }
        done.push('@type');
      }
    } catch (e) {
      // 書けなかったグループの履歴だけ取り消す
      const orphanIds = [];
      changes.filter(c => done.indexOf(c.group) < 0)
        .forEach(c => { const id = idByKey[`${c.p.table}.${this.histColName(c.p)}`]; if (id !== undefined) orphanIds.push(id); });
      if (typeChange && done.indexOf('@type') < 0 && idByKey['company_type.type_code'] !== undefined) {
        orphanIds.push(idByKey['company_type.type_code']);
      }
      let cleanupNg = false;
      if (orphanIds.length) {
        const del = await sb.from('company_history').delete().in('history_id', orphanIds);
        cleanupNg = !!del.error;
      }
      this.busy = false;
      this.renderSavebar();
      alert('保存に失敗しました。\n\n' + (e.message || e) +
        (done.length ? '\n\n※ 一部は保存済みです（変更履歴で確認できます）。' : '\n\n※ 変更は反映されていません。') +
        (cleanupNg ? '\n\n🔴 変更履歴の取り消しにも失敗しました。company_history を確認してください。' : ''));
      return;
    }
    // 前の社名を履歴に残す（窓で「残す」を選んだとき）。会社の保存が済んでから書く＝ここで失敗しても社名の変更は残る
    if (rename && rename.keep) {
      const ng = await this.addNameHistory(cid, rename.on, nm.oldV, nm.newV, who);
      if (ng) alert('社名は保存しましたが、前の社名を履歴に残せませんでした: ' + ng + '\n\n右の「旧社名・社名変更履歴」の［＋ 旧社名を追加］から入れてください。');
    }
    // 一覧キャッシュへ反映
    const row = (this.rows || []).find(r => r.company_id === cid);
    if (row) changes.filter(c => c.p.table === 'company' && !c.p.jsonKey).forEach(c => { row[c.p.column] = c.newV; });
    changes.filter(c => c.p.table === 'system_code').forEach(c => {
      const m = (this.codesByCid[cid] = this.codesByCid[cid] || {});
      if (c.newV === null) delete m[c.p.keyVal]; else m[c.p.keyVal] = c.newV;
    });
    if (typeChange && this.typesByCid) this.typesByCid[cid] = typeChange.next.slice();
    // 与信の行の変更も一覧の写し（期限のアラート・グループの合計）へ（2026-11-04）
    const crChs = changes.filter(c => c.p.table === 'credit_line' && !c.p.keyVal && !c.p.jsonKey);
    if (crChs.length) { const m = (this.creditByCid = this.creditByCid || {}); const r = (m[cid] = m[cid] || { company_id: cid }); crChs.forEach(c => { r[c.p.column] = c.newV; }); }
    const n = changes.length + (typeChange ? 1 : 0);
    this.busy = false;
    this.pending = {}; this.autoPaths = {}; this.autoWhy = {}; this.apiPaths = {}; this.basisDraft = '';
    this.toast(`保存しました（${n}項目・変更履歴に記録）`);
    await this.openDetail(cid);
  },

  /** 正式社名が変わるときの小さな窓。{ keep, on } を返す。［やめる］・✕・Esc・背景は null＝保存しない（2026-11-25） */
  askRename(oldN, newN) {
    return new Promise(resolve => {
      const root = this.el('tab-torihikisaki') || document.body;
      const today = this.jstToday();
      const ov = document.createElement('div');
      ov.className = 'ov on';
      ov.id = 'tmk-ov-rename';
      ov.innerHTML = `<div class="dialog" style="max-width:480px"><div class="dhd"><h3>正式社名が変わります</h3><button class="x" data-rn="x">✕</button></div>
        <div class="dbody"><div style="font-size:12.5px;margin-bottom:10px">${this.esc(oldN)}　→　<b>${this.esc(newN)}</b></div>
          <div class="cmode">
            <label class="on" style="align-items:center"><input type="radio" name="tmk-rn" value="keep" checked><span>前の社名を履歴に残す</span><span class="mf" style="margin-left:auto">変更日</span><input type="date" class="inp" id="tmk-rn-on" value="${today}" max="${today}" style="padding:3px 8px"></label>
            <label style="align-items:center"><input type="radio" name="tmk-rn" value="skip"><span>残さない（打ち間違い・表記の直し）</span></label>
          </div>
          <div style="display:flex;gap:6px;margin-top:12px"><button class="btn btn-primary" data-rn="ok">保存</button><button class="btn" data-rn="x">やめる</button></div>
        </div></div>`;
      const done = v => { document.removeEventListener('keydown', onKey, true); ov.remove(); resolve(v); };
      // Esc＝やめる。Ctrl+K（会社を探す窓）は効かせない＝この窓を残したまま別の会社へ移らせない
      const onKey = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
        else if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); }
      };
      ov.addEventListener('click', e => { if (e.target === ov || e.target.closest('[data-rn="x"]')) done(null); });
      ov.querySelectorAll('input[name="tmk-rn"]').forEach(rb => { rb.onchange = () => ov.querySelectorAll('.cmode label').forEach(l => l.classList.toggle('on', l.contains(rb))); });
      ov.querySelector('[data-rn="ok"]').onclick = () => {
        if (ov.querySelector('input[name="tmk-rn"]:checked').value !== 'keep') { done({ keep: false }); return; }
        const on = ov.querySelector('#tmk-rn-on').value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || on > today) { alert('変更日は、今日までの日を入れてください。'); return; }
        // 同じ日の行は 1 行にまとめる（最初の社名 → 最後の社名）。続きでない行が同じ日にあるときは、まとめると間の社名が消えるので止める
        const cur = ((this.detail || {}).company_name_history || []).find(r => String(r.changed_on).slice(0, 10) === on);
        if (cur && cur.new_name && !this.sameVal(cur.new_name, oldN)) { alert(`${on} の行がすでにあります（${this.rowSummary('company_name_history', cur)}）。\n変更日を変えるか、右の「旧社名・社名変更履歴」を直してください。`); return; }
        done({ keep: true, on });
      };
      document.addEventListener('keydown', onKey, true);
      root.appendChild(ov);
      ov.querySelector('[data-rn="ok"]').focus();   // 焦点を窓の中へ（後ろの［保存］に残さない）
    });
  },
  /** 前の社名を company_name_history に残す。同じ日の行があれば 1 行にまとめる（元の社名に戻ったら行を消す）。失敗したら理由の文を返す */
  async addNameHistory(cid, on, oldN, newN, who) {
    const sb = this.getClient();
    const T = 'company_name_history';
    const by = this.oldCodes !== null ? { recorded_by: who } : {};   // 記録した人の列は 2026-11-25 の SQL で足した（日時は DB が付ける）
    const cur = ((this.detail || {})[T] || []).find(r => String(r.changed_on).slice(0, 10) === on);
    let res, after;
    if (!cur) {
      after = { changed_on: on, old_name: oldN, new_name: newN };
      res = await sb.from(T).insert(Object.assign({ company_id: cid }, after, by));
    } else if (this.sameVal(cur.old_name, newN)) {
      after = null;
      res = await sb.from(T).delete().eq('company_id', cid).eq('changed_on', on);
    } else {
      after = { changed_on: on, old_name: cur.old_name, new_name: newN };
      res = await sb.from(T).update(Object.assign({ new_name: newN }, by)).eq('company_id', cid).eq('changed_on', on);
    }
    if (res.error) return res.error.message;
    const rh = await sb.from('company_history').insert({
      company_id: cid, table_name: T, column_name: `rename_${on}`,
      old_value: cur ? this.rowSummary(T, cur) : null, new_value: after ? this.rowSummary(T, after) : null, changed_by: who,
    });
    return rh.error ? '変更履歴に書けませんでした（' + rh.error.message + '）' : null;
  },

  // ===== 与信の稟議の知らせ・試験の与信（2026-10-30〜31 坂本さん・会社 10487 の件）=====
  // Salesforce で与信の稟議・取引開始申請の状態が変わるたびに（申請中・承認・差し戻し・取り下げ）、sf-intake が credit_notice を上書きする。
  //   審査中（申請中）: 経理が窓で限度額・種類・期限・決裁者を下書きする（Salesforce には配らない）。
  //   承認: 下書きがそろっていれば sf-intake が自動で反映して閉じる。無ければ「承認済み・入力待ち」＝窓の［保存して反映］で反映。
  //   差し戻し: 一覧から外す（下書きは残し、再申請で審査中に戻る）。取り下げ: sf-intake が閉じる。
  //   入れる先は知らせの org で決まる＝本番の Salesforce → 本物の credit_line／dev6・dev7 → 試験の与信 credit_line_test（その org にだけ配る）。
  //   取引開始は「本登録の準備」→ 承認で［登録を承認］が押せる → 本登録になったら自動で閉じる。
  //   ［入れずに済みにする］は置かない（実務上ありえない操作は作らない・10/31）。試験の与信の片付けは管理者の SQL（credit_test_cleanup.sql）。
  // 稟議によらない与信（棚卸など）は今の欄から入れる・直す（保存の帯の「根拠」必須・YS- は断る）。
  CREDIT_GUARD_COLS: ['limit_amount', 'limit_type', 'valid_until', 'approved_on', 'decided_by'],
  CREDIT_TYPES: ['普通', '臨時'],
  notices: null,       // 開いている稟議の知らせ（審査中・承認済み 入力待ち・差し戻し中）。null＝表が無い
  testCredits: null,   // 試験の与信の一覧（company_id・org_id・org_label）。null＝表が無い
  basisDraft: '',

  async loadNotices() {
    try {
      const sb = this.getClient();
      const [n, tc] = await Promise.all([
        sb.from('credit_notice').select('*').is('done_at', null).order('received_at'),
        sb.from('credit_line_test').select('company_id,org_id,org_label'),
      ]);
      this.notices = n.error ? null : (n.data || []);
      this.testCredits = tc.error ? null : (tc.data || []);
    } catch (e) {
      this.notices = null; this.testCredits = null;
    }
  },
  /** 一覧・窓に出す知らせ＝審査中と承認済み（差し戻し中は出さない） */
  noticeActive(n) { return n && !n.done_at && (n.stage === '申請中' || n.stage === '承認' || !n.stage); },
  /** 試験の知らせ（is_prod=false＝dev6・dev7 などの稟議）は「テストのみ」のときだけ、本物の知らせは「テストのみ」以外のときだけ出す（2026-11-28 坂本さん） */
  noticeVisible(n) { return !!n && ((this.stateFilter === 'test') === (n.is_prod === false)); },
  noticeShown(n) { return this.noticeActive(n) && this.noticeVisible(n); },
  noticeFor(cid) { return (this.notices || []).find(n => n.company_id === cid && this.noticeShown(n)) || null; },
  draftReady(n) { return !!(n && n.draft_limit_amount > 0 && n.draft_limit_type && n.draft_valid_until && n.draft_decided_by); },
  /** 状態の札（審査中／承認済み・入力待ち／本登録の番） */
  stageBadge(n) {
    if (n.stage === '申請中') return '<span class="badge b-slate">審査中</span>' + (n.kind !== '取引開始' && this.draftReady(n) ? ' <span class="mf">下書きあり</span>' : '');
    if (n.kind === '取引開始') return '<span class="badge b-amber">承認済み・本登録の番</span>';
    return '<span class="badge b-amber">承認済み・入力待ち</span>';
  },
  noticeBadge(cid) {
    const n = this.noticeFor(cid);
    if (!n) return '';
    return n.stage === '申請中' ? '<span class="badge b-slate" style="margin-left:5px">与信の稟議 審査中</span>'
      : '<span class="badge b-amber" style="margin-left:5px">与信の稟議 承認済み</span>';
  },
  noticeSummary() {
    const n = (this.notices || []).filter(x => this.noticeShown(x)).length;
    if (n && this.stateFilter === 'test') return `<span class="badge b-amber">与信の稟議 ${n}</span>`; // 「テストのみ」では絞り込みに切り替えない（押すと試験の知らせが消えるため）
    return n ? `<button class="btn" id="tmk-notice-filter" title="与信の稟議が届いている会社だけに絞る（もう一度押すと戻す）"><span class="badge b-amber">与信の稟議 ${n}</span></button>` : '';
  },
  orgBadge(label, isProd) {
    return `<span class="badge ${isProd ? 'b-green' : 'b-slate'}">${this.esc(isProd ? (label || '本番') : (label || '試験'))}</span>`;
  },
  noticePanelHtml() {
    const ns = (this.notices || []).filter(x => this.noticeShown(x));
    if (!ns.length) return '';
    const fmt = v => v == null ? '—' : Number(v).toLocaleString();
    const name = n => { const r = (this.rows || []).find(x => x.company_id === n.company_id); return r ? r.official_name : (n.account_name || '（会社を選ぶ）'); };
    const rows = ns.map(n => `<tr><td>${this.orgBadge(n.org_label, n.is_prod)}</td><td>${this.esc(n.kind === '取引開始' ? '取引開始' : '与信')}</td><td>${this.esc(n.application_no)}</td>
      <td><b>${this.esc(name(n))}</b>${n.company_id ? '' : ' <span class="badge b-red">会社が未特定</span>'}</td><td class="mf">${this.esc(n.applicant || '')}</td>
      <td>${this.stageBadge(n)}</td><td class="r">${n.kind === '取引開始' ? '' : '希望 ' + fmt(n.requested_limit)}</td>
      <td><button class="btn btn-sm btn-primary" data-nopen="${n.id}">開く</button></td></tr>`).join('');
    return `<div class="ntc-panel"><h4>届いている与信の稟議 <span class="badge b-amber">${ns.length}</span></h4><table><tbody>${rows}</tbody></table></div>`;
  },

  /** 一覧の［開く］: 会社が分かれば詳細へ（窓が出る）。分からなければ会社を選ぶ窓 */
  async openNotice(id) {
    const n = (this.notices || []).find(x => x.id === id);
    if (!n) return;
    if (n.company_id) { await this.openDetail(n.company_id); return; }
    this.showCompanyPicker(n);
  },
  closeNoticeWindow() {
    const ov = this.el('tmk-ntc-ov');
    if (ov) ov.remove();
  },
  noticeOverlay(inner) {
    this.closeNoticeWindow();
    const root = this.el('tab-torihikisaki') || document.body;
    const ov = document.createElement('div');
    ov.className = 'ov on';
    ov.id = 'tmk-ntc-ov';
    ov.innerHTML = `<div class="dialog" style="max-width:540px">${inner}</div>`;
    root.appendChild(ov);
    ov.querySelectorAll('[data-ntc-close]').forEach(x => { x.onclick = () => this.closeNoticeWindow(); });
    return ov;
  },
  noticeFixHtml(n) {
    const fmt = v => v == null ? '—' : Number(v).toLocaleString();
    return `<div class="ntc-fix">
      <span class="k">Salesforce</span><span>${this.orgBadge(n.org_label, n.is_prod)}</span>
      <span class="k">稟議番号</span><span>${this.esc(n.application_no)}</span>
      <span class="k">状態</span><span>${this.stageBadge(n)}</span>
      <span class="k">申請者</span><span>${this.esc(n.applicant || '—')}</span>
      ${n.stage === '承認' ? `<span class="k">承認日</span><span class="tnum">${this.esc(n.approved_on || '—')}</span>` : ''}
      ${n.kind === '取引開始' ? '' : `<span class="k">希望額（参考）</span><span class="tnum">${fmt(n.requested_limit)}</span>`}
      ${n.project_no ? `<span class="k">案件番号</span><span>${this.esc(n.project_no)}</span>` : ''}
      ${this.detail && this.detail.cc_items !== null && this.detail.cc_items !== undefined ? `<span class="k">反社チェック</span><span>${this.ascStatusInline()}</span>` : ''}
    </div>`;
  },

  /** 会社が引けなかった知らせ: 社名の近い会社から選ぶ（［入れずに済み］は置かない） */
  showCompanyPicker(n) {
    const norm = s => String(s || '').normalize('NFKC').replace(/[\s　]/g, '').replace(/㈱|\(株\)|株式会社/g, '');
    const key = norm(n.account_name);
    const cands = key ? (this.rows || []).filter(r => !r.is_suspended && (norm(r.official_name).includes(key) || key.includes(norm(r.official_name)))).slice(0, 20) : [];
    const ov = this.noticeOverlay(`<div class="dhd"><h3>会社を選んでください</h3><button class="x" data-ntc-close>✕</button></div>
      <div class="dbody">${this.noticeFixHtml(n)}
        <div class="ff"><label>Salesforce の取引先名</label><div class="row"><input value="${this.esc(n.account_name || '')}" disabled></div></div>
        <div class="ff"><label>会社<span class="req">*</span></label><div class="row"><select id="tmk-ntc-pick"><option value="">（選ぶ）</option>
          ${cands.map(r => `<option value="${this.esc(r.company_id)}">${this.esc(r.company_id)} ${this.esc(r.official_name)}</option>`).join('')}</select></div>
          <div class="row" style="margin-top:6px"><input id="tmk-ntc-code" placeholder="候補に無ければ取引先番号（5 桁）"></div></div>
        <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" data-ntc-close>閉じる</button><button class="btn btn-primary" id="tmk-ntc-pickok">この会社で開く</button></div>
      </div>`);
    ov.querySelector('#tmk-ntc-pickok').onclick = async () => {
      const cid = String(ov.querySelector('#tmk-ntc-code').value || '').trim() || ov.querySelector('#tmk-ntc-pick').value;
      const r = (this.rows || []).find(x => x.company_id === cid);
      if (!r) { alert('会社を選ぶか、ある取引先番号を入れてください。'); return; }
      const res = await this.getClient().from('credit_notice').update({ company_id: cid }).eq('id', n.id);
      if (res.error) { alert('結べませんでした: ' + res.error.message); return; }
      n.company_id = cid;
      this.closeNoticeWindow();
      await this.openDetail(cid);
    };
  },

  /** 会社を開いたときの窓（与信＝審査中は下書き・承認済みは保存して反映／取引開始＝本登録の準備・本登録の番） */
  showNoticeWindow(n) {
    if (!n || !this.noticeActive(n)) return;
    const c = this.detail && this.detail.company;
    if (!c || c.company_id !== n.company_id) return;
    const approved = n.stage === '承認' || !n.stage;
    const org = this.esc(n.org_label || n.org_id);
    if (n.kind === '取引開始') {
      const temp = c.registration_stage === 'temp';
      const can = approved && temp;
      const ov = this.noticeOverlay(`<div class="dhd"><h3>取引開始申請（${approved ? '承認済み・本登録の番' : '審査中'}）</h3><button class="x" data-ntc-close>✕</button></div>
        <div class="dbody">${this.noticeFixHtml(n)}
          <div class="mf" style="font-size:12px;margin-bottom:10px">${!approved ? '承認されると登録を承認できます。口座・支払条件はこの間に入れておけます。' : temp ? '登録を承認すると本登録になります。' : 'この会社は本登録済みです。'}</div>
          <div style="display:flex;gap:8px;justify-content:flex-end;align-items:center">
            <button class="btn" data-ntc-close>閉じる</button>
            <button class="btn btn-success" id="tmk-ntc-reg" ${can ? '' : 'disabled style="opacity:.5"'}>✓ 登録を承認</button>
          </div></div>`);
      const reg = ov.querySelector('#tmk-ntc-reg');
      if (reg && can) reg.onclick = async () => { this.closeNoticeWindow(); await this.approveRegistration({ keepPending: true }); };
      return;
    }
    const v = k => this.esc(n['draft_' + k] == null ? '' : String(n['draft_' + k]));
    const ov = this.noticeOverlay(`<div class="dhd"><h3>与信の稟議（${approved ? '承認済み・入力待ち' : '審査中'}）</h3><button class="x" data-ntc-close>✕</button></div>
      <div class="dbody">${this.noticeFixHtml(n)}
        <div class="ff"><label>与信限度額<span class="req">*</span></label><div class="row"><input class="amt" id="tmk-ntc-lim" inputmode="numeric" value="${n.draft_limit_amount ? this.esc(this.amtFmt(n.draft_limit_amount)) : ''}"></div></div>
        <div class="ff"><label>与信種類(普通/臨時)<span class="req">*</span></label><div class="row"><select id="tmk-ntc-type"><option value="">（選ぶ）</option>${this.CREDIT_TYPES.map(x => `<option${n.draft_limit_type === x ? ' selected' : ''}>${x}</option>`).join('')}</select></div></div>
        <div class="ff"><label>与信有効期限(1年)<span class="req">*</span></label><div class="row"><input type="date" id="tmk-ntc-until" value="${v('valid_until')}"></div></div>
        <div class="ff"><label>決裁者<span class="req">*</span></label><div class="row"><input id="tmk-ntc-who" maxlength="40" value="${v('decided_by')}"></div></div>
        <div class="mf" style="font-size:11px;margin-bottom:10px">${approved
          ? (n.is_prod ? '保存すると本物の与信に入ります。' : `保存すると ${org} の試験の与信に入ります。`)
          : `下書きは Salesforce に配りません。承認されたときに${n.is_prod ? '本物の与信' : ` ${org} の試験の与信`}に入ります。`}</div>
        <div style="display:flex;gap:8px;justify-content:flex-end;align-items:center">
          <button class="btn" data-ntc-close>閉じる</button><button class="btn btn-primary" id="tmk-ntc-save">${approved ? '保存して反映' : '下書きを保存'}</button>
        </div></div>`);
    const lim = ov.querySelector('#tmk-ntc-lim');
    lim.onblur = () => { lim.value = this.amtFmt(lim.value); };
    ov.querySelector('#tmk-ntc-save').onclick = () => {
      const vals = { limit_amount: this.amtRaw(lim.value), limit_type: ov.querySelector('#tmk-ntc-type').value,
        valid_until: ov.querySelector('#tmk-ntc-until').value, decided_by: String(ov.querySelector('#tmk-ntc-who').value || '').trim() };
      return approved ? this.saveNoticeCredit(n, vals) : this.saveNoticeDraft(n, vals);
    };
  },
  noticeInputErrors(v) {
    const errs = [];
    if (!(Number(v.limit_amount) > 0)) errs.push('・与信限度額');
    if (!v.limit_type) errs.push('・与信種類');
    if (!v.valid_until) errs.push('・与信有効期限');
    if (!v.decided_by) errs.push('・決裁者');
    return errs;
  },
  draftPatch(v) {
    return { draft_limit_amount: Number(v.limit_amount), draft_limit_type: v.limit_type, draft_valid_until: v.valid_until,
      draft_decided_by: v.decided_by.slice(0, 40), draft_by: this.whoAmI(), draft_at: new Date().toISOString() };
  },

  /** 審査中の下書き（Salesforce には配らない）。保存の直前に承認されていたら、その場で反映する */
  async saveNoticeDraft(n, v) {
    if (this.busy) return;
    const errs = this.noticeInputErrors(v);
    if (errs.length) { alert('入れてください。\n\n' + errs.join('\n')); return; }
    const sb = this.getClient();
    const cur = await sb.from('credit_notice').select('*').eq('id', n.id).maybeSingle();
    const now = (cur && cur.data) || n;
    if (now.done_at) { this.closeNoticeWindow(); alert('この稟議は閉じています（取り下げ、または反映済み）。'); await this.loadNotices(); await this.openDetail(n.company_id, { keepPending: true }); return; }
    if (now.stage === '承認') { Object.assign(n, now); return this.saveNoticeCredit(n, v); }
    this.busy = true;
    const res = await sb.from('credit_notice').update(this.draftPatch(v)).eq('id', n.id);
    this.busy = false;
    if (res.error) { alert('下書きを保存できませんでした: ' + res.error.message); return; }
    this.closeNoticeWindow();
    await this.loadNotices();
    this.toast(`下書きを保存しました（${n.application_no}・承認されたら反映します）`);
    if (this.detail && this.detail.company.company_id === n.company_id) await this.openDetail(n.company_id, { keepPending: true });
  },

  /** 承認済み・入力待ちの窓の［保存して反映］ */
  async saveNoticeCredit(n, v) {
    if (this.busy) return;
    const errs = this.noticeInputErrors(v);
    if (errs.length) { alert('入れてください。\n\n' + errs.join('\n')); return; }
    const sb = this.getClient();
    const cid = n.company_id;
    const who = this.whoAmI();
    const row = { limit_amount: Number(v.limit_amount), limit_type: v.limit_type, valid_until: v.valid_until, approved_on: n.approved_on || null, decided_by: v.decided_by.slice(0, 40) };
    let table;
    this.busy = true;
    try {
      let old;
      if (n.is_prod) {
        table = 'credit_line';
        old = (this.detail.credit_line || [])[0] || null;
        const patch = Object.assign({}, row, { basis: String(n.application_no).slice(0, 60) });
        const res = old ? await sb.from('credit_line').update(patch).eq('company_id', cid) : await sb.from('credit_line').insert(Object.assign({ company_id: cid }, patch));
        if (res.error) throw new Error(res.error.message);
      } else {
        table = 'credit_line_test';
        old = (this.detail.credit_line_test || []).find(r => r.org_id === n.org_id) || null;
        const up = Object.assign({ company_id: cid, org_id: n.org_id, org_label: n.org_label, application_no: n.application_no, notice_id: n.id,
          updated_by: who, updated_at: new Date().toISOString() }, row, old ? {} : { created_by: who });
        const res = await sb.from('credit_line_test').upsert(up, { onConflict: 'company_id,org_id' });
        if (res.error) throw new Error(res.error.message);
      }
      const hist = this.CREDIT_GUARD_COLS.filter(k => String(old ? old[k] ?? '' : '') !== String(row[k] ?? '')).map(k => ({
        company_id: cid, table_name: table, column_name: k, old_value: old && old[k] != null ? String(old[k]) : null,
        new_value: row[k] == null ? null : String(row[k]), changed_by: `${who}(${n.org_label || n.org_id} ${n.application_no})`.slice(0, 40),
      }));
      if (hist.length) await sb.from('company_history').insert(hist); // 履歴の失敗で与信は戻さない
      const done = await sb.from('credit_notice').update(Object.assign(this.draftPatch(v), { applied_at: new Date().toISOString(), applied_to: table,
        done_at: new Date().toISOString(), done_by: who, done_note: n.is_prod ? '本物の与信に反映' : `${n.org_label || n.org_id} の試験の与信に反映` })).eq('id', n.id);
      if (done.error) throw new Error('与信は入れましたが、知らせを閉じられませんでした: ' + done.error.message);
    } catch (e) {
      this.busy = false;
      alert('与信を保存できませんでした。\n\n' + (e.message || e));
      return;
    }
    this.busy = false;
    this.closeNoticeWindow();
    await this.loadNotices();
    this.toast(`保存して反映しました（${n.is_prod ? '本物の与信' : (n.org_label || n.org_id) + ' の試験の与信'}）`);
    if (this.detail && this.detail.company.company_id === cid) await this.openDetail(cid, { keepPending: true });
  },

  /** 本登録になったら、その会社の取引開始の知らせ（承認済み）を閉じる＝［済みにする］は置かない */
  async closeTradeStartNotices(cid) {
    try {
      await this.getClient().from('credit_notice').update({ done_at: new Date().toISOString(), done_by: this.whoAmI(), done_note: '本登録した' })
        .eq('company_id', cid).eq('kind', '取引開始').eq('stage', '承認').is('done_at', null);
      await this.loadNotices();
    } catch (e) { /* 表が無い＝知らせは無い */ }
  },

  /** 与信の段の下: 開いている稟議（審査中・承認済み＝窓を開く／差し戻し中＝1 行）と試験の与信の札 */
  creditExtraHtml(host) {
    if (!host || host.id !== 'tmk-fields' || this.view !== 'detail' || !this.detail) return '';
    const tcs = this.detail.credit_line_test || [];
    const ns = (this.detail.notices || []).filter(n => n.kind !== '取引開始' && this.noticeVisible(n)); // 試験の知らせは「テストのみ」のときだけ（2026-11-28）
    if (!tcs.length && !ns.length) return '';
    const fmt = v => v == null ? '—' : Number(v).toLocaleString();
    const nline = n => {
      const tag = `<span class="badge ${n.stage === '承認' ? 'b-amber' : 'b-slate'}">与信の稟議（${this.esc(n.org_label || n.org_id)}・${this.esc(n.application_no)}）</span>`;
      if (n.stage === '差し戻し') return `<div class="slink"><span class="nm2">${tag} <span class="mf">差し戻し中${this.draftReady(n) ? '・下書きあり' : ''}（再申請で審査中に戻ります）</span></span></div>`;
      return `<div class="slink"><span class="nm2">${tag} ${this.stageBadge(n)}</span><button class="btn btn-sm btn-primary" data-nwin="${n.id}">窓を開く</button></div>`;
    };
    return '<div class="ntc-test">' + ns.map(nline).join('') +
      tcs.map(r => `<div class="slink"><span class="nm2"><span class="badge b-slate">試験の与信（${this.esc(r.org_label || r.org_id)}・${this.esc(r.application_no)}）</span></span>
        <b class="tnum">${fmt(r.limit_amount)}</b><span class="mf">${this.esc(r.limit_type || '')}・期限 ${this.esc(r.valid_until || '—')}</span></div>`).join('') + '</div>';
  },
  wireCreditExtra(host) {
    if (!host) return;
    host.querySelectorAll('[data-nwin]').forEach(b => b.onclick = () => this.showNoticeWindow((this.detail.notices || []).find(n => n.id === +b.dataset.nwin)));
  },
  /** 保存の帯の「根拠」（今の欄で与信の判断の欄を変えたときだけ・試験の会社は出さない） */
  basisInputHtml() {
    if (!this.detail || this.detail.company.is_test) return '';
    const need = Object.keys(this.pending || {}).some(k => {
      const p = this.parsePath(k);
      return p && p.table === 'credit_line' && !p.keyVal && !p.jsonKey && this.CREDIT_GUARD_COLS.includes(p.column);
    });
    if (!need) return '';
    return `<span class="ff" style="margin:0 0 0 10px;display:flex;gap:6px;align-items:center"><label style="margin:0;white-space:nowrap">根拠<span class="req">*</span></label>` +
      `<input id="tmk-basis" style="width:160px" maxlength="60" placeholder="棚卸 2026-11" value="${this.esc(this.basisDraft || '')}"></span>`;
  },

  // ===== グループとグループの与信（2026-11-04・設計: 自動化\SF連携設計\グループと与信_設計_2026-11-02.md・DB: supabase/credit_group.sql）=====
  // 「グループは事実（company.parent_company_id）、グループの与信は決裁（company.credit_holder_id＋別紙の記録 credit_group_listing）」。
  //   与信の取り方＝単体で与信／グループの与信（一括手続先・与信管理規程 KG-10 第20条）／与信不要（第19条）の 3 つ（1 社 1 つ）。
  //   2026-11-25 改定「限度額は会社ごと、グループの限度額は合計」: グループの与信の会社も、限度額・種類・期限・決裁日は自分の与信の行に持つ
  //   （与信管理表は一括の会社ごとに枠を決めている・DB: supabase/credit_group_per_company.sql）。グループの限度額・使用額は、与信先＋その下の一括手続先の合計を画面が出す。
  //   限度額の無い会社（取引の無い親）も与信先にできる。SF には sf-export 2026-11-25.1 が会社ごとの値を送る（CreditStatus__c の式と見積の門は変えない）。
  //   頂点・木・グループの合計は表に持たず、読み込んだ会社の一覧（rows・creditByCid）から毎回計算する（親を付け替えたときの直し忘れを無くす）。
  //   決まり（輪・与信先は上の会社・2 段で借りない・1 社 1 つの取り方）は DB のトリガが守る＝画面は候補を絞って案内するだけ。
  PARENT_SOURCES: ['有価証券報告書', '登記', '帝国データバンク', 'Sansan', '先方の申告', 'その他'],
  rowById(cid) {
    if (!this.rows) return null;
    if (this._rowMapSrc !== this.rows || this._rowMapN !== this.rows.length) {
      this._rowMap = {}; this.rows.forEach(r => { this._rowMap[r.company_id] = r; });
      this._rowMapSrc = this.rows; this._rowMapN = this.rows.length;
    }
    return this._rowMap[cid] || null;
  },
  /** 親をたどった上の会社（近い順）。輪・50 段超で止める */
  ancestorsOf(cid) {
    const out = []; const seen = new Set([cid]);
    let cur = this.rowById(cid);
    while (cur && cur.parent_company_id && !seen.has(cur.parent_company_id) && out.length < 50) {
      seen.add(cur.parent_company_id);
      cur = this.rowById(cur.parent_company_id);
      if (cur) out.push(cur);
    }
    return out;
  },
  rootOf(cid) { const a = this.ancestorsOf(cid); return a.length ? a[a.length - 1].company_id : cid; },
  childrenMap() {
    const m = {};
    (this.rows || []).forEach(r => { if (r.parent_company_id) (m[r.parent_company_id] = m[r.parent_company_id] || []).push(r); });
    return m;
  },
  descendantsOf(cid, cm) {
    cm = cm || this.childrenMap();
    const out = []; const seen = new Set([cid]); const stack = [cid];
    while (stack.length) {
      const x = stack.pop();
      (cm[x] || []).forEach(r => { if (!seen.has(r.company_id)) { seen.add(r.company_id); out.push(r); stack.push(r.company_id); } });
    }
    return out;
  },
  membersOf(holderId) { return holderId ? (this.rows || []).filter(r => r.credit_holder_id === holderId) : []; },
  creditModeOf(c) { return !c ? 'self' : c.credit_exempt ? 'exempt' : c.credit_holder_id ? 'group' : 'self'; },
  /** 与信の行（一覧の読み込み時の写し。詳細で開いている会社は詳細の行＝保存直後も新しい） */
  creditRowOf(cid) {
    if (this.view === 'detail' && this.detail && this.detail.company && this.detail.company.company_id === cid) return (this.detail.credit_line || [])[0] || null;
    return (this.creditByCid || {})[cid] || null;
  },
  /** 限度額が要る会社＝与信限度額の欄（#45）が出る種別（顧客・施主）で、与信不要でも欠番でもない会社 */
  needsLimit(r) {
    if (!r || r.is_suspended || r.credit_exempt) return false;
    const f = this.fieldByNo(45); const names = (f && f.types) || [];
    return names.includes('*') || ((this.typesByCid || {})[r.company_id] || []).some(t => names.includes(TM_META.TYPE_CODES[t]));
  },
  /** 会社の並び（与信先＋一括手続先）の限度額と使用額の合計。欠番の会社の限度額は数えない。
   *  noLimit＝限度額が要るのに入っていない会社・usedParts＝使用額が入っている会社ごとの内訳 */
  groupTotals(ids) {
    let limit = null, used = null; const noLimit = [], usedParts = [];
    ids.forEach(id => {
      const r = this.rowById(id); const x = this.creditRowOf(id);
      if (x && x.used_amount != null) { used = (used || 0) + Number(x.used_amount); usedParts.push({ id, amount: Number(x.used_amount) }); }
      if (r && r.is_suspended) return;
      if (x && x.limit_amount != null) limit = (limit || 0) + Number(x.limit_amount);
      else if (this.needsLimit(r)) noLimit.push(id);
    });
    return { limit, used, noLimit, usedParts };
  },
  /** 与信（2026-11-25 改定）: 限度額・種類・期限・決裁日・使用額は会社ごとの行（グループの与信の会社も自分の行）。
   *  グループ＝与信先＋その下の一括手続先。グループの限度額・使用額はその合計（groupLimit・groupUsed）。どちらでもない会社は自分 1 社の値 */
  effCredit(cid) {
    const c = this.rowById(cid);
    const mode = this.creditModeOf(c);
    const holderId = mode === 'group' ? c.credit_holder_id : null;
    const holder = holderId ? this.rowById(holderId) : null;
    const cr = this.creditRowOf(cid);
    const lim = cr && cr.limit_amount != null ? Number(cr.limit_amount) : null;
    const used = cr && cr.used_amount != null ? Number(cr.used_amount) : null;
    const groupId = holderId || cid;   // グループの与信先（自分が与信先のとき・どちらでもないときは自分）
    const members = this.membersOf(groupId);
    const g = this.groupTotals([groupId].concat(members.map(m => m.company_id)));
    return { mode, holderId, holder, cr, members, used, limit: lim,
      remaining: lim != null ? lim - (used || 0) : null,
      over: lim != null && used != null && used > lim,
      inGroup: !!holderId || members.length > 0, groupId,
      groupLimit: g.limit, groupUsed: g.used, noLimit: g.noLimit,
      groupRemaining: g.limit != null ? g.limit - (g.used || 0) : null,
      groupOver: g.limit != null && g.used != null && g.used > g.limit,
      holderOk: !holderId || this.ancestorsOf(cid).some(a => a.company_id === holderId),   // 与信先が上の会社か（親を付け替えると外れる）
      holderIsMember: !!(holder && holder.credit_holder_id) };
  },
  fmtAmt(v) { return v == null ? '—' : Number(v).toLocaleString(); },
  groupBadge(cid, style) {
    const e = this.effCredit(cid);
    const st = style || 'margin-left:5px';
    if (e.mode === 'group') return `<span class="badge b-slate" style="${st}" title="グループの与信（一括手続先・規程第20条）＝限度額・期限は会社ごと。グループの限度額は与信先と一括手続先の合計">グループの与信${e.holder ? '（与信先 ' + this.esc(e.holder.official_name) + '）' : ''}</span>`;
    if (e.members.length) return `<span class="badge b-slate" style="${st}" title="この会社を与信先にしている一括手続先がある">与信先（一括手続先 ${e.members.length} 社）</span>`;
    return '';
  },
  /** 詳細の「与信」の段の組み替え: 与信の取り方（#50）を段の先頭に・#49（与信不要）は取り方に畳む・
   *  与信不要のときは自分の与信の欄（#45〜#48・#51）を出さない。グループの与信の会社は、単体で与信と同じ欄に会社ごとの限度額を入れる（2026-11-25） */
  detailFields(host, fields, api) {
    if (!host || host.id !== 'tmk-fields' || this.view !== 'detail' || this.isNew || !this.detail) return fields;
    const f50 = fields.find(f => f.no === 50);
    const at = fields.findIndex(f => f.block === '与信');
    if (!f50 || at < 0) return fields;
    let out = fields.filter(f => f.no !== 49 && f.no !== 50);
    const exempt = String(api.get('company.credit_exempt')) === 'true';
    if (exempt) out = out.filter(f => ![45, 46, 47, 48, 51].includes(f.no));
    let j = out.findIndex(f => f.block === '与信');
    if (j < 0) j = Math.min(at, out.length);
    out.splice(j, 0, f50);
    return out;
  },
  /** #50 与信の取り方。radio の値は company.credit_exempt と company.credit_holder_id に写す（確定は今までどおり「💾 保存」） */
  creditModeHtml(f, api) {
    const cid = this.detail.company.company_id;
    const g = p => { const v = api.get(p); return v == null ? '' : String(v).trim(); };
    const exempt = g('company.credit_exempt') === 'true';
    const holderId = g('company.credit_holder_id');
    const mode = exempt ? 'exempt' : (holderId || this._cmodeDraft === 'group') ? 'group' : 'self';
    const anc = this.ancestorsOf(cid);
    const cands = anc.filter(a => !a.credit_holder_id && !a.credit_exempt);   // 与信先の候補＝上の会社のうち、自分がグループの与信でも与信不要でもない会社（限度額の無い会社＝取引の無い親も可・2026-11-25）
    const members = this.membersOf(cid);
    const savedHolder = this.editValOf('company.credit_holder_id');
    const opt = (v, label, sub, on, off) => `<label class="${on ? 'on' : ''}${off ? ' off' : ''}"${off ? ` title="${this.esc(off)}"` : ''}><input type="radio" name="tmk-cmode" value="${v}"${on ? ' checked' : ''}${off ? ' disabled' : ''}><span>${this.esc(label)}${sub ? `<small>${this.esc(sub)}</small>` : ''}</span></label>`;
    const holderOfMsg = members.length ? `この会社は一括手続先 ${members.length} 社の与信先です。先にその会社の与信先を変えてください` : '';
    const groupOff = mode === 'group' ? '' : (holderOfMsg || (!cands.length ? (anc.length ? '上の会社に与信先にできる会社がありません（グループの与信・与信不要の会社は与信先にできません）' : '親会社が入っていません。先に「識別・基本」の親会社を入れてください') : ''));
    let html = '<div class="cmode" id="tmk-cmode">' +
      opt('self', '単体で与信', 'この会社の限度額を入れる（規程第4条・1 社 1 件）', mode === 'self', '') +
      opt('group', 'グループの与信（一括手続先・規程第20条）', '与信先は同じグループの上の会社から選ぶ。限度額はこの会社の欄に入れる', mode === 'group', groupOff) +
      opt('exempt', '与信不要（国・公共など・規程第19条）', '', mode === 'exempt', mode === 'exempt' ? '' : holderOfMsg) +
      '</div>';
    if (mode === 'group') {
      const cur = this.rowById(holderId);
      const sel = `<select data-path="company.credit_holder_id" id="tmk-cholder"><option value=""${holderId ? '' : ' selected'}>（与信先を選ぶ）</option>` +
        cands.map(a => { const cr = this.creditRowOf(a.company_id); return `<option value="${this.esc(a.company_id)}"${a.company_id === holderId ? ' selected' : ''}>${this.esc(a.official_name)}（${this.esc(a.company_id)}）${cr && cr.limit_amount != null ? '・限度額 ' + this.fmtAmt(cr.limit_amount) : '・限度額なし'}</option>`; }).join('') +
        (holderId && !cands.some(a => a.company_id === holderId) ? `<option value="${this.esc(holderId)}" selected>${this.esc(cur ? cur.official_name : holderId)}（現在値・上の会社ではありません）</option>` : '') + '</select>';
      html += `<div class="subs" style="margin-top:8px"><div class="subrow"><span class="sublbl">与信先<span class="req">*</span></span>${sel}</div>${this.listingRowsHtml(api, '別紙に載せた常務会の日')}</div>`;
      if (holderId) html += this.groupCreditBoxHtml(cid, holderId);
    } else {
      if (members.length) html += this.groupCreditBoxHtml(cid, cid);   // 与信先の詳細＝グループの限度額（この会社と一括手続先の合計）と会社ごとの限度額
      if (savedHolder) html += `<div class="subs" style="margin-top:8px">${this.listingRowsHtml(api, '別紙から外した常務会の日')}</div><div class="mf subnote">保存すると与信先（${this.esc((this.rowById(savedHolder) || {}).official_name || savedHolder)}）から外れます</div>`;
    }
    return html;
  },
  listingRowsHtml(api, dateLabel) {
    return `<div class="subrow"><span class="sublbl">${this.esc(dateLabel)}</span>${this.inputByDtype('company.credit_listing_decided_on', 'DATE', api.get('company.credit_listing_decided_on'))}</div>` +
      `<div class="subrow"><span class="sublbl">決裁番号</span>${this.inputByDtype('company.credit_listing_ref', 'VARCHAR(60)', api.get('company.credit_listing_ref'))}</div>`;
  },
  /** 別紙の決裁（常務会の日・決裁番号）は付け外しごとに新しく入れる＝前の決裁の日を次の付け外しの日にしない。保存済みの与信先のままなら保存済みの値に戻す */
  syncListingDraft(api, f50) {
    const now = String(api.get('company.credit_holder_id') || '').trim();
    const same = now === this.editValOf('company.credit_holder_id');
    ['company.credit_listing_decided_on', 'company.credit_listing_ref'].forEach(p => api.set(f50, p, same ? this.editValOf(p) : ''));
  },
  /** グループの与信の読むだけの枠（2026-11-25 改定）: グループの限度額＝与信先と一括手続先の限度額の合計／グループの使用額／一括手続先と会社ごとの限度額。
   *  cid＝開いている会社（与信先の詳細では holderId と同じ）。保存前に選んだ与信先でも出せるよう、開いている会社は一括手続先に数える */
  groupCreditBoxHtml(cid, holderId) {
    const h = this.rowById(holderId); const name = h ? h.official_name : holderId;
    const isHolder = cid === holderId;
    const memberIds = this.membersOf(holderId).map(m => m.company_id).filter(id => id !== cid).concat(isHolder ? [] : [cid]);
    const nameOf = id => (this.rowById(id) || {}).official_name || id;
    const g = this.groupTotals([holderId].concat(memberIds));
    const lim = g.limit, used = g.used;
    const rate = lim && used != null ? Math.min(100, Math.round(used / lim * 100)) : 0;
    const over = lim != null && used != null && used > lim;
    const amt = id => {
      const r = this.rowById(id); const x = this.creditRowOf(id);
      if (r && r.is_suspended) return ' <span class="badge b-red">欠番</span>';
      if (x && x.limit_amount != null) return ` <span class="tnum">${this.fmtAmt(x.limit_amount)}</span>`;
      return this.needsLimit(r) ? ' <span class="mf">限度額なし</span>' : '';
    };
    let html = '<div class="gbox">';
    if (!isHolder && !this.ancestorsOf(cid).some(a => a.company_id === holderId)) html += `<div class="alert warn">与信先（${this.esc(name)}）は、この会社の親会社をたどった先にありません。「識別・基本」の親会社を確かめてください</div>`;
    html += `<div class="grow"><span class="k">グループの限度額</span><span><b class="tnum">${lim != null ? this.fmtAmt(lim) + ' 円' : '—'}</b><span class="mf">（${isHolder ? 'この会社' : '与信先'}と一括手続先の合計）</span>${g.noLimit.length ? ` <span class="badge b-amber" title="${this.esc('限度額が入っていない会社: ' + g.noLimit.map(nameOf).join('、'))}">限度額なし ${g.noLimit.length} 社</span>` : ''}</span></div>` +
      `<div class="grow"><span class="k">グループの使用額</span><span><div class="gbar"><i class="${over ? 'over' : ''}" style="width:${rate}%"></i></div><b class="tnum">${used != null ? this.fmtAmt(used) + ' 円' : '—（未入力）'}</b>${g.usedParts.length ? `<span class="mf">（${g.usedParts.map(p => `${this.esc(nameOf(p.id))} ${this.fmtAmt(p.amount)}`).join(' ＋ ')}）</span>` : ''}${lim != null && used != null ? `　残り <b class="tnum">${this.fmtAmt(lim - used)} 円</b>` : ''}${over ? ' <span class="badge b-red">超過</span>' : ''}</span></div>` +
      // 会社ごとにまとまって折り返す（社名と額・札が行をまたいで離れないように）
      `<div class="grow"><span class="k">一括手続先</span><span>${memberIds.length} 社: ${memberIds.map((id, i) => `<span style="display:inline-block">${(id === cid ? '<b>この会社</b>' : `<a data-gcid="${this.esc(id)}">${this.esc(nameOf(id))}</a>`) + amt(id)}${i < memberIds.length - 1 ? '、' : ''}</span>`).join(' ')}</span></div></div>`;
    return html;
  },
  /** グループの木（頂点から）。cid＝この会社（太字）・rootId を渡すとその頂点から（グループの一覧用） */
  groupTreeHtml(cid, rootId) {
    const root = rootId || this.rootOf(cid); const cm = this.childrenMap();
    if (!rootId && root === cid && !(cm[cid] || []).length) return '';
    const node = (id, depth) => {
      const r = this.rowById(id); if (!r) return '';
      const kids = cm[id] || [];
      const em = this.effCredit(id);
      const tag = em.mode === 'exempt' ? '<span class="badge b-slate">与信不要</span>'
        : em.mode === 'group' ? `<span class="badge b-slate">グループの与信${em.holder ? '（与信先 ' + this.esc(em.holder.official_name) + '）' : ''}</span>`
        : em.members.length ? `<span class="badge b-amber">与信先（一括手続先 ${em.members.length} 社）</span>`
        : em.limit != null ? '<span class="badge b-green">単体で与信</span>' : '<span class="badge b-slate">与信なし</span>';
      const label = id === cid ? `<span class="me">${this.esc(r.official_name)}（この会社）</span>` : `<a data-gcid="${this.esc(id)}">${this.esc(r.official_name)}</a>`;
      // 会社ごとの限度額（2026-11-25）。欠番の会社の額は合計に数えないので出さない。「限度額なし」はグループの与信に関わる会社で、限度額が要るときだけ
      const amt = r.is_suspended ? '' : em.limit != null ? ` <span class="tnum">${this.fmtAmt(em.limit)}</span>`
        : (em.inGroup && this.needsLimit(r)) ? ' <span class="mf">限度額なし</span>' : '';
      return `<li>${label} <span class="mf tnum">${this.esc(id)}</span>${r.is_suspended ? ' <span class="badge b-red">欠番</span>' : ''} ${tag}${amt}${this.creditBadge(id)}` +
        (kids.length && depth < 8 ? `<ul class="gtree">${kids.map(k => node(k.company_id, depth + 1)).join('')}</ul>` : kids.length ? ` <span class="mf">（下に ${kids.length} 社）</span>` : '') + '</li>';
    };
    return `<ul class="gtree" style="padding-left:0">${node(root, 0)}</ul>`;
  },
  /** 会社を社名・取引先番号で探して選ぶ欄（値は hidden の data-path に取引先番号＝既存の pending／保存／出所の仕組みに乗る） */
  cidPickerHtml(path, val, kind) {
    const v = val == null ? '' : String(val);
    const r = v ? this.rowById(v) : null;
    return `<div class="pk" data-picker="${this.esc(kind)}"><input type="hidden" data-path="${this.esc(path)}" value="${this.esc(v)}">` +
      `<input type="text" class="pkq" value="${this.esc(r ? `${r.official_name}（${r.company_id}）` : v)}" placeholder="社名・取引先番号で探す" autocomplete="off">` +
      `<button type="button" class="pkx" title="外す"${v ? '' : ' style="display:none"'}>✕</button><div class="pkl"></div></div>`;
  },
  wireGroupControls(host, fields, api) {
    if (!host) return;
    const cid = this.view === 'detail' && !this.isNew && this.detail ? this.detail.company.company_id : null;
    host.querySelectorAll('.pk[data-picker]').forEach(pk => {
      const hid = pk.querySelector('input[data-path]'); const q = pk.querySelector('.pkq'); const list = pk.querySelector('.pkl'); const x = pk.querySelector('.pkx');
      let items = []; let sel = 0; let itemHits = {};
      // 自分と自分の下の会社は親にできない（輪）。DB のトリガも止めるが、候補から外して案内する
      const exclude = new Set(cid ? [cid].concat(this.descendantsOf(cid).map(r => r.company_id)) : []);
      const show = id => { const r = id ? this.rowById(id) : null; return r ? `${r.official_name}（${r.company_id}）` : (id || ''); };
      const commit = id => { hid.value = id || ''; q.value = show(id); x.style.display = id ? '' : 'none'; list.classList.remove('on'); hid.dispatchEvent(new Event('input', { bubbles: true })); };
      const draw = () => {
        list.innerHTML = items.length ? items.map((r, i) => `<div class="pkr${i === sel ? ' sel' : ''}" data-i="${i}">${this.esc(r.official_name)} <span class="mf tnum">${this.esc(r.company_id)}</span>${r.is_suspended ? ' <span class="badge b-red">欠番</span>' : ''}${this.oldCodeBadge(r.company_id, itemHits)}</div>`).join('') : '<div class="pkr mf">該当なし</div>';
        list.classList.add('on');
        list.querySelectorAll('[data-i]').forEach(el => el.onmousedown = e => { e.preventDefault(); commit(items[+el.dataset.i].company_id); });
      };
      q.addEventListener('input', () => {
        const nq = this.norm(q.value);
        if (!nq) { items = []; list.classList.remove('on'); return; }
        const hits = itemHits = this.codeHits(nq);
        items = this.hitsFirst((this.rows || []).filter(r => !exclude.has(r.company_id) && (hits[r.company_id] || this.norm(r.official_name).includes(nq) || this.norm(r.name_kana).includes(nq) || String(r.company_id).includes(nq))), hits).slice(0, 12);
        sel = 0; draw();
      });
      q.addEventListener('keydown', e => {
        if (!list.classList.contains('on')) return;
        if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); }
        else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
        else if (e.key === 'Enter') { if (items[sel]) commit(items[sel].company_id); e.preventDefault(); }
        else if (e.key === 'Escape') list.classList.remove('on');
      });
      q.addEventListener('blur', () => { setTimeout(() => list.classList.remove('on'), 150); q.value = show(hid.value); });
      x.onclick = () => commit('');
    });
    // 与信の取り方（radio）→ 与信不要の印と与信先に写し、自分の段を描き直す
    const cm = host.querySelector('#tmk-cmode');
    if (cm && cid) {
      const f49 = this.fieldByNo(49), f50 = this.fieldByNo(50);
      cm.querySelectorAll('input[type=radio]').forEach(rb => rb.onchange = () => {
        const v = rb.value;
        const savedEx = this.editValOf('company.credit_exempt');
        api.set(f49, 'company.credit_exempt', v === 'exempt' ? 'true' : (savedEx === 'true' ? 'false' : savedEx));
        this._cmodeDraft = v === 'group' ? 'group' : null;
        if (v !== 'group') api.set(f50, 'company.credit_holder_id', '');
        else if (!String(api.get('company.credit_holder_id') || '').trim()) {
          const cands = this.ancestorsOf(cid).filter(a => !a.credit_holder_id && !a.credit_exempt);
          if (cands.length === 1) api.set(f50, 'company.credit_holder_id', cands[0].company_id);
        }
        this.syncListingDraft(api, f50);
        if (this._fieldsRender) this._fieldsRender();
      });
      const hs = host.querySelector('#tmk-cholder');
      if (hs) hs.addEventListener('change', () => { this.syncListingDraft(api, f50); if (this._fieldsRender) this._fieldsRender(); });   // 与信先を選んだら枠（限度額・使用額）を描き直す
    }
    host.querySelectorAll('[data-gcid]').forEach(a => a.onclick = e => { e.preventDefault(); this.openDetail(a.dataset.gcid); });
  },
  // ----- 一覧「グループ・グループの与信」 -----
  async renderGroupGlobal() {
    const wrap = this.el('tmk-wrap');
    if (!wrap || this.rows === null) return;
    wrap.innerHTML = '<p class="mf" style="padding:12px">読み込み中…</p>';
    this.listing = null; this.listingErr = null;
    try {
      const res = await this.getClient().from('credit_group_listing').select('*').order('created_at', { ascending: false }).limit(300);
      if (res.error) throw new Error(res.error.message);
      this.listing = res.data || [];
    } catch (e) { this.listingErr = String((e && e.message) || e); }
    if (this.view === 'group') this.drawGroup();
  },
  listingLastOf(holderId) {
    const ds = (this.listing || []).filter(r => r.holder_id === holderId && r.action === '載せる' && r.decided_on).map(r => r.decided_on).sort();
    return ds.length ? ds[ds.length - 1] : null;
  },
  drawGroup() {
    const wrap = this.el('tmk-wrap');
    if (!wrap) return;
    const cm = this.childrenMap();
    const roots = (this.rows || []).filter(r => !r.parent_company_id && (cm[r.company_id] || []).length).sort((a, b) => String(a.official_name).localeCompare(String(b.official_name), 'ja'));
    const members = (this.rows || []).filter(r => r.credit_holder_id);
    const holders = [...new Set(members.map(r => r.credit_holder_id))];
    const problems = members.map(r => ({ r, e: this.effCredit(r.company_id) })).filter(x => !x.e.holderOk || x.e.holderIsMember);
    const mm = this.jstToday().slice(5, 7);
    let html = '<div class="sub">行を押すと、木の形で子会社と与信の取り方・会社ごとの限度額が見えます。</div>' +
      ((mm === '12' || mm === '01') ? '<div class="alert warn">別紙『一括手続先一覧』の見直しの時期です（期末 1/31 まで・常務会で社長決裁・規程第20条2）。下の記録と「確認が要る」を見て、別紙を作り直してください</div>' : '') +
      `<div class="tool" style="margin:8px 0;display:flex;gap:14px;align-items:center;font-size:12px"><span>グループ <b>${roots.length}</b></span><span>一括手続先 <b>${members.length}</b> 社</span><span>与信先 <b>${holders.length}</b> 社</span>${problems.length ? `<span class="badge b-red">確認が要る ${problems.length}</span>` : ''}</div>`;
    if (!roots.length) html += '<div class="fcard mf">親会社が入った会社はまだありません。会社の詳細「識別・基本」の「親会社・資本関係」から入れてください。</div>';
    else {
      html += '<div class="tblwrap grp"><table class="tbl"><thead><tr><th>グループ（頂点）</th><th class="n">社数</th><th>与信先</th><th class="n">グループの限度額</th><th class="n">グループの使用額</th><th class="n">残り</th><th>状態</th><th>別紙の最後の決裁</th></tr></thead><tbody>';
      roots.forEach(root => {
        const all = [root].concat(this.descendantsOf(root.company_id, cm));
        const hs = [...new Set(all.filter(r => r.credit_holder_id).map(r => r.credit_holder_id))];
        const open = this._grpOpen === root.company_id;
        const rs = hs.length > 1 ? ` rowspan="${hs.length}"` : '';
        const head = `<td class="nm"${rs}>${open ? '▾' : '▸'} <b>${this.esc(root.official_name)}</b> <span class="mf tnum">${this.esc(root.company_id)}</span></td><td class="n"${rs}>${all.length}</td>`;
        if (!hs.length) {
          html += `<tr class="grow" data-g="${this.esc(root.company_id)}">${head}<td class="mf">—</td><td class="n">—</td><td class="n">—</td><td class="n">—</td><td><span class="badge b-slate">別紙に未掲載</span></td><td>—</td></tr>`;
        } else hs.forEach((hid, i) => {
          // グループの限度額・使用額＝与信先と一括手続先の合計（2026-11-25）。状態は、限度額なし・期限の知らせを会社の数で出す
          const e = this.effCredit(hid); const h = this.rowById(hid);
          const als = [hid].concat(e.members.map(m => m.company_id)).filter(id => !(this.rowById(id) || {}).is_suspended).map(id => this.creditAlert(id)).filter(Boolean);
          const nExpired = als.filter(a => a.days < 0).length, nSoon = als.length - nExpired;
          const bs = [];
          if (!h) bs.push('<span class="badge b-red">与信先が無い</span>');
          if (e.noLimit.length) bs.push(`<span class="badge b-amber" title="${this.esc('限度額が入っていない会社: ' + e.noLimit.map(id => (this.rowById(id) || {}).official_name || id).join('、'))}">限度額なし ${e.noLimit.length} 社</span>`);
          if (nExpired) bs.push(`<span class="badge b-red">与信期限切れ ${nExpired} 社</span>`);
          if (nSoon) bs.push(`<span class="badge b-amber">与信期限 ${this.CREDIT_WARN_DAYS}日以内 ${nSoon} 社</span>`);
          if (e.groupOver) bs.push('<span class="badge b-red">超過</span>');
          const st = bs.length ? bs.join(' ') : e.groupLimit != null ? '<span class="badge b-green">与信済み</span>' : '<span class="badge b-slate">限度額なし</span>';
          const last = this.listingLastOf(hid);
          html += `<tr class="grow" data-g="${this.esc(root.company_id)}">${i === 0 ? head : ''}<td>${this.esc(h ? h.official_name : hid)} <span class="mf tnum">${this.esc(hid)}</span>${h && hid !== root.company_id ? ' <span class="mf">（途中の会社）</span>' : ''}<div class="mf" style="font-size:11px">一括手続先 ${e.members.length} 社</div></td><td class="n">${this.fmtAmt(e.groupLimit)}</td><td class="n">${this.fmtAmt(e.groupUsed)}</td><td class="n">${e.groupLimit != null ? this.fmtAmt(e.groupRemaining) : '—'}</td><td>${st}</td><td>${last ? this.esc(last) : (this.listing ? '<span class="mf">記録なし</span>' : '—')}</td></tr>`;
        });
        if (open) html += `<tr class="gdet"><td colspan="8">${this.groupTreeHtml(null, root.company_id)}</td></tr>`;
      });
      html += '</tbody></table></div>';
    }
    if (problems.length) {
      html += '<div class="fcard" style="margin-top:12px"><h4>確認が要る（経理が直す）</h4>' + problems.map(({ r, e }) => {
        const why = [];
        if (!e.holderOk) why.push('与信先が親会社をたどった先にない（親を付け替えた）');
        if (e.holderIsMember) why.push('与信先自身がグループの与信（2 段で借りている）');
        return `<div class="slink"><span class="nm2"><a data-gcid="${this.esc(r.company_id)}">${this.esc(r.official_name)}</a> <span class="mf tnum">${this.esc(r.company_id)}</span> → 与信先 ${this.esc(e.holder ? e.holder.official_name : e.holderId)}</span><span class="mf">${this.esc(why.join('／'))}</span></div>`;
      }).join('') + '</div>';
    }
    html += '<div class="fcard" style="margin-top:12px"><h4>別紙『一括手続先一覧』の記録（付け外しの履歴・新しい順・300 件まで）</h4>' +
      (this.listingErr
        ? `<div class="alert warn">${/credit_group_listing|does not exist|schema cache/i.test(this.listingErr) ? '別紙の記録の表（credit_group_listing）が未作成です。<code>supabase/credit_group.sql</code> を SQL Editor で実行してください。' : '別紙の記録を読めませんでした: ' + this.esc(this.listingErr)}</div>`
        : !(this.listing || []).length ? '<div class="mf">まだ記録はありません（与信先を付けると自動で残ります）。</div>'
        : '<div class="tblwrap"><table class="tbl"><thead><tr><th>記録日時</th><th>区分</th><th>会社</th><th>与信先</th><th class="n">持株比率</th><th>常務会の日</th><th>決裁番号</th><th>入れた人</th></tr></thead><tbody>' +
          this.listing.map(l => `<tr><td class="tnum">${this.esc(this.jstStamp(l.created_at))}</td><td><span class="badge ${l.action === '載せる' ? 'b-green' : 'b-slate'}">${this.esc(l.action)}</span></td><td><a data-gcid="${this.esc(l.member_id)}">${this.esc((this.rowById(l.member_id) || {}).official_name || l.member_id)}</a></td><td><a data-gcid="${this.esc(l.holder_id)}">${this.esc((this.rowById(l.holder_id) || {}).official_name || l.holder_id)}</a></td><td class="n">${l.ownership_pct != null ? this.esc(String(l.ownership_pct)) + '%' : '—'}</td><td>${this.esc(l.decided_on || '—')}</td><td>${this.esc(l.decision_ref || '—')}</td><td class="mf">${this.esc(l.created_by || '')}</td></tr>`).join('') + '</tbody></table></div>') + '</div>';
    wrap.innerHTML = html;
    wrap.querySelectorAll('tr.grow').forEach(tr => tr.onclick = e => { if (e.target.closest('a')) return; this._grpOpen = this._grpOpen === tr.dataset.g ? null : tr.dataset.g; this.drawGroup(); });
    wrap.querySelectorAll('[data-gcid]').forEach(a => a.onclick = e => { e.preventDefault(); e.stopPropagation(); this.openDetail(a.dataset.gcid); });
  },

  // ===== 取引履歴タブ（基幹からの参照＝未接続の案内＋わかる範囲） =====
  renderTx(b) {
    const c = this.detail.company;
    let html = '<div class="alert info">ℹ 取引実績は基幹（teraServation／Salesforce／Bill One）からの<b>参照</b>です。取引先マスタには保持しません。基幹との参照接続は今後の連携スコープです。</div>';
    // 与信の使用状況＝この会社の限度額と使用額（グループの与信の会社も会社ごと・2026-11-25。グループの合計は「与信」の段の枠と、グループの一覧で見る）
    const e = this.effCredit(c.company_id);
    if (e.limit != null) {
      const lim = e.limit, use = e.used || 0;
      const rate = Math.min(100, Math.round(use / lim * 100)), over = use > lim;
      html += `<div class="fcard" style="margin-bottom:10px"><h4>与信使用状況 ${e.mode === 'group' ? `<span class="badge b-slate">グループの与信（与信先 ${this.esc(e.holder ? e.holder.official_name : e.holderId)}）</span>` : e.members.length ? `<span class="badge b-slate">与信先（一括手続先 ${e.members.length} 社）</span>` : ''} ${over ? '<span class="badge b-red">限度超過</span>' : ''}</h4>
       <div style="height:10px;border-radius:5px;background:var(--muted);overflow:hidden"><div style="height:100%;width:${rate}%;background:${over ? 'var(--accent)' : 'var(--sansan)'}"></div></div>
       <div class="mf tnum" style="font-size:11px;margin-top:4px">限度 ${lim.toLocaleString()} ・ 使用 ${use.toLocaleString()} ・ ${rate}%</div></div>`;
    }
    html += `<div class="fcard"><h4>マスタが持つ取引情報</h4>
      <div class="slink"><span class="nm2">最終取引日</span><b class="tnum">${this.esc(c.last_trade_on || '—')}</b></div>
      <div class="slink"><span class="nm2">取引状況</span><b>${this.esc(c.trade_status || '—')}</b></div>
      <div class="slink"><span class="nm2">取引終了日</span><b class="tnum">${this.esc(c.trade_end_on || '—')}</b></div></div>`;
    b.innerHTML = html;
  },

  // ===== 変更履歴タブ（この会社・実 company_history） =====
  BRANCH_COL_LABEL: { branch_name: '名称', postal_code: '郵便番号', address: '住所', phone: '電話', fax: 'FAX' },
  fieldLabel(table, column) {
    if (column === '(新規作成)') return '(新規作成)';
    let m;
    if (table === 'branch') {
      m = column.match(/^branch_(\d+)(?:\.(\w+))?$/);
      if (m) return `支店${m[1]}` + (m[2] ? `（${this.BRANCH_COL_LABEL[m[2]] || m[2]}）` : '');
      return '支店（' + column + '）';
    }
    if (table === 'system_code' && (m = column.match(/^(\w+)\.code$/)) && this.SYSTEM_LABEL[m[1]]) {
      return this.SYSTEM_LABEL[m[1]] + ' 取引先コード';
    }
    if (table === 'permit_license' && (m = column.match(/^(\w+)\.(\w+)$/)) && this.PERMIT_TYPE_LABEL[m[1]]) {
      return this.PERMIT_TYPE_LABEL[m[1]] + ' ' + (this.PERMIT_COL_LABEL[m[2]] || m[2]);
    }
    if (table === 'company_type' && column === 'type_code') return '種別フラグ';
    if (table === 'company' && column === 'credit_holder_id') return '与信先（グループの与信）';   // メタの #50 の名前は「与信の取り方」＝履歴では何の値か分からない
    if (table === 'company' && column === 'main_type_code') return '種別のメイン';
    if (table === 'company_billing' && (m = column.match(/^(invoice_send_to|order_send_to)\.(\w+)$/))) {
      return (m[1] === 'invoice_send_to' ? '請求書送付先' : '注文書送付先') + '（' + (this.JSONB_KEY_LABEL[m[2]] || m[2]) + '）';
    }
    if (table === 'payment_term' && (m = column.match(/^term#(\d+)$/))) return `支払条件（優先${m[1]}）`;
    if (table === 'company_old_code' && (m = column.match(/^old_(.+)$/))) return `旧コード（${m[1]}）`;
    if (table === 'company_name_history' && (m = column.match(/^rename_(.+)$/))) return `旧社名（${m[1]}）`;
    if (table === 'document' && (m = column.match(/^doc_(\w+)$/))) return `文書（${this.DOC_TYPE_LABEL[m[1]] || m[1]}）`;
    if (table === 'bank_account' && (m = column.match(/^(\w+)#p(\d+)$/)) && this.BANK_LABELS[m[1]]) {
      return `振込先 ${this.BANK_LABELS[m[1]]}（第${m[2]}口座）`;
    }
    const f = TM_META.FIELDS.find(x => x.col === `${table}.${column}`);
    if (f) return f.name;
    if (table === 'bank_account' && this.BANK_LABELS[column]) return '振込先 ' + this.BANK_LABELS[column];
    // 複数欄項目の実列（company.name_kana 等）はメタのcolに一致しない → SUBFIELDS から引く
    for (const no in this.SUBFIELDS) {
      const s = this.SUBFIELDS[no].find(x => x.path === `${table}.${column}`);
      if (s) return `${(this.fieldByNo(+no) || {}).name || ''}（${s.label}）`;
    }
    return `${table}.${column}`;
  },

  histRowsHtml(rows) {
    return '<div class="tl">' + rows.map(r => {
      const isCreate = r.column_name === '(新規作成)';
      const dot = isCreate ? 'create' : (r.approved_by ? 'approve' : 'human');
      const label = this.fieldLabel(r.table_name, r.column_name);
      const diff = isCreate
        ? `<b>${this.esc(r.new_value || '')}</b> を作成`
        : `<b>${this.esc(label)}</b> を <span class="old">${this.esc(r.old_value === null ? '（空）' : r.old_value)}</span> → <b>${this.esc(r.new_value === null ? '（空）' : r.new_value)}</b>`;
      const appr = !isCreate && r.approved_by ? ` <span class="badge b-green">承認: ${this.esc(r.approved_by)}</span>` : '';
      return `<div class="tlrow"><div class="tldot ${dot}"></div><div><b>${this.esc(r.changed_by)}</b> ${diff}${appr}<div class="ts tnum">${this.esc(this.jstStamp(r.changed_at))}</div></div></div>`;
    }).join('') + '</div>';
  },

  renderHistTab(b) {
    const rows = (this.detail.company_history || []);
    if (!rows.length) {
      b.innerHTML = '<div class="fcard mf">この取引先はまだ編集されていません。項目を編集すると「誰が・いつ・何を」が1項目ずつここに記録されます。</div>';
      return;
    }
    b.innerHTML = this.histRowsHtml(rows);
  },

  // ===== 外部APIでの照合・補完（既存社＝会社ごとの API更新チェック） =====
  // 🔴出所ガバナンス: 取得値は「提案」。採用は人が選ぶ。経理が確定させた値をAPIが黙って上書きしないための決めごと。
  //   2026-09-11 坂本さん指示で「空欄だけ」から広げた: 埋まっている項目も一覧の API更新チェックと同じ判定（TM_ENRICH.judge）で突き合わせ、
  //   空欄の補完（既定で選択）／マスタ側の誤り（既定で選択）／不一致・要確認（既定は外す＝人が見て選ぶ）／一致（畳む）／登記記録の閉鎖等（採用不可の警告）を同じ欄に出す。
  async runEnrich() {
    const box = this.el('tmk-enrich-result');
    const btn = this.el('tmk-enrich-run');
    if (!box || !this.detail) return;
    const num = (this.detail.company.corporate_number || '').trim();
    const name = (this.detail.company.official_name || '').trim();
    // 法人番号が要るのは国税庁/gBizINFO/Data Hub。Sansan Open API は会社名で引ける
    if (!/^\d{13}$/.test(num) && !name) {
      box.innerHTML = '<div class="mf" style="font-size:11px">法人番号も社名も無いため照会できません。</div>'; return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '照会中…'; }
    box.innerHTML = '<div class="mf" style="font-size:11px">照会中…</div>';
    try {
      await TM_ENRICH.probe();
      const usable = ['kokuzei', 'gbizinfo', 'sansan', 'sansan_open'].filter(k => TM_ENRICH.available(k))
        // 法人番号が無いときは、それを必要とする取得元を外す
        .filter(k => k === 'sansan_open' ? !!name : /^\d{13}$/.test(num));
      if (!usable.length) {
        box.innerHTML = '<div class="alert warn" style="font-size:11px;margin:0">利用できる取得元がありません。<br>' +
          Object.keys(TM_ENRICH.PROVIDERS).map(k => `・${this.esc(TM_ENRICH.PROVIDERS[k].label)}: ${this.esc(TM_ENRICH.status[k].reason)}`).join('<br>') +
          '</div>';
        return;
      }
      const merged = {};
      const from = {};
      const fromKey = {};
      const rawBy = {};
      const provErr = {};   // 取得元ごとの失敗。片方が止まっていても（2026-09-16 gBizINFO の計画メンテナンス）他の取得元の結果で続ける
      for (const p of usable) {
        let got = null;
        try {
          got = await TM_ENRICH.fetchCompany(p, { corporateNumber: num, soc: this.detail.company.sansan_soc || '', name });
        } catch (e) { provErr[p] = String(e.message || e); continue; }
        if (!got) continue;
        rawBy[p] = got.raw;
        Object.keys(got.values).forEach(no => {
          if (merged[no] === undefined) { merged[no] = got.values[no]; from[no] = TM_ENRICH.PROVIDERS[p].label; fromKey[no] = p; }
        });
      }
      const failed = Object.keys(provErr);
      if (failed.length === usable.length) {
        // 全ての取得元が落ちた＝照会失敗（理由は取得元ごとに）
        throw new Error(failed.map(k => `${TM_ENRICH.PROVIDERS[k].label}: ${provErr[k]}`).join(' ／ '));
      }
      const unreachable = failed.length
        ? `<div class="alert warn" style="font-size:11px;margin:0 0 6px">⚠ ${failed.map(k => `${this.esc(TM_ENRICH.PROVIDERS[k].label)}（${this.esc(provErr[k])}）`).join('・')} は照会できませんでした。` +
          '他の取得元の結果だけで判定しています。復旧後にもう一度押してください。</div>'
        : '';
      // 取得値と現在値の突合（一覧の API更新チェックと同じ判定）。複数列の項目（住所・カナ）は結合した現在値で判定し、反映は列ごとに分ける
      const cur1 = path => { const v = this.rawByPath(path, this.detail); return v === null || v === undefined ? '' : String(v).trim(); };
      const cand = [];   // 反映できる候補（空欄の補完・マスタ側の誤り・不一致）
      const same = [];   // 一致（表示だけ）
      Object.keys(merged).forEach(no => {
        const f = TM_META.FIELDS.find(x => x.no === +no);
        if (!f) return;
        const plan = this.editPlan(f);
        if (!plan) return;
        const apiVal = String(merged[no]).trim();
        if (plan.kind === 'multi' && this.SPLIT_COLS[f.no]) {
          const parts = this.splitValue(f, apiVal);
          if (!parts.length) return;
          const curJoined = f.no === 25
            ? [cur1('company.prefecture'), cur1('company.address_line'), cur1('company.building')].filter(Boolean).join(' ')
            : cur1(`company.${parts[0].col}`);
          const j = TM_ENRICH.judge(f.no, curJoined, apiVal);
          if (j.state === 'same' || j.state === 'sameFuzzy') { same.push({ label: f.name, state: j.state, cur: curJoined }); return; }
          parts.forEach(part => {
            const path = `company.${part.col}`;
            const cur = cur1(path);
            if (this.sameVal(cur || null, part.val)) return;   // この列は同じ
            cand.push({ f, path, label: `${f.name}（${part.label}）`, val: part.val, cur, src: from[no], srcKey: fromKey[no],
              state: cur ? j.state : 'fill', judgeLabel: cur ? j.label : '空欄を補完' });
          });
          return;
        }
        if (plan.kind !== 'single') return;
        const cur = cur1(plan.path);
        const j = TM_ENRICH.judge(f.no, cur, apiVal);
        if (j.state === 'same' || j.state === 'sameFuzzy') { same.push({ label: f.name, state: j.state, cur }); return; }
        cand.push({ f, path: plan.path, label: f.name, val: apiVal, cur, src: from[no], srcKey: fromKey[no], state: j.state, judgeLabel: j.label });
      });
      const order = c => (this.STATE_STYLE[c.state] || { order: 9 }).order;
      cand.sort((a, b) => order(a) - order(b));
      this._enrichCand = cand;
      // 登記記録の閉鎖等（廃業・合併）は値の差異ではなく「この会社は存続しているか」の警告
      const kok = rawBy.kokuzei || null;
      const closed = kok && kok._closeDate
        ? `<div class="alert warn" style="font-size:11px;margin:0 0 6px">⛔ 登記記録の閉鎖等: ${this.esc(kok._closeDate)} ${this.esc(kok._closeCause || '')}` +
          `${kok._successorCorporateNumber ? `（承継先 ${this.esc(kok._successorCorporateNumber)}）` : ''}　廃業・合併の可能性。値を採用する前に取引状況を確認してください。</div>`
        : '';
      const n = st => cand.filter(c => c.state === st).length;
      const nFuzzy = same.filter(x => x.state === 'sameFuzzy').length;
      const sameHtml = same.length
        ? `<details style="margin-top:6px;font-size:11px"><summary class="mf">一致 ${same.length}項目${nFuzzy ? `（うち表記ゆれのみ ${nFuzzy}）` : ''}</summary>` +
          same.map(x => `<div class="mf">⚪ ${this.esc(x.label)}${x.state === 'sameFuzzy' ? '（表記ゆれのみ）' : ''}</div>`).join('') + '</details>'
        : '';
      if (!cand.length) {
        box.innerHTML = unreachable + closed + `<div class="mf" style="font-size:11px">埋められる空欄はありません。不一致もありません（取得できた ${same.length}項目は全て一致）。</div>` + sameHtml;
        return;
      }
      box.innerHTML = unreachable + closed +
        `<div style="font-size:11px;margin-bottom:6px">反映できる候補 <b>${cand.length}件</b>` +
        `（空欄の補完 ${n('fill')}・マスタ側の誤り ${n('masterError')}・<b>不一致・要確認 ${n('mismatch')}</b>）。` +
        '不一致は既定で外してあります。採用すると現在の値が置き換わり「未保存の変更」に入ります（保存で確定・履歴に記録）。</div>' +
        cand.map((c, i) => {
          const st = this.STATE_STYLE[c.state] || { badge: 'b-slate', mark: '' };
          return `<label class="ck" style="font-size:11px;align-items:flex-start"><input type="checkbox" data-enr="${i}" ${c.state === 'mismatch' ? '' : 'checked'}>` +
            `<span>${st.mark} <b>${this.esc(c.label)}</b> <span class="badge ${st.badge}">${this.esc(c.judgeLabel)}</span><br>` +
            `${c.cur ? `<span class="old">${this.esc(this.amtIf(c.f, c.cur))}</span> → ` : ''}<b>${this.esc(this.amtIf(c.f, c.val))}</b> <span class="mf">(${this.esc(c.src)})</span></span></label>`;
        }).join('') +
        '<button class="btn btn-sm btn-primary" id="tmk-enrich-apply" style="margin-top:6px">選んだ項目を反映</button>' + sameHtml;
      this.el('tmk-enrich-apply').onclick = () => this.applyEnrich();
    } catch (e) {
      box.innerHTML = `<div class="alert warn" style="font-size:11px;margin:0">照会に失敗しました: ${this.esc(String(e.message || e))}</div>`;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🔎 APIで照合・補完'; }
    }
  },

  // 候補を未保存の変更（pending）へ入れる。DBへの反映は通常の「💾保存」を通す＝履歴も同じ経路で残る
  applyEnrich() {
    const box = this.el('tmk-enrich-result');
    const picks = [...box.querySelectorAll('[data-enr]:checked')].map(cb => (this._enrichCand || [])[+cb.dataset.enr]).filter(Boolean);
    if (!picks.length) { this.toast('選択された項目がありません'); return; }
    const mis = picks.filter(c => c.state === 'mismatch');
    if (mis.length && !confirm(`🔴 「不一致・要確認」${mis.length}件を含みます。現在の値がAPIの値に置き換わります（保存で確定・履歴に前の値が残ります）。\n\n` +
      mis.map(c => `・${c.label}: ${this.amtIf(c.f, c.cur)} → ${this.amtIf(c.f, c.val)}`).join('\n') + '\n\nよろしいですか？')) return;
    let n = 0;
    picks.forEach(c => {
      this.pending[c.path] = String(c.val);
      this.apiPaths[c.path] = TM_ENRICH.badgeLabel(c.srcKey);   // 保存時に履歴へ「(国税庁API)」等の印＝出所バッジがAPIになる
      delete this.autoPaths[c.path];
      n++;
    });
    this.renderDbody();
    this.refreshAiSide();
    box.innerHTML = `<div class="mf" style="font-size:11px">${n}件を反映しました。内容を確認して「💾 保存」を押してください。</div>`;
    this.toast(`${n}件を未保存の変更に入れました（保存で確定します）`);
  },

  // ===== 支店・枝番管理（branch テーブル実接続） =====
  renderBranches() {
    const box = this.el('tmk-branches');
    if (!box || !this.detail) return;
    const c = this.detail.company;
    const base = +c.company_id;
    let html = `<div class="slink"><span class="nm2"><b>${base}-000</b> 本社</span><span class="badge b-slate">本社</span></div>`;
    (this.detail.branch || []).forEach(br => {
      html += `<div class="slink"><span class="tnum mf" style="width:70px">${base}-${String(br.branch_no).padStart(3, '0')}</span>
        <input class="inp" data-bno="${br.branch_no}" value="${this.esc(br.branch_name || '')}" style="flex:1;padding:3px 7px;font-size:12px;min-width:0">
        <button class="btn btn-sm" data-bdetail="${br.branch_no}" title="住所・電話などの詳細">⚙</button>
        <button class="btn btn-sm" data-bdel="${br.branch_no}" title="削除">✕</button></div>`;
      if (this.branchEdit === br.branch_no) {
        const t = (col, ph, max) => `<input class="inp" data-bd="${col}" value="${this.esc(br[col] || '')}" placeholder="${ph}" maxlength="${max}" style="width:100%;min-width:0;margin-bottom:5px">`;
        html += `<div class="bdetail">
          ${t('postal_code', '郵便番号(7桁・ハイフンなし)', 7)}
          ${t('address', '住所', 300)}
          <div style="display:flex;gap:6px">${t('phone', '電話', 20)}${t('fax', 'FAX', 20)}</div>
          <div style="display:flex;gap:6px"><button class="btn btn-primary btn-sm" data-bdsave="${br.branch_no}">保存</button><button class="btn btn-sm" data-bdcancel>やめる</button></div>
        </div>`;
      }
    });
    box.innerHTML = html;
    box.querySelectorAll('input[data-bno]').forEach(inp => inp.onchange = () => this.renameBranch(+inp.dataset.bno, inp.value));
    box.querySelectorAll('[data-bdel]').forEach(b => b.onclick = () => this.deleteBranch(+b.dataset.bdel));
    box.querySelectorAll('[data-bdetail]').forEach(b => b.onclick = () => {
      const no = +b.dataset.bdetail;
      this.branchEdit = this.branchEdit === no ? null : no;
      this.renderBranches();
    });
    const bs = box.querySelector('[data-bdsave]');
    if (bs) bs.onclick = () => this.saveBranchDetail(+bs.dataset.bdsave);
    const bc = box.querySelector('[data-bdcancel]');
    if (bc) bc.onclick = () => { this.branchEdit = null; this.renderBranches(); };
  },

  // 支店の詳細（住所・電話等）。変更列ごとに履歴を残す（column_name: branch_番号.列）
  async saveBranchDetail(no) {
    if (this.busy || !this.detail) return;
    const box = this.el('tmk-branches');
    const cid = this.detail.company.company_id;
    const br = (this.detail.branch || []).find(b => b.branch_no === no);
    if (!br) return;
    const vals = {};
    box.querySelectorAll('[data-bd]').forEach(el => { vals[el.dataset.bd] = String(el.value).trim() || null; });
    if (vals.postal_code && !/^\d{7}$/.test(vals.postal_code)) { alert('郵便番号は7桁の数字で入力してください（ハイフンなし）。'); return; }
    const changed = ['postal_code', 'address', 'phone', 'fax'].filter(c => !this.sameVal(br[c], vals[c]));
    if (!changed.length) { this.branchEdit = null; this.renderBranches(); return; }
    const sb = this.getClient();
    const patch = {};
    changed.forEach(c => { patch[c] = vals[c]; });
    const res = await sb.from('branch').update(patch).eq('company_id', cid).eq('branch_no', no);
    if (res.error) { alert('支店詳細の保存に失敗しました: ' + res.error.message); return; }
    const rh = await sb.from('company_history').insert(changed.map(c => ({
      company_id: cid, table_name: 'branch', column_name: `branch_${no}.${c}`.slice(0, 40),
      old_value: br[c] === null || br[c] === undefined ? null : String(br[c]),
      new_value: vals[c] === null ? null : String(vals[c]), changed_by: this.whoAmI(),
    })));
    if (rh.error) alert('保存はできましたが履歴の記録に失敗しました: ' + rh.error.message);
    changed.forEach(c => { br[c] = vals[c]; });
    this.branchEdit = null;
    this.renderBranches();
    this.toast('支店の詳細を保存しました');
  },

  async addBranch() {
    if (this.busy || !this.detail) return;
    const cid = this.detail.company.company_id;
    const no = Math.max(0, ...(this.detail.branch || []).map(b => b.branch_no)) + 1;
    const sb = this.getClient();
    const res = await sb.from('branch').insert({ company_id: cid, branch_no: no, branch_name: '新規支店' });
    if (res.error) { alert('支店の追加に失敗しました: ' + res.error.message); return; }
    await sb.from('company_history').insert({
      company_id: cid, table_name: 'branch', column_name: 'branch_' + no,
      old_value: null, new_value: '新規支店', changed_by: this.whoAmI(),
    });
    this.detail.branch.push({ company_id: cid, branch_no: no, branch_name: '新規支店' });
    this.renderBranches();
    this.toast('支店を追加（枝番 ' + String(no).padStart(3, '0') + '）');
  },

  async renameBranch(no, name) {
    if (!this.detail) return;
    const cid = this.detail.company.company_id;
    const br = (this.detail.branch || []).find(b => b.branch_no === no);
    if (!br || br.branch_name === name) return;
    const sb = this.getClient();
    const res = await sb.from('branch').update({ branch_name: name }).eq('company_id', cid).eq('branch_no', no);
    if (res.error) { alert('支店名の変更に失敗しました: ' + res.error.message); return; }
    await sb.from('company_history').insert({
      company_id: cid, table_name: 'branch', column_name: 'branch_' + no,
      old_value: br.branch_name, new_value: name, changed_by: this.whoAmI(),
    });
    br.branch_name = name;
    this.toast('支店名を変更しました');
  },

  async deleteBranch(no) {
    if (!this.detail) return;
    const cid = this.detail.company.company_id;
    const br = (this.detail.branch || []).find(b => b.branch_no === no);
    if (!br || !confirm(`支店「${br.branch_name || ''}」（枝番 ${String(no).padStart(3, '0')}）を削除しますか？\n残りの枝番は振り直されます。`)) return;
    const sb = this.getClient();
    // モックの「振り直し」を再現: 全行消してから連番で入れ直す（支店は少数行なので安全）
    const rest = (this.detail.branch || []).filter(b => b.branch_no !== no)
      .sort((a, b) => a.branch_no - b.branch_no)
      .map((b, i) => ({ company_id: cid, branch_no: i + 1, branch_name: b.branch_name, postal_code: b.postal_code, address: b.address, phone: b.phone, fax: b.fax }));
    const del = await sb.from('branch').delete().eq('company_id', cid);
    if (del.error) { alert('支店の削除に失敗しました: ' + del.error.message); return; }
    if (rest.length) {
      const ins = await sb.from('branch').insert(rest);
      if (ins.error) { alert('枝番の振り直しに失敗しました: ' + ins.error.message + '\nbranch を確認してください。'); return; }
    }
    await sb.from('company_history').insert({
      company_id: cid, table_name: 'branch', column_name: 'branch_' + no,
      old_value: br.branch_name, new_value: null, changed_by: this.whoAmI(),
    });
    this.detail.branch = rest;
    this.renderBranches();
    this.toast('支店を削除（枝番を振り直し）');
  },

  // ===== 行編集カード（支払条件・旧社名・文書）＝1社複数行テーブルの汎用UI =====
  // 口座・支店カードと同じ「カード内で即時保存＋履歴」方式。フォーム側の項目は読み取り表示。
  termSummary(r) {
    if (!r) return null;
    const dayS = v => v === null || v === undefined ? '—' : (v === 31 ? '月末' : `${v}日`);
    return `優先${r.priority || 1}: 締${dayS(r.closing_day)}/支払${dayS(r.payment_day)}/サイト${r.site_months === null || r.site_months === undefined ? '—' : r.site_months + 'ヶ月'}` +
      (r.order_class ? `（${r.order_class}）` : '') + (r.term_code ? ` ${r.term_code}` : '');
  },
  ROW_CARDS: {
    payment_term: {
      pk: ['term_id'],
      cols: [
        { c: 'order_class', l: '発注分類区分', dt: 'VARCHAR(20)', ph: '例: 通常／資材' },
        { c: 'closing_day', l: '締日（月末=31）', dt: 'SMALLINT' },
        { c: 'payment_day', l: '支払日（月末=31）', dt: 'SMALLINT' },
        { c: 'site_months', l: 'サイト（ヶ月）', dt: 'SMALLINT' },
        { c: 'term_code', l: '名称・備考', dt: 'VARCHAR(40)' },
      ],
      addLabel: '＋ 支払条件を追加',
    },
    // 旧コード（2026-11-25）: 入れるのはコードとメモだけ。登録した人・日時は自動。統合で寄せた会社の分は自動で並ぶ（この画面では直せない）
    company_old_code: {
      pk: ['old_code_id'],
      cols: [
        { c: 'code', l: '旧コード', dt: 'VARCHAR(20)', req: true },
        { c: 'memo', l: 'メモ', dt: 'VARCHAR(200)' },
      ],
      addLabel: '＋ 旧コードを追加',
      rowHtml(r) { return `<b class="tnum">${this.esc(r.code)}</b>　${this.esc(r.memo || '')}<div class="mf" style="font-size:10.5px">${this.esc(this.jstStamp(r.created_at).slice(0, 10))} ${this.esc(r.created_by || '')}</div>`; },
      autoRows() {
        return this.mergedOldCodes(this.detail.company.company_id).map(m =>
          `<b class="tnum">${this.esc(m.code)}</b>　統合で寄せた ${this.esc(m.from.company_id)} ${this.esc(m.from.official_name || '')}${m.memo ? '（' + this.esc(m.memo) + '）' : ''}`);
      },
    },
    company_name_history: {
      pk: ['changed_on'],
      cols: [
        { c: 'changed_on', l: '変更日', dt: 'DATE', req: true },
        { c: 'old_name', l: '旧社名', dt: 'VARCHAR(200)', req: true },
        { c: 'new_name', l: '変更後の社名', dt: 'VARCHAR(200)' },
      ],
      addLabel: '＋ 旧社名を追加',
    },
    document: {
      pk: ['document_id'],
      cols: [
        { c: 'doc_type', l: '種類', dt: 'VARCHAR(30)', req: true, options: ['permit', 'contract', 'meishi', 'survey'] },
        { c: 'file_url', l: 'URL（Boxの共有リンク）', dt: 'VARCHAR(500)', req: true },
        { c: 'valid_until', l: '有効期限', dt: 'DATE' },
      ],
      addLabel: '＋ 文書リンクを追加',
    },
  },
  rowSummary(table, r) {
    if (!r) return null;
    if (table === 'payment_term') return this.termSummary(r);
    if (table === 'company_old_code') return `${r.code || ''}${r.memo ? ' ' + r.memo : ''}`;
    if (table === 'company_name_history') return `${r.changed_on || ''} ${r.old_name || ''} → ${r.new_name || '（現社名）'}`;
    if (table === 'document') return `${this.DOC_TYPE_LABEL[r.doc_type] || r.doc_type}: ${r.file_url || ''}${r.valid_until ? `（期限 ${r.valid_until}）` : ''}`;
    return null;
  },
  rowHistCol(table, r) {
    if (table === 'payment_term') return `term#${r.priority || 1}`;
    if (table === 'company_old_code') return `old_${r.code || ''}`.slice(0, 40);
    if (table === 'company_name_history') return `rename_${r.changed_on || ''}`.slice(0, 40);
    if (table === 'document') return `doc_${r.doc_type || ''}`.slice(0, 40);
    return table;
  },
  rowKeyStr(def, r) { return def.pk.map(k => String(r[k])).join('|'); },

  renderRowCards() {
    Object.keys(this.ROW_CARDS).forEach(table => this.renderRowCard(table));
  },
  renderRowCard(table) {
    const box = this.el('tmk-rc-' + table);
    if (!box || !this.detail) return;
    const def = this.ROW_CARDS[table];
    const rows = (this.detail[table] || []).slice();
    const editing = this.rowEdit && this.rowEdit.table === table ? this.rowEdit.id : null;
    let html = '';
    rows.forEach(r => {
      const key = this.rowKeyStr(def, r);
      if (editing === key) { html += this.rowFormHtml(table, def, r); return; }
      const isUrl = table === 'document' && /^https?:\/\//.test(r.file_url || '');
      const body = isUrl
        ? `${this.esc(this.DOC_TYPE_LABEL[r.doc_type] || r.doc_type)}: <a href="${this.esc(r.file_url)}" target="_blank" rel="noopener">${this.esc(r.file_url.length > 42 ? r.file_url.slice(0, 42) + '…' : r.file_url)}</a>${r.valid_until ? `<span class="mf tnum">（期限 ${this.esc(r.valid_until)}）</span>` : ''}`
        : def.rowHtml ? def.rowHtml.call(this, r) : this.esc(this.rowSummary(table, r) || '');
      const tip = table === 'company_name_history' && r.recorded_at ? ` title="記録 ${this.esc(this.jstStamp(r.recorded_at))} ${this.esc(r.recorded_by || '')}"` : '';
      html += `<div class="slink"><span class="nm2" style="font-size:11.5px"${tip}>${body}</span>
        <button class="btn btn-sm" data-rcedit="${this.esc(key)}" title="変更">✎</button>
        <button class="btn btn-sm" data-rcdel="${this.esc(key)}" title="削除">✕</button></div>`;
    });
    const autos = def.autoRows ? def.autoRows.call(this) : [];
    autos.forEach(h => { html += `<div class="slink"><span class="nm2" style="font-size:11.5px">${h}</span><span class="badge b-slate">自動</span></div>`; });
    if (!rows.length && !autos.length && editing !== 'new') html += '<div class="mf" style="font-size:11px;margin-bottom:6px">まだ登録がありません。</div>';
    if (editing === 'new') html += this.rowFormHtml(table, def, null);
    else html += `<button class="btn btn-sm" data-rcadd style="margin-top:4px">${this.esc(def.addLabel)}</button>`;
    box.innerHTML = html;
    box.querySelectorAll('[data-rcedit]').forEach(b => b.onclick = () => { this.rowEdit = { table, id: b.dataset.rcedit }; this.renderRowCard(table); });
    box.querySelectorAll('[data-rcdel]').forEach(b => b.onclick = () => this.deleteRowCard(table, b.dataset.rcdel));
    const add = box.querySelector('[data-rcadd]');
    if (add) add.onclick = () => { this.rowEdit = { table, id: 'new' }; this.renderRowCard(table); };
    const save = box.querySelector('[data-rcsave]');
    if (save) save.onclick = () => this.saveRowCard(table);
    const cancel = box.querySelector('[data-rccancel]');
    if (cancel) cancel.onclick = () => { this.rowEdit = null; this.renderRowCard(table); };
  },
  rowFormHtml(table, def, r) {
    const inp = c => {
      const v = r && r[c.c] !== null && r[c.c] !== undefined ? String(r[c.c]) : '';
      if (c.options) {
        return `<select class="inp" data-rc="${c.c}" style="width:100%;margin-bottom:5px">` +
          `<option value=""${v === '' ? ' selected' : ''}>（選択）</option>` +
          c.options.map(o => `<option value="${this.esc(o)}"${v === o ? ' selected' : ''}>${this.esc(this.DOC_TYPE_LABEL[o] || o)}</option>`).join('') + '</select>';
      }
      const dt = (c.dt || '').toUpperCase();
      if (dt.startsWith('DATE')) return `<input type="date" class="inp" data-rc="${c.c}" value="${this.esc(v.slice(0, 10))}" style="width:100%;margin-bottom:5px">`;
      const m = dt.match(/^(?:VARCHAR|CHAR)\((\d+)\)/);
      return `<input class="inp" data-rc="${c.c}" value="${this.esc(v)}" placeholder="${this.esc(c.ph || '')}" ${m ? `maxlength="${m[1]}"` : ''} style="width:100%;min-width:0;margin-bottom:5px">`;
    };
    return `<div class="rcform">
      ${def.cols.map(c => `<div class="mf" style="font-size:10px">${this.esc(c.l)}${c.req ? ' *' : ''}</div>${inp(c)}`).join('')}
      <div style="display:flex;gap:6px"><button class="btn btn-primary btn-sm" data-rcsave ${this.busy ? 'disabled' : ''}>保存</button><button class="btn btn-sm" data-rccancel>やめる</button></div>
    </div>`;
  },
  async saveRowCard(table) {
    if (this.busy || !this.detail || !this.rowEdit || this.rowEdit.table !== table) return;
    const def = this.ROW_CARDS[table];
    const box = this.el('tmk-rc-' + table);
    const cid = this.detail.company.company_id;
    const isNew = this.rowEdit.id === 'new';
    const cur = isNew ? null : (this.detail[table] || []).find(r => this.rowKeyStr(def, r) === this.rowEdit.id);
    if (!isNew && !cur) return;
    const vals = {};
    const errs = [];
    def.cols.forEach(c => {
      const el = box.querySelector(`[data-rc="${c.c}"]`);
      const raw = el ? String(el.value).trim() : '';
      if (c.req && raw === '') { errs.push(`・${c.l} は必須です`); return; }
      const msg = this.inputErrorDt(c.dt, raw);
      if (msg) { errs.push(`・${c.l}: ${msg}`); return; }
      vals[c.c] = this.normInDt(c.dt, raw);
    });
    if (table === 'payment_term') {
      ['closing_day', 'payment_day'].forEach(c => {
        if (vals[c] !== null && vals[c] !== undefined && (vals[c] < 1 || vals[c] > 31)) errs.push('・締日/支払日は1〜31で入力してください（月末=31）');
      });
    }
    if (table === 'document' && vals.file_url && !/^https?:\/\//.test(vals.file_url)) errs.push('・URLは https:// で始まるBox共有リンクを入れてください');
    if (table === 'company_old_code' && vals.code) {
      vals.code = this.code4(String(vals.code).normalize('NFKC').trim());   // 数字だけの旧コードも、先頭の 0 を外した形にそろえる（DB も同じ・2026-12-09）
      const own = this.codeOwner(vals.code, cur ? cur.old_code_id : null);
      if (own) errs.push(`・${vals.code} は ${own.cid} ${(own.row || {}).official_name || ''} の${own.kind}です` +
        (own.row && own.row.suspend_merged_into ? '（統合で寄せた会社のコードは、寄せた先に自動で並びます）' : ''));
    }
    if (errs.length) { alert('入力を確認してください。\n\n' + [...new Set(errs)].join('\n')); return; }
    const changed = def.cols.map(c => c.c).filter(c => !this.sameVal(cur ? cur[c] : null, vals[c]));
    if (!changed.length) { this.rowEdit = null; this.renderRowCard(table); return; }

    const sb = this.getClient();
    const who = this.whoAmI();
    this.busy = true;
    try {
      let savedRow;
      if (isNew) {
        const row = Object.assign({ company_id: cid }, vals);
        if (table === 'payment_term') row.priority = Math.max(0, ...(this.detail.payment_term || []).map(r => r.priority || 0)) + 1;
        if (table === 'company_old_code') row.created_by = who;
        if (table === 'company_name_history' && this.oldCodes !== null) row.recorded_by = who;   // 記録した人（日時は DB が付ける・2026-11-25）
        const res = await sb.from(table).insert(row).select('*');
        if (res.error) {
          const msg = /duplicate|23505/i.test(res.error.message || '') ? (table === 'company_old_code' ? 'この番号は、すでに旧コードに入っています' : '同じ日付の行が既にあります') : res.error.message;
          throw new Error(msg);
        }
        savedRow = (res.data || [])[0] || row;
        this.detail[table] = (this.detail[table] || []).concat([savedRow]);
      } else {
        let q = sb.from(table).update(table === 'company_name_history' && this.oldCodes !== null ? Object.assign({ recorded_by: who }, vals) : vals);
        def.pk.forEach(k => { q = q.eq(k, cur[k]); });
        const res = await q.eq('company_id', cid);
        if (res.error) throw new Error(res.error.message);
        savedRow = Object.assign({}, cur, vals);
        const i = this.detail[table].indexOf(cur);
        if (i >= 0) this.detail[table][i] = savedRow;
      }
      const rh = await sb.from('company_history').insert({
        company_id: cid, table_name: table, column_name: this.rowHistCol(table, savedRow),
        old_value: cur ? this.rowSummary(table, cur) : null,
        new_value: this.rowSummary(table, savedRow), changed_by: who,
      });
      if (rh.error) alert('保存はできましたが履歴の記録に失敗しました: ' + rh.error.message);
    } catch (e) {
      this.busy = false;
      alert('保存に失敗しました: ' + (e.message || e));
      return;
    }
    this.busy = false;
    this.rowEdit = null;
    this.syncOldCodes(table, cid);
    this.renderRowCard(table);
    if (this.dtab === 'basic') this.renderDbody();   // フォーム側の読み取り表示を更新（未保存の編集は保持される）
    this.refreshAiSide();
    this.toast('保存しました（変更履歴に記録）');
  },
  /** 旧コードのカードで足した・直した・消した分を、一覧の検索の写しへ */
  syncOldCodes(table, cid) {
    if (table === 'company_old_code') this.oldCodes = (this.oldCodes || []).filter(o => o.company_id !== cid).concat(this.detail.company_old_code || []);
  },
  async deleteRowCard(table, key) {
    if (this.busy || !this.detail) return;
    const def = this.ROW_CARDS[table];
    const cid = this.detail.company.company_id;
    const cur = (this.detail[table] || []).find(r => this.rowKeyStr(def, r) === key);
    if (!cur) return;
    if (!confirm(`この行を削除しますか？\n\n${this.rowSummary(table, cur)}\n\n削除も変更履歴に残ります。`)) return;
    const sb = this.getClient();
    this.busy = true;
    try {
      let q = sb.from(table).delete();
      def.pk.forEach(k => { q = q.eq(k, cur[k]); });
      const res = await q.eq('company_id', cid);
      if (res.error) throw new Error(res.error.message);
      const rh = await sb.from('company_history').insert({
        company_id: cid, table_name: table, column_name: this.rowHistCol(table, cur),
        old_value: this.rowSummary(table, cur), new_value: null, changed_by: this.whoAmI(),
      });
      if (rh.error) alert('削除はできましたが履歴の記録に失敗しました: ' + rh.error.message);
    } catch (e) {
      this.busy = false;
      alert('削除に失敗しました: ' + (e.message || e));
      return;
    }
    this.busy = false;
    this.detail[table] = (this.detail[table] || []).filter(r => r !== cur);
    this.syncOldCodes(table, cid);
    this.renderRowCard(table);
    if (this.dtab === 'basic') this.renderDbody();
    this.refreshAiSide();
    this.toast('削除しました（変更履歴に記録）');
  },

  // ===== 振込先口座（承認フロー・段階B確定ロジック。2026-08-26: 複数口座対応 #71） =====
  // 複数口座では履歴の column_name に「#p優先」を付けて口座を区別する（第1口座は従来どおり接尾辞なし）。
  //   BIGSERIAL の account_id は insert 前に決まらないため、優先番号で紐づける。
  bankHistMatch(colName, priority) {
    const s = String(colName || '');
    if ((priority || 1) === 1) return s.indexOf('#') < 0 || /#p1$/.test(s);
    return new RegExp(`#p${priority}$`).test(s);
  },
  lastBankActor(acc) {
    const pr = acc ? (acc.priority || 1) : 1;
    const h = ((this.detail && this.detail.company_history) || []).find(r =>
      r.table_name === 'bank_account' && this.bankHistMatch(r.column_name, pr));
    return h ? h.changed_by : null;
  },
  bankStatus(acc) {
    if (acc.approved_by) return { key: 'approved', label: `✓ 承認済み（${acc.approved_by}）`, cls: 'b-green' };
    if (this.lastBankActor(acc)) return { key: 'pending', label: '⏳ 承認待ち', cls: 'b-amber' };
    return { key: 'migrated', label: '移行データ・未確認', cls: 'b-slate' };
  },

  renderBanks() {
    const box = this.el('tmk-banks');
    if (!box || !this.detail) return;
    const accs = (this.detail.bank_account || []).slice().sort((a, b) => (a.priority || 1) - (b.priority || 1));
    const me = this.whoAmI();
    let html = '';
    accs.forEach(acc => {
      if (String(this.bankEdit) === String(acc.account_id)) { html += this.bankFormHtml(acc); return; }
      const st = this.bankStatus(acc);
      const actor = this.lastBankActor(acc);
      const canApprove = st.key !== 'approved' && actor !== me;
      // 銀行マスタが使えてコードが合うときは「銀行名　支店名（支店コード）」。合わなければ今までどおり入っている銀行名（2026-11-26）
      const bmName = this.bmNameOf(acc);
      const line = this.bankLineParts(acc).map(s => this.esc(s)).join('　');
      html += `<div style="border:1px solid var(--border);border-radius:8px;padding:9px 11px;margin-bottom:8px">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          ${accs.length > 1 ? `<span class="badge b-slate">第${acc.priority || 1}口座</span>` : ''}
          <span class="badge ${st.cls}">${this.esc(st.label)}</span>
          ${bmName && bmName.abolished ? '<span class="badge b-red">廃止の店</span>' : ''}
          ${st.key === 'pending' && actor ? `<span class="mf" style="font-size:10px">申請: ${this.esc(actor)}</span>` : ''}
          <span style="flex:1"></span>
          ${st.key !== 'approved' && canApprove ? `<button class="btn btn-success btn-sm" data-bapprove="${this.esc(String(acc.account_id))}">承認する</button>` : ''}
          ${st.key !== 'approved' && !canApprove ? '<span class="mf" style="font-size:10px" title="申請者本人は承認できません">本人以外の承認待ち</span>' : ''}
          <button class="btn btn-sm" data-bedit="${this.esc(String(acc.account_id))}">変更を申請</button>
        </div>
        <div style="font-weight:600;margin-top:4px">${line || '<span class="mf">—</span>'}</div>
        <div class="mf" style="font-size:11px">${this.esc(acc.account_holder_kana || '')}</div>
        ${acc.approved_at ? `<div class="mf tnum" style="font-size:10px;margin-top:2px">承認日時: ${this.esc(this.jstStamp(acc.approved_at))}</div>` : ''}
      </div>`;
    });
    if (!accs.length) {
      html += this.bankEdit === 'new' ? this.bankFormHtml(null)
        : '<div class="mf" style="font-size:11px">口座は登録されていません。<button class="btn btn-sm" data-bedit="new" style="margin-left:6px">口座を登録</button></div>';
    } else {
      // 複数口座（#71）: 2つ目以降も同じ承認フローで追加できる
      html += this.bankEdit === 'new' ? this.bankFormHtml(null)
        : '<button class="btn btn-sm" data-bedit="new">＋ 別の口座を追加</button>';
    }
    box.innerHTML = html;
    box.querySelectorAll('[data-bedit]').forEach(b => b.onclick = () => { this.bankEdit = b.dataset.bedit; this.renderBanks(); });
    box.querySelectorAll('[data-bapprove]').forEach(b => b.onclick = () => this.approveBank(b.dataset.bapprove));
    const save = box.querySelector('[data-bsave]');
    if (save) save.onclick = () => this.saveBank();
    const cancel = box.querySelector('[data-bcancel]');
    if (cancel) cancel.onclick = () => { this.bankEdit = null; this.renderBanks(); };
    this.bankFormWire(box);   // 銀行マスタが使えるときの、コードの下の名前と「名前から探す」
  },

  // 銀行マスタが使えるとき（2026-11-26）: 銀行名を打つ欄は無く、銀行コード・支店コードが必須。銀行名と支店名は銀行マスタから出る（bankCodeFieldsHtml）
  bankFormHtml(acc) {
    const v = c => acc && acc[c] !== null && acc[c] !== undefined ? String(acc[c]) : '';
    const txt = (c, ph, extra) => `<input class="inp" data-bank="${c}" value="${this.esc(v(c))}" placeholder="${ph}" ${extra || ''} style="width:100%;min-width:0;margin-bottom:6px">`;
    // 選択式（実データの分布で確定）。🔴選択肢に無い既存値は「現在値」として必ず残す
    const sel = (c, ph) => {
      const cur = v(c), opts = this.BANK_CHOICES[c];
      const unknown = cur !== '' && opts.indexOf(cur) < 0;
      return `<select class="inp" data-bank="${c}" style="width:100%;min-width:0;margin-bottom:6px">` +
        `<option value=""${cur === '' ? ' selected' : ''}>${this.esc(ph)}</option>` +
        (unknown ? `<option value="${this.esc(cur)}" selected>${this.esc(cur)}（現在値・選択肢外）</option>` : '') +
        opts.map(o => `<option value="${this.esc(o)}"${cur === o ? ' selected' : ''}>${this.esc(o)}</option>`).join('') + '</select>';
    };
    const kanaLen = [...v('account_holder_kana')].length;
    return `<div style="border:1.5px solid var(--amber);background:var(--amber-bg);border-radius:8px;padding:10px 11px;margin-bottom:8px;font-size:12px">
      <div style="font-weight:800;color:var(--amber);margin-bottom:6px">${acc ? '口座変更の申請' : '口座の登録申請'}</div>
      ${this.bmReady() ? this.bankCodeFieldsHtml(acc) : `${txt('bank_name', '銀行名 *', 'maxlength="100"')}
      <div style="display:flex;gap:6px">${txt('bank_code', '銀行コード(4桁)', 'maxlength="4"')}${txt('branch_code', '支店コード(3桁)', 'maxlength="4"')}</div>`}
      <div style="display:flex;gap:6px">${sel('account_type', '預金種別 *')}${txt('account_number', '口座番号 *', 'maxlength="20"')}</div>
      ${txt('account_holder_kana', '口座名義(カナ) *', 'maxlength="100"')}
      ${kanaLen > 30 ? `<div style="font-size:10px;color:var(--amber);margin-bottom:4px">※名義${kanaLen}字。全銀フォーマットは30字上限（原文は保持されます）</div>` : ''}
      ${sel('payment_method', '支払方法（既定: 振込）')}
      <label style="display:flex;align-items:center;gap:5px;font-size:11px;margin-bottom:8px"><input type="checkbox" data-bank="is_factoring" ${acc && acc.is_factoring ? 'checked' : ''}>ファクタリング</label>
      <div style="display:flex;gap:6px">
        <button class="btn btn-primary btn-sm" data-bsave ${this.busy ? 'disabled' : ''}>${this.busy ? '送信中…' : '申請する'}</button>
        <button class="btn btn-sm" data-bcancel>やめる</button>
      </div>
      <div class="mf" style="font-size:10px;margin-top:6px">保存すると未承認になり、本人以外の承認が必要です</div>
    </div>`;
  },

  async saveBank() {
    if (this.busy || !this.detail) return;
    const box = this.el('tmk-banks');
    const d = this.detail;
    const cid = d.company.company_id;
    const isNewAcc = this.bankEdit === 'new';
    const acc = isNewAcc ? null : (d.bank_account || []).find(a => String(a.account_id) === String(this.bankEdit));
    if (!isNewAcc && !acc) return;

    const vals = {};
    box.querySelectorAll('[data-bank]').forEach(el => {
      const c = el.dataset.bank;
      vals[c] = (el.type === 'checkbox') ? el.checked : (String(el.value).trim() || null);
    });
    const errs = [];
    // 銀行マスタが使えるとき（2026-11-26）: コードは必須で、銀行マスタにある店（廃止でない）であること。銀行名は銀行マスタの名前で入れる
    const useMaster = this.bmReady();
    if (useMaster) {
      if (this._bankChecking) return;
      this._bankChecking = true;
      let chk;
      try {
        vals.bank_code = TorihikisakiBankCsv.halfAlnum(vals.bank_code || '').trim() || null;
        vals.branch_code = TorihikisakiBankCsv.halfAlnum(vals.branch_code || '').trim() || null;
        chk = await this.bmCheckCodes(vals.bank_code, vals.branch_code);
      } finally { this._bankChecking = false; }
      if (chk.error) errs.push('・' + chk.error); else vals.bank_name = chk.bank_name;
    } else if (!vals.bank_name) errs.push('・銀行名は必須です');
    if (!vals.account_type) errs.push('・預金種別は必須です');
    if (!vals.account_number) errs.push('・口座番号は必須です');
    if (!vals.account_holder_kana) errs.push('・口座名義(カナ)は必須です');
    if (!useMaster && vals.bank_code && !/^\d{4}$/.test(vals.bank_code)) errs.push('・銀行コードは4桁の数字です');
    if (!useMaster && vals.branch_code && !/^\d{3}$/.test(vals.branch_code)) errs.push('・支店コードは3桁の数字です（全銀形式）');
    if (vals.account_number && !/^[\dA-Za-z-]{1,20}$/.test(vals.account_number)) errs.push('・口座番号に使えない文字があります');
    if (errs.length) { alert('入力を確認してください。\n\n' + errs.join('\n')); return; }
    if (!vals.payment_method) vals.payment_method = '振込';

    const changes = this.BANK_COLS.filter(c => !this.sameVal(acc ? acc[c] : null, vals[c]))
      .map(c => ({ column: c, oldV: acc ? acc[c] : null, newV: vals[c] }));
    if (!changes.length) { this.bankEdit = null; this.renderBanks(); return; }

    if (!confirm((isNewAcc ? '口座を登録申請します。' : '口座の変更を申請します。') +
      '\n\n' + changes.map(c => `・${this.BANK_LABELS[c.column]}: ${c.oldV === null || c.oldV === '' ? '（空）' : c.oldV} → ${c.newV === null ? '（空）' : c.newV}`).join('\n') +
      '\n\n保存すると未承認の状態になり、本人以外の admin/accounting の承認が必要です。')) return;

    // 複数口座: 新規は次の優先番号。履歴は優先2以降だけ「#p優先」で口座を区別（第1口座は従来形式）
    const priority = isNewAcc
      ? Math.max(0, ...(d.bank_account || []).map(a => a.priority || 1)) + 1
      : (acc.priority || 1);
    const colName = c => priority > 1 ? `${c}#p${priority}` : c;

    const who = this.whoAmI();
    const sb = this.getClient();
    this.busy = true;
    const btn = box.querySelector('[data-bsave]');
    if (btn) { btn.disabled = true; btn.textContent = '送信中…'; }
    try {
      const ins = await sb.from('company_history').insert(changes.map(c => ({
        company_id: cid, table_name: 'bank_account', column_name: colName(c.column),
        old_value: c.oldV === null || c.oldV === undefined ? null : String(c.oldV),
        new_value: c.newV === null ? null : String(c.newV),
        changed_by: who,
      }))).select('history_id');
      if (ins.error) throw new Error('変更履歴の記録に失敗しました: ' + ins.error.message);
      const histIds = (ins.data || []).map(r => r.history_id);

      const patch = {
        bank_name: vals.bank_name, bank_code: vals.bank_code, branch_code: vals.branch_code,
        account_type: vals.account_type, account_number: vals.account_number,
        account_holder_kana: vals.account_holder_kana, payment_method: vals.payment_method,
        is_factoring: !!vals.is_factoring,
        approved_by: null, approved_at: null, updated_at: new Date().toISOString(),
      };
      const res = isNewAcc
        ? await sb.from('bank_account').insert(Object.assign({ company_id: cid, priority }, patch))
        : await sb.from('bank_account').update(patch).eq('account_id', acc.account_id);
      if (res.error) {
        if (histIds.length) await sb.from('company_history').delete().in('history_id', histIds);
        throw new Error('口座の保存に失敗しました: ' + res.error.message);
      }
    } catch (e) {
      this.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = '申請する'; }
      alert(String(e.message || e));
      return;
    }
    this.busy = false;
    this.bankEdit = null;
    this.toast('口座を申請しました（本人以外の承認待ち）');
    await this.openDetail(cid);
  },

  async approveBank(accountId) {
    if (this.busy || !this.detail) return;
    const d = this.detail;
    const cid = d.company.company_id;
    const acc = (d.bank_account || []).find(a => String(a.account_id) === String(accountId));
    if (!acc) return;
    const me = this.whoAmI();
    if (this.lastBankActor(acc) === me) { alert('申請者本人は承認できません。別の admin/accounting に依頼してください。'); return; }
    const line = this.bankLineParts(acc).join('　');
    if (!confirm(`この口座を承認しますか？\n\n${line}\n${acc.account_holder_kana || ''}\n\n承認すると振込先として有効になります。`)) return;
    const sb = this.getClient();
    this.busy = true;
    try {
      const res = await sb.from('bank_account').update({ approved_by: me, approved_at: new Date().toISOString() }).eq('account_id', acc.account_id);
      if (res.error) throw new Error(res.error.message);
      // 履歴側の承認印は「この口座の申請行」だけに付ける（複数口座では #p優先 で区別）
      const pend = await sb.from('company_history').select('history_id,column_name')
        .eq('company_id', cid).eq('table_name', 'bank_account').is('approved_by', null);
      if (pend.error) throw new Error('承認の記録（履歴側）の照会に失敗しました: ' + pend.error.message);
      const ids = (pend.data || []).filter(r => this.bankHistMatch(r.column_name, acc.priority || 1)).map(r => r.history_id);
      if (ids.length) {
        const res2 = await sb.from('company_history').update({ approved_by: me }).in('history_id', ids);
        if (res2.error) throw new Error('承認の記録（履歴側）に失敗しました: ' + res2.error.message);
      }
    } catch (e) {
      this.busy = false;
      alert('承認に失敗しました: ' + (e.message || e));
      return;
    }
    this.busy = false;
    this.toast('口座を承認しました');
    await this.openDetail(cid);
  },

  // temp→full の承認（作成者本人以外。承認までは各システムへ配布しない）
  async approveRegistration(opt) {
    if (!this.detail || this.busy) return;
    const c = this.detail.company;
    const me = this.whoAmI();
    if ((c.created_by || null) === me) { alert('登録した本人は承認できません。別の admin/accounting に依頼してください。'); return; }
    if (!confirm(`「${c.official_name}」の登録を承認しますか？\n\n承認すると正式登録（配布可能）になります。`)) return;
    const sb = this.getClient();
    const res = await sb.from('company').update({
      registration_stage: 'full', updated_at: new Date().toISOString(), updated_by: me,
    }).eq('company_id', c.company_id);
    if (res.error) { alert('承認に失敗しました: ' + res.error.message); return; }
    const rh = await sb.from('company_history').insert({
      company_id: c.company_id, table_name: 'company', column_name: 'registration_stage',
      old_value: 'temp', new_value: 'full', changed_by: me, approved_by: me,
    });
    if (rh.error) alert('承認は完了しましたが履歴の記録に失敗しました: ' + rh.error.message);
    const row = (this.rows || []).find(r => r.company_id === c.company_id);
    if (row) row.registration_stage = 'full';
    await this.closeTradeStartNotices(c.company_id); // 取引開始の知らせ（承認済み）は本登録で閉じる（2026-10-31）
    this.toast('登録を承認しました');
    await this.openDetail(c.company_id, opt);
  },

  // ===== API更新チェック =====
  // 🔴登記は変わり続ける（本店移転・商号変更・代表者交代）。一度埋めて終わりではなく、
  //   定期的に外部APIと突き合わせて「マスタの値が古くなっていないか」を見張る画面。
  //   取得値は提案。**採用は人が選ぶ**（保存は通常の経路＝1項目ずつ変更履歴に残る）。
  apiChk: null,   // { rows: [...], running: false, done: 0, total: 0, stat: {} }

  async renderApiCheck() {
    const wrap = this.el('tmk-wrap');
    if (!wrap || this.rows === null) return;
    this.el('tmk-title').textContent = 'API更新チェック';
    await TM_ENRICH.probe();
    const onK = TM_ENRICH.available('kokuzei'), onG = TM_ENRICH.available('gbizinfo');
    const on = onK || onG;
    const provs = [onK ? '国税庁 法人番号Web-API' : '', onG ? 'gBizINFO' : ''].filter(Boolean).join('・');
    const targets = (this.rows || []).filter(r => !r.is_suspended && r.corporate_number);
    const noAddr = targets.filter(r => !r.address_line).length;

    wrap.innerHTML =
      `<div class="sub">登記情報（${this.esc(provs || '国税庁・gBizINFO')}）と取引先マスタを突き合わせ、<b>空欄の補完</b>と<b>古くなった値</b>を洗い出します。` +
      '本店移転・商号変更・代表者交代があれば、マスタの値は登記と食い違います。' +
      '<b>取得値は提案です。採用するかは確認のうえ選んでください。</b></div>' +
      (on ? '' : `<div class="alert warn">国税庁・gBizINFO とも未接続です（${this.esc(TM_ENRICH.status.kokuzei.reason)}／${this.esc(TM_ENRICH.status.gbizinfo.reason)}）。接続すると実行できます。</div>`) +
      '<div class="fcard" style="margin-bottom:12px">' +
        '<h4>チェックの対象</h4>' +
        `<div class="mf" style="font-size:11.5px;margin-bottom:8px">法人番号がある有効社 <b>${targets.length.toLocaleString()}社</b>が対象です` +
        `（うち<b>本社住所が空 ${noAddr}社</b>）。照会は1社あたり約${(0.4 * ((onK ? 1 : 0) + (onG ? 1 : 0)) || 0.4).toFixed(1)}秒かかります（取得元: ${this.esc(provs || '未接続')}）。</div>` +
        '<div class="tool" style="margin-bottom:0">' +
          '<select class="inp" id="tmk-chk-scope">' +
            `<option value="empty">空欄がある社のみ（推奨）</option>` +
            '<option value="all">すべての社</option>' +
          '</select>' +
          '<select class="inp" id="tmk-chk-limit">' +
            '<option value="20">20社ずつ</option>' +
            '<option value="50" selected>50社ずつ</option>' +
            '<option value="100">100社ずつ</option>' +
          '</select>' +
          `<button class="btn btn-primary" id="tmk-chk-run" ${on ? '' : 'disabled'}>🔄 チェックを実行</button>` +
          '<span class="mf" id="tmk-chk-prog" style="font-size:11.5px"></span>' +
        '</div>' +
      '</div>' +
      '<div id="tmk-chk-result"></div>';

    this.el('tmk-chk-run').onclick = () => this.runApiCheck();
    if (this.apiChk && this.apiChk.rows) this.renderApiCheckResult();
  },

  // opts.retry=true: 取得元の不通で「照会失敗」または片方の取得元だけで判定した社を、もう一度照会する（復旧後に結果欄のボタンから）
  async runApiCheck(opts = {}) {
    if (this._chkBusy) { this.toast('照会中です。完了までお待ちください'); return; }
    const scope = this.el('tmk-chk-scope').value;
    const limit = +this.el('tmk-chk-limit').value;
    const btn = this.el('tmk-chk-run');
    const prog = this.el('tmk-chk-prog');
    this.apiChk = this.apiChk || { rows: [], stat: {} };
    const out = this.apiChk.rows;
    let targets = (this.rows || []).filter(r => !r.is_suspended && r.corporate_number);
    if (opts.retry) {
      const ids = new Set(out.filter(x => x.error || x.provErr).map(x => x.company_id));
      targets = targets.filter(r => ids.has(r.company_id));
      if (!targets.length) { this.toast('再チェックする社はありません'); return; }
    } else {
      if (scope === 'empty') {
        targets = targets.filter(r => !r.address_line || !r.postal_code || !r.name_kana || !r.representative_name);
      }
      // 既にチェック済みの社は後回しにして、未チェックから進める
      const doneIds = new Set(out.map(r => r.company_id));
      targets = targets.filter(r => !doneIds.has(r.company_id)).slice(0, limit);
      if (!targets.length) { this.toast('対象がありません（この条件は確認済みです）'); return; }
    }

    // 同じ社の前回の結果（照会失敗・片方だけで判定）は差し替える＝累計の社数は増やさない
    const put = rec => { const k = out.findIndex(x => x.company_id === rec.company_id); if (k >= 0) out.splice(k, 1, rec); else out.push(rec); };
    this._chkBusy = true;
    btn.disabled = true;
    try {
      for (let i = 0; i < targets.length; i++) {
        const r = targets[i];
        prog.textContent = `照会中… ${i + 1} / ${targets.length}社`;
        try {
          // 国税庁（登記の正本・毎日更新）を先に、gBizINFO（代表者・資本金など）を後に。同じ項目は先に来た値を採る
          // 🔴取得元ごとに受け止める: 片方が止まっていても（2026-09-16 gBizINFO の計画メンテナンスで全社が「照会失敗」になった）、
          //   もう片方の結果で判定を続け、落ちた取得元は provErr に残して結果欄で知らせる
          const parts = [];
          const provErr = {};
          for (const p of ['kokuzei', 'gbizinfo']) {
            if (!TM_ENRICH.available(p)) continue;
            try {
              const got = await TM_ENRICH.fetchCompany(p, { corporateNumber: r.corporate_number });
              if (got) parts.push({ provider: p, raw: got.raw });
            } catch (e) { provErr[p] = String(e.message || e); }
          }
          const failed = Object.keys(provErr);
          if (!parts.length && failed.length) {
            // 全ての取得元が落ちた＝この社は照会失敗（理由は取得元ごとに残す）
            put({ company_id: r.company_id, name: r.official_name, diffs: [],
              error: failed.map(k => `${TM_ENRICH.badgeLabel(k)}: ${provErr[k]}`).join(' ／ ') });
          } else if (!parts.length) {
            put({ company_id: r.company_id, name: r.official_name, notfound: true, diffs: [] });
          } else {
            const rec = TM_ENRICH.mergeDiffRecords(parts);
            const diffs = TM_ENRICH.diffCompany(r, rec);
            // 登記記録の閉鎖等（廃業・合併）は値の差異ではなく「この会社は存続しているか」の警告（採用はできない）
            if (rec._closeDate) diffs.unshift({ no: 58, label: '登記記録の閉鎖等', col: null, current: '有効',
              api: `${rec._closeDate} ${rec._closeCause || ''}${rec._successorCorporateNumber ? '（承継先 ' + rec._successorCorporateNumber + '）' : ''}`.trim(),
              state: 'closed', judgeLabel: '閉鎖・合併（要確認）', adopt: false, src: '国税庁API' });
            put({ company_id: r.company_id, name: r.official_name, diffs, provErr: failed.length ? provErr : undefined });
          }
        } catch (e) {
          put({ company_id: r.company_id, name: r.official_name, error: String(e.message || e), diffs: [] });
        }
        await new Promise(res => setTimeout(res, 350));   // 外部APIへの集中を避ける
      }
    } finally {
      this._chkBusy = false;
      btn.disabled = false;
    }
    prog.textContent = `完了（累計 ${out.length}社）`;
    this.renderApiCheckResult();
  },

  STATE_STYLE: {
    closed: { badge: 'b-red', mark: '⛔', order: 0 },
    fill: { badge: 'b-green', mark: '🟢', order: 1 },
    masterError: { badge: 'b-amber', mark: '🟠', order: 2 },
    mismatch: { badge: 'b-red', mark: '🔴', order: 3 },
    sameFuzzy: { badge: 'b-slate', mark: '⚪', order: 4 },
    same: { badge: 'b-slate', mark: '⚪', order: 5 },
  },

  renderApiCheckResult() {
    const box = this.el('tmk-chk-result');
    if (!box || !this.apiChk) return;
    const all = [];
    this.apiChk.rows.forEach(r => (r.diffs || []).forEach(d => all.push(Object.assign({ cid: r.company_id, name: r.name }, d))));
    const stat = {};
    all.forEach(d => { stat[d.state] = (stat[d.state] || 0) + 1; });
    const notfound = this.apiChk.rows.filter(r => r.notfound).length;
    const errors = this.apiChk.rows.filter(r => r.error).length;
    // 取得元の不通（gBizINFO の計画メンテナンス等）を件数だけで終わらせない: 失敗の理由は重複を畳んで先頭3件、
    // 片方の取得元だけで判定した社は取得元ごとに数えて出す。どちらも「不通だった社を再チェック」で復旧後にやり直せる
    const reasons = [...new Set(this.apiChk.rows.filter(r => r.error).map(r => r.error))].slice(0, 3);
    const partial = {};
    this.apiChk.rows.forEach(r => Object.keys(r.provErr || {}).forEach(k => { partial[k] = (partial[k] || 0) + 1; }));
    const partialKeys = Object.keys(partial);
    const wireRetry = () => { const rb = this.el('tmk-chk-retry'); if (rb) rb.onclick = () => this.runApiCheck({ retry: true }); };

    // 対応が要るものだけ上に出す（一致は畳む）
    const actionable = all.filter(d => d.state === 'fill' || d.state === 'masterError' || d.state === 'mismatch' || d.state === 'closed')
      .sort((a, b) => this.STATE_STYLE[a.state].order - this.STATE_STYLE[b.state].order);

    const summary =
      '<div class="fcard" style="margin-bottom:12px"><h4>結果</h4>' +
      `<div style="font-size:12px">照会 <b>${this.apiChk.rows.length.toLocaleString()}社</b>` +
      (notfound ? ` ／ 登記情報に該当なし ${notfound}社` : '') +
      (errors ? ` ／ <span style="color:var(--accent)">照会失敗 ${errors}社</span>` : '') + '</div>' +
      (reasons.length || partialKeys.length
        ? '<div class="mf" style="margin-top:6px;font-size:11px;line-height:1.7">' +
          (reasons.length ? `照会失敗の理由: ${reasons.map(s => this.esc(s)).join('<br>')}<br>` : '') +
          (partialKeys.length ? `⚠ 取得元の不通: ${partialKeys.map(k => `${this.esc(TM_ENRICH.badgeLabel(k))} ${partial[k]}社`).join('・')}（他の取得元の結果だけで判定しています）<br>` : '') +
          '<button type="button" class="btn btn-sm" id="tmk-chk-retry" style="margin-top:4px">不通だった社を再チェック</button>' +
          '</div>'
        : '') +
      '<div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:8px;font-size:12px">' +
        (stat.closed ? `<span>⛔ 閉鎖・合併 <b>${stat.closed}</b></span>` : '') +
        `<span>🟢 空欄を補完 <b>${stat.fill || 0}</b></span>` +
        `<span>🟠 マスタ側の誤り <b>${stat.masterError || 0}</b></span>` +
        `<span>🔴 不一致・要確認 <b>${stat.mismatch || 0}</b></span>` +
        `<span class="mf">⚪ 一致 ${(stat.same || 0) + (stat.sameFuzzy || 0)}（対応不要）</span>` +
      '</div></div>';

    if (!actionable.length) {
      box.innerHTML = summary + '<div class="fcard mf">対応が必要な差異はありませんでした。</div>';
      wireRetry();
      return;
    }

    const rows = actionable.map((d, i) => {
      const st = this.STATE_STYLE[d.state];
      return `<tr>` +
        `<td style="text-align:center"><input type="checkbox" data-chk="${i}" ${d.adopt ? 'checked' : ''} ${d.state === 'closed' ? 'disabled' : ''}></td>` +
        `<td><span class="badge ${st.badge}">${st.mark} ${this.esc(d.judgeLabel)}</span></td>` +
        `<td class="nm">${this.esc(d.name)}</td>` +
        `<td>${this.esc(d.label)}</td>` +
        `<td class="mf" style="max-width:230px;white-space:normal">${this.esc(d.current || '(空欄)')}</td>` +
        `<td style="max-width:230px;white-space:normal"><b>${this.esc(d.api)}</b>${d.src ? ` <span class="mf">(${this.esc(d.src)})</span>` : ''}</td></tr>`;
    }).join('');

    this._chkActionable = actionable;
    box.innerHTML = summary +
      '<div class="tool">' +
        '<button class="btn btn-sm" id="tmk-chk-all">すべて選択</button>' +
        '<button class="btn btn-sm" id="tmk-chk-none">すべて解除</button>' +
        '<button class="btn btn-sm" id="tmk-chk-safe">🟢と🟠だけ選択</button>' +
        '<span class="count" id="tmk-chk-count"></span>' +
      '</div>' +
      '<div class="tblwrap"><table class="tbl"><thead><tr>' +
      ['採用', '判定', '取引先名', '項目', 'マスタの現在値', '取得値（出所）']
        .map(h => `<th>${h}</th>`).join('') +
      `</tr></thead><tbody>${rows}</tbody></table></div>` +
      '<div class="savebar" style="margin-top:14px">' +
        '<span>選んだ差異をマスタに反映します。<b>1項目ずつ変更履歴に記録</b>されます</span>' +
        '<span style="flex:1"></span>' +
        '<button class="btn btn-primary" id="tmk-chk-apply">💾 選んだ内容を反映</button>' +
      '</div>';

    const upd = () => {
      const n = box.querySelectorAll('[data-chk]:checked').length;
      this.el('tmk-chk-count').textContent = `${n}件を選択中`;
    };
    box.querySelectorAll('[data-chk]').forEach(cb => cb.addEventListener('change', upd));
    this.el('tmk-chk-all').onclick = () => { box.querySelectorAll('[data-chk]').forEach(c => c.checked = true); upd(); };
    this.el('tmk-chk-none').onclick = () => { box.querySelectorAll('[data-chk]').forEach(c => c.checked = false); upd(); };
    this.el('tmk-chk-safe').onclick = () => {
      box.querySelectorAll('[data-chk]').forEach(c => {
        const d = actionable[+c.dataset.chk];
        c.checked = d.state === 'fill' || d.state === 'masterError';
      });
      upd();
    };
    this.el('tmk-chk-apply').onclick = () => this.applyApiCheck();
    upd();
    wireRetry();
  },

  // 選択された差異をマスタへ反映（CSV取込と同じ経路＝履歴に残る）
  async applyApiCheck() {
    const box = this.el('tmk-chk-result');
    const picks = [...box.querySelectorAll('[data-chk]:checked')].map(c => this._chkActionable[+c.dataset.chk]).filter(d => d && d.state !== 'closed');
    if (!picks.length) { this.toast('採用する項目が選ばれていません'); return; }
    const mismatch = picks.filter(d => d.state === 'mismatch').length;
    if (!confirm(`${picks.length}件をマスタに反映します。` +
      (mismatch ? `\n\n🔴 うち${mismatch}件は「不一致・要確認」です。現在の値が上書きされます。` : '') +
      '\n\n1項目ずつ変更履歴に記録されます。よろしいですか？')) return;

    // 複数列にまたがる項目（本社住所・社名カナ）は分解して当てる
    const changes = [];
    picks.forEach(d => {
      const f = TM_META.FIELDS.find(x => x.no === d.no);
      const row = (this.rows || []).find(r => r.company_id === d.cid);
      if (!f || !row) return;
      if (this.SPLIT_COLS[d.no]) {
        this.splitValue(f, d.api).forEach(part => {
          if (this.sameVal(row[part.col], part.val)) return;
          changes.push({
            cid: d.cid, name: d.name,
            f: { no: d.no, name: `${f.name}（${part.label}）`, col: `company.${part.col}`, dtype: part.dtype },
            oldV: row[part.col], newV: part.val, src: d.src,
          });
        });
      } else {
        const newV = this.normIn(f, d.api);
        if (this.sameVal(row[d.col], newV)) return;
        changes.push({ cid: d.cid, name: d.name, f, oldV: row[d.col], newV, src: d.src });
      }
    });
    if (!changes.length) { this.toast('反映する変更がありません'); return; }
    // CSV取込と同じ適用経路を通す（履歴の書き方・エラー処理を1本にする）。
    // 出所は差異ごとの取得元（国税庁API／gBizINFO API）＝履歴に「(国税庁API)」等が残り、画面のバッジがAPIになる
    this.showCsvPreview(changes, [], 'gBizINFO');
  },

  // ===== システム連携（グローバル） =====
  // 表示は「自動で繋がっているか」ではなく「マスタがコードを持っているか＋登録方法」で表す（2026-08-26訂正）。
  renderSysGlobal() {
    const wrap = this.el('tmk-wrap');
    if (!wrap || this.rows === null) return;
    const withSys = {};
    Object.values(this.codesByCid).forEach(codes => Object.keys(codes).forEach(s => withSys[s] = (withSys[s] || 0) + 1));
    const sansanN = this.rows.filter(r => r.sansan_soc).length;
    const rows = [
      { name: 'Sansan（名刺）', cnt: sansanN, method: '名刺→自動取得（未接続）',
        st: sansanN > 0 ? { badge: '取得あり', cls: 'b-sansan' } : { badge: '未接続', cls: 'b-slate' },
        note: 'SOCでの突合は接続後。名刺の無い取引先は経理の手入力に依存' },
      ...this.SYSLINK.map(s => {
        const cnt = withSys[s.sys] || 0;
        const st = this.sysState(s.sys, s.mode, cnt);
        const method = s.mode === 'api' ? 'ハブ→API配信（sf-export・外部ID upsert）' : (cnt > 0 ? '人が手で転記' : '—');
        return { name: s.name, cnt, method, st, note: st.note, key: s.key };
      }),
    ];
    const active = (this.rows || []).filter(r => !r.is_suspended).length;
    wrap.innerHTML = `<div class="sub">各システムとのつながりの全体像。<b>Salesforce dev6（検証用サンドボックス）へは API で配信しています</b>（ハブが正本・一方向）。
      本番 Salesforce と他のシステムは未接続で、teraServation と勘定奉行(オンプレ)は<b>同じ取引先コード</b>をマスタが保持していますが、各システムへの登録は<b>人が手で転記</b>しています。
      「コード保有社数」は「マスタがコードを持っているか」の実測です。</div>
     <div class="alert warn">⚠ 「コードを持っている」＝「自動で同期している」ではありません（API配信の行を除く）。値の二重入力・転記漏れは現状の運用リスクとして残ります。</div>
     <div class="tblwrap"><table class="tbl"><thead><tr><th>システム</th><th>状態</th><th>登録方法</th><th>コード保有社数</th><th>備考</th></tr></thead><tbody>` +
      rows.map(r => `<tr style="cursor:default"><td style="font-weight:600">${this.esc(r.name)}</td>` +
        `<td><span class="badge ${r.st.cls}">${this.esc(r.st.badge)}</span></td>` +
        `<td class="mf">${this.esc(r.method)}</td>` +
        `<td class="num">${r.key === 'sf_dev6' ? `配信対象 ${active.toLocaleString()}社` : r.cnt.toLocaleString()}</td>` +
        `<td class="mf">${this.esc(r.note)}</td></tr>`).join('') +
      '</tbody></table></div>' +
      '<div class="fcard" style="margin-top:12px"><h3 style="margin:0 0 6px">接続の記録：Salesforce dev6（検証用サンドボックス）</h3>' +
      '<div id="tmk-sys-record">読み込み中…</div></div>';
    this.loadSysStatus();
  },

  // ===== 連携ログ（integration_log）＝接続の記録・最終配信・会社ごとの最終配信の共通データ源 =====
  async ilogFetch(limit, filter) {
    const sb = Sync.getSupabase();   // audit_logs と同じくアプリ本体のログイン済みクライアントで読む（取引先マスタ用クライアントは匿名）
    // withTera＝銀行マスタを tera の形式で書き出した記録も並べる（連携ログのページだけ。接続の記録・最終配信は Salesforce だけを見る）
    let q = sb.from('integration_log').select('*');
    q = (filter && filter.withTera ? q.in('system', ['salesforce', 'tera']) : q.eq('system', 'salesforce')).order('at', { ascending: false }).limit(limit);
    if (filter && filter.kind) q = q.eq('kind', filter.kind);
    if (filter && filter.cid) q = q.contains('company_ids', [filter.cid]);
    const res = await q;
    if (res.error) throw new Error(res.error.message);
    return res.data || [];
  },
  /** 与信の有効期限のアラート（2026-10-28 坂本さん「期限が切れていることのアラートを」）: 限度額があって期限が今日より前＝期限切れ（赤）・30 日以内＝間近（黄）・それ以外＝null。
   *  期限が切れると SF の取引先は「期限切れ」になり、見積の承認申請が止まる＝経理がここで気づいて延長の稟議を促す */
  CREDIT_WARN_DAYS: 30,
  creditAlert(cid, cr) {
    cr = cr || this.creditRowOf(cid);   // 会社ごとの与信の行で判定（グループの与信の会社も自分の期限・2026-11-25）
    if (!cr || !(cr.limit_amount > 0) || !cr.valid_until) return null;
    const today = this.jstToday();
    const days = Math.round((Date.parse(cr.valid_until) - Date.parse(today)) / 86400000);
    if (days < 0) return { cls: 'b-red', text: '与信期限切れ', title: `与信の有効期限 ${cr.valid_until}（${-days} 日前）。SF では「期限切れ」＝見積の承認申請が止まる。延長なら与信の稟議を出し直して、新しい期限をここに入れる`, days };
    if (days <= this.CREDIT_WARN_DAYS) return { cls: 'b-amber', text: days === 0 ? '与信期限 今日' : `与信期限 あと${days}日`, title: `与信の有効期限 ${cr.valid_until}。切れると SF の見積の承認申請が止まる`, days };
    return null;
  },
  creditBadge(cid, style) {
    const a = this.creditAlert(cid);
    return a ? `<span class="badge ${a.cls}" style="${style || 'margin-left:5px'}" title="${this.esc(a.title)}">${this.esc(a.text)}</span>` : '';
  },
  jstToday() {
    return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  },
  ilogMissing(e) {
    return /integration_log/.test(String(e && e.message || e)) && /find|exist|schema/.test(String(e && e.message || e));
  },
  ilogRunLine(r) {
    const c = r.counts || {}; const n = k => Number(c[k] || 0).toLocaleString();
    const when = this.jstStamp(r.at);
    if (r.kind === 'note') {
      const ev = r.event_on && r.event_on !== when.slice(0, 10) ? ` <span class="badge b-slate" title="記録した日時と出来事の日付が違う（後から書き起こした記録）">出来事 ${this.esc(r.event_on)}</span>` : '';
      return `${when}　<b>${this.esc(r.actor || '')}</b>${ev}　${this.esc(r.message || '')}`;
    }
    if (r.kind === 'error') return `${when}　<span class="badge b-amber">失敗</span> ${this.esc(r.action || '')}（${this.esc(r.trigger || '')}）${this.esc(r.message || '')}`;
    // skip＝同時実行ガードで書かずに見送った実行（夜間の二重起動の片方）。配信の実績には数えない
    if (r.kind === 'skip') return `${when}　<span class="badge b-slate">見送り</span> ${this.esc(r.action || '')}（${this.esc(r.trigger || '')}）${this.esc(r.message || '')}`;
    if (r.action === 'link') return `${when}　突合：キー付与 ${n('linked')}・失敗 ${n('failed')}（${this.esc(r.trigger || '')}）`;
    const scope = (r.company_ids && r.company_ids.length) ? `対象 ${r.company_ids.length}社` : '全件';
    return `${when}　配信：送信 ${n('sent')}・新規 ${n('created')}・更新 ${n('updated')}・失敗 ${n('failed')}${Number(c.code_conflict || 0) ? `・コード衝突 ${n('code_conflict')}` : ''}（${this.esc(r.trigger || '')}・${scope}${r.reason ? '・' + this.esc(r.reason) : ''}）`;
  },

  // システム連携ページ「接続の記録」＝最新の run から接続先・版・方式、直近30日の実績、最終配信、出来事（note）
  async loadSysStatus() {
    const el = this.el('tmk-sys-record');
    if (!el) return;
    try {
      const rows = await this.ilogFetch(400);
      const runs = rows.filter(r => r.kind === 'run');
      const notes = rows.filter(r => r.kind === 'note');
      const last = runs[0] || null;
      const lastAny = rows.find(r => r.kind !== 'note' && r.kind !== 'skip') || null;
      const days30 = Date.now() - 30 * 86400000;
      const recent = rows.filter(r => r.kind !== 'note' && r.kind !== 'skip' && new Date(r.at).getTime() >= days30);
      const byTrig = {};
      recent.forEach(r => { const k = r.trigger || '不明'; byTrig[k] = byTrig[k] || { runs: 0, errors: 0, sent: 0, failed: 0 }; if (r.kind === 'error') byTrig[k].errors++; else { byTrig[k].runs++; byTrig[k].sent += Number((r.counts || {}).sent || 0); byTrig[k].failed += Number((r.counts || {}).failed || 0); } });
      const fresh = lastAny && (Date.now() - new Date(lastAny.at).getTime()) < 7 * 86400000;
      const st = !lastAny ? { badge: '実績なし', cls: 'b-slate' }
        : lastAny.kind === 'error' || Number((lastAny.counts || {}).failed || 0) > 0 ? { badge: '要確認（直近が失敗）', cls: 'b-amber' }
        : fresh ? { badge: '接続良好', cls: 'b-green' } : { badge: '7日以上配信なし', cls: 'b-amber' };
      const m = (last && last.meta) || {};
      const info = last ? [
        ['接続先', last.target || '—'],
        ['関数の版・方式', `sf-export ${this.esc(m.version || '?')}／最終実行の mode=${this.esc(m.mode || 'full')}${m.settle_ms ? `（保存後 ${Number(m.settle_ms) / 1000}秒待って確定状態を読む）` : ''}／キー=${this.esc(m.key || 'HubCompanyId__c')}／${m.batch || 200}件/コール`],
        ['安全弁', `書込を許す org＝${this.esc(m.allowed_orgs || '—')}／書き戻し＝${m.writeback ? '有効' : '無効'}`],
      ] : [];
      const trigRows = Object.entries(byTrig).sort((a, b) => b[1].runs - a[1].runs)
        .map(([k, v]) => `<tr style="cursor:default"><td>${this.esc(k)}</td><td class="num">${v.runs.toLocaleString()}</td><td class="num">${v.sent.toLocaleString()}</td><td class="num">${v.failed.toLocaleString()}</td><td class="num">${v.errors.toLocaleString()}</td></tr>`).join('');
      el.innerHTML =
        `<div class="mf" style="font-size:11.5px;line-height:1.7">` +
        `<div><b>状態</b>　<span class="badge ${st.cls}">${this.esc(st.badge)}</span>${lastAny ? `　最終実行 ${this.esc(this.jstStamp(lastAny.at))}` : ''}</div>` +
        info.map(([k, v]) => `<div><b>${k}</b>　${v}</div>`).join('') +
        `</div>` +
        `<div style="margin-top:8px"><b style="font-size:12px">直近30日の実績（契機別）</b>` +
        (trigRows ? `<table class="tbl" style="margin-top:4px"><thead><tr><th>契機</th><th>実行回数</th><th>送信社数</th><th>失敗</th><th>関数エラー</th></tr></thead><tbody>${trigRows}</tbody></table>` : '<div class="mf">まだ実績がありません</div>') + '</div>' +
        `<div style="margin-top:8px"><b style="font-size:12px">最終配信</b><div class="mf" style="font-size:11.5px;line-height:1.7">${rows.filter(r => r.kind !== 'note' && r.kind !== 'skip').slice(0, 3).map(r => `<div>${this.ilogRunLine(r)}</div>`).join('') || '—'}</div></div>` +
        `<div style="margin-top:8px"><b style="font-size:12px">出来事の記録（人が書いたもの・新しい順）</b>` +
        (notes.length ? `<table class="tbl" style="margin-top:4px;table-layout:fixed;width:100%"><thead><tr><th style="width:130px">記録日時</th><th style="width:90px">出来事</th><th style="width:150px">記録者</th><th>内容</th></tr></thead><tbody>` +
          notes.slice(0, 8).map(r => `<tr style="cursor:default"><td class="tnum" style="white-space:normal">${this.esc(this.jstStamp(r.at))}</td><td class="tnum" style="white-space:normal">${this.esc(r.event_on || '')}</td><td class="mf" style="white-space:normal;word-break:break-all">${this.esc(r.actor || '')}</td><td class="mf" style="white-space:normal;word-break:break-word">${this.esc(r.message || '')}</td></tr>`).join('') + '</tbody></table>' : '<div class="mf">まだ記録がありません</div>') +
        `<div class="mf" style="font-size:11px;margin-top:4px"><a data-goilog style="cursor:pointer;text-decoration:underline">連携ログを開く</a></div></div>`;
      el.querySelectorAll('[data-goilog]').forEach(x => x.onclick = () => this.go('ilog'));
    } catch (e) {
      el.innerHTML = this.ilogMissing(e)
        ? '<div class="alert warn">連携ログ表（integration_log）が未作成です。<code>supabase/integration_log.sql</code> を SQL Editor で実行すると、この欄と「連携ログ」ページが使えます。</div>'
        : `<div class="alert warn">連携ログを読めませんでした（${this.esc(String(e && e.message || e).slice(0, 80))}）。管理者・経理のみ閲覧できます。</div>`;
    }
  },

  // ===== 連携ログ（グローバル・左サイド） =====
  async renderIlogGlobal() {
    const wrap = this.el('tmk-wrap');
    if (!wrap) return;
    const kind = this.ilogKind || '';
    const canNote = ['admin', 'accounting'].includes(Sync.role);
    wrap.innerHTML = `<div class="sub">ハブ→Salesforce 配信の実行記録と、出来事の記録。新しい順・最大300件。</div>` +
      `<div class="tool" style="margin:8px 0;display:flex;gap:8px;align-items:center"><span class="mf" style="font-size:11px">種類</span>` +
      `<select class="inp" id="tmk-ilog-kind"><option value="">すべて</option><option value="run"${kind === 'run' ? ' selected' : ''}>配信・突合</option><option value="error"${kind === 'error' ? ' selected' : ''}>失敗</option><option value="note"${kind === 'note' ? ' selected' : ''}>出来事の記録</option><option value="skip"${kind === 'skip' ? ' selected' : ''}>見送り（同時実行ガード）</option></select></div>` +
      (canNote ? `<div class="fcard" style="margin-bottom:10px"><b style="font-size:12px">出来事を記録する</b><div class="mf" style="font-size:11px">記録者＝${this.esc(Sync.email || '')}</div>` +
        `<textarea class="inp" id="tmk-ilog-note" rows="2" style="width:100%;margin-top:4px" placeholder="例: 本番 org 向けの書込用アプリを作成し、Secrets を差し替えた"></textarea>` +
        `<div style="margin-top:6px;display:flex;gap:8px;align-items:center"><span class="mf" style="font-size:11px">出来事の日付</span><input type="date" class="inp" id="tmk-ilog-date" value="${this.esc(this.jstToday())}" max="${this.esc(this.jstToday())}" style="width:150px">` +
        `<button class="btn btn-sm" id="tmk-ilog-add">記録を追加</button> <span class="mf" id="tmk-ilog-msg" style="font-size:11px"></span></div></div>` : '') +
      '<div id="tmk-ilog-list"><p class="mf" style="padding:12px">読み込み中…</p></div>';
    this.el('tmk-ilog-kind').onchange = e => { this.ilogKind = e.target.value; this.renderIlogGlobal(); };
    const addBtn = this.el('tmk-ilog-add');
    if (addBtn) addBtn.onclick = async () => {
      const ta = this.el('tmk-ilog-note'); const msg = this.el('tmk-ilog-msg');
      const text = (ta.value || '').trim();
      if (!text) { msg.textContent = '内容を入力してください'; return; }
      addBtn.disabled = true;
      try {
        // 記録日時（at）と記録者（actor）は送らない＝DB のトリガが now() とログイン情報で付ける（人が時刻を決めない）
        const eventOn = (this.el('tmk-ilog-date') || {}).value || null;
        const res = await Sync.getSupabase().from('integration_log').insert({ system: 'salesforce', kind: 'note', message: text, event_on: eventOn });
        if (res.error) throw new Error(res.error.message);
        ta.value = ''; msg.textContent = '記録しました'; this.renderIlogGlobal();
      } catch (e) { msg.textContent = '記録できませんでした: ' + String(e && e.message || e).slice(0, 80); }
      addBtn.disabled = false;
    };
    const list = this.el('tmk-ilog-list');
    try {
      const rows = await this.ilogFetch(300, kind ? { kind, withTera: true } : { withTera: true });
      if (!rows.length) { list.innerHTML = '<div class="fcard mf">まだ記録はありません。</div>'; return; }
      const nameByCid = {};
      (this.rows || []).forEach(r => nameByCid[r.company_id] = r.official_name);
      list.innerHTML = '<div class="tl">' + rows.map(r => {
        const dot = r.kind === 'note' ? 'human' : r.kind === 'skip' ? '' : (r.kind === 'error' || Number((r.counts || {}).failed || 0) > 0 ? 'create' : 'approve');
        const cids = (r.company_ids || []).slice(0, 5).map(c => `<a data-hcid="${this.esc(c)}" style="cursor:pointer;text-decoration:underline">${this.esc(nameByCid[c] || c)}</a>`).join('、') + ((r.company_ids || []).length > 5 ? ` ほか${r.company_ids.length - 5}社` : '');
        const meta = (r.kind === 'run' || r.kind === 'skip') && r.meta ? `<span class="mf"> ／ ${this.esc(r.target || '')}・v${this.esc(r.meta.version || '?')}・${r.duration_ms ? (r.duration_ms / 1000).toFixed(1) + '秒' : ''}</span>` : '';
        return `<div class="tlrow"><div class="tldot ${dot}"></div><div>${this.ilogRunLine(r)}${cids ? `<div class="mf">対象: ${cids}</div>` : ''}${meta}${this.ilogPayloadHtml(r)}</div></div>`;
      }).join('') + '</div>';
      list.querySelectorAll('[data-hcid]').forEach(a => a.onclick = () => this.openDetail(a.dataset.hcid));
    } catch (e) {
      list.innerHTML = this.ilogMissing(e)
        ? '<div class="alert warn">連携ログ表（integration_log）が未作成です。<code>supabase/integration_log.sql</code> を SQL Editor で実行してください。</div>'
        : `<div class="alert warn">連携ログを読めませんでした: ${this.esc(String(e && e.message || e))}</div>`;
    }
  },

  // 送信内容（項目ごとの前→後）。payload は関数が配信のたびに残す（変わった項目だけ）
  ilogPayloadHtml(r) {
    if (r.kind !== 'run' || r.action !== 'export') return '';
    const p = r.payload;
    if (!p) return '<div class="mf" style="font-size:11px">送信内容: 記録なし（この版では未記録）</div>';
    const items = p.items || [];
    const failedHtml = (p.failed || []).length
      ? '<div class="alert warn" style="font-size:11.5px;margin-top:3px;padding:4px 8px"><b>失敗</b>' + p.failed.map(x => `<div>${this.esc(x.name || '')}（${this.esc(x.company_id || '')}）: ${this.esc(x.message || '')}</div>`).join('') + '</div>'
      : '';
    if (!items.length) return failedHtml + '<div class="mf" style="font-size:11px">送信内容: 変更なし（Salesforce の値と同じ）</div>';
    const fmt = v => (v === null || v === undefined || v === '') ? '<span class="old">（空）</span>' : this.esc(typeof v === 'boolean' ? (v ? 'はい' : 'いいえ') : (typeof v === 'number' ? v.toLocaleString() : String(v)));
    const rows = items.slice(0, 8).map(it =>
      `<div style="margin-top:3px"><b>${this.esc(it.name || it.company_id)}</b>${it.action === 'create' ? ' <span class="badge b-amber">新規</span>' : ''}` +
      `<div style="padding-left:10px">` + it.fields.map(x => `<div>${this.esc(x.l || x.f)}: ${fmt(x.old)} → <b>${fmt(x.new)}</b></div>`).join('') + '</div></div>').join('');
    const more = (p.total_changed || items.length) > 8 ? `<div class="mf">ほか ${((p.total_changed || items.length) - 8).toLocaleString()} 社${p.truncated ? '（記録は200社まで）' : ''}</div>` : '';
    return failedHtml + `<div class="mf" style="font-size:11px;margin-top:2px">送信内容（変わった項目・${(p.total_changed || items.length).toLocaleString()}社）</div><div style="font-size:11.5px">${rows}${more}</div>`;
  },

  // 会社詳細「システム連携状況」の Salesforce 行に、その会社の最終配信を後から埋める
  async loadSlinkLast(cid) {
    const el = this.el('tmk-slink-last');
    if (!el) return;
    try {
      const rows = await this.ilogFetch(1, { cid, kind: 'run' });
      const r = rows[0];
      el.textContent = r ? `最終配信 ${this.jstStamp(r.at)}（${(r.counts || {}).failed ? '失敗' : (Number((r.counts || {}).created || 0) ? '新規' : '更新')}・${r.trigger || ''}）` : '個別配信の記録なし（全件配信の対象）';
    } catch (_) { el.textContent = ''; }
  },

  // ===== 変更履歴（グローバル・実データ最新100件） =====
  // ===== 詳細ページ「Box資料」タブ =====
  // 🔴設計の前提（実測）: 00_取引先コード は**書類の種類ごとの親フォルダ**で、取引先ごとの
  //   フォルダは例外的にしか無い。原本の大半は**ファイル名の先頭に取引先コード**を付けて平置き。
  //   そのため「この会社のフォルダを埋め込む」ことはできない。できるのは
  //     ①フォルダを埋め込んで人が辿る（確実）  ②コード/社名で検索する（Box側の描画に依存）
  //   の2本立て。②はBoxにサインインした実機でしか確認できないため、**既定は①**にしてある。
  renderBoxTab(host) {
    const c = this.detail.company;
    const code = ((this.detail.system_code || []).find(r => r.system === 'tera') || {}).code || '';
    if (this.boxMode === undefined) this.boxMode = 'folder';
    if (!this.boxFolder) this.boxFolder = this.BOX_FOLDER_ID;
    const q = this.boxMode === 'code' ? code : (this.boxMode === 'name' ? (c.official_name || '') : '');
    const url = this.boxMode === 'folder' ? this.boxEmbedUrl(this.boxFolder)
      : `https://app.box.com/embed/folder/${this.BOX_FOLDER_ID}/search?query=${encodeURIComponent(q)}`;
    const seg = (m, label, on, dis) =>
      `<button class="seg ${this.boxMode === m ? 'on' : ''}" data-boxm="${m}" ${dis ? 'disabled' : ''}${dis ? ' title="取引先コードが未採番のため使えません"' : ''}>${label}</button>`;
    host.innerHTML =
      '<div class="mf" style="font-size:11.5px;margin-bottom:10px">' +
      `経理の <b>${this.esc(this.BOX_FOLDER_PATH)}</b> をそのまま表示しています（取引口座申請書・履歴事項全部証明書・建設業許可証など）。<br>` +
      '🔴このフォルダは<b>書類の種類ごとの親フォルダ</b>です。<b>取引先ごとのフォルダは一部にしかありません</b>' +
      '（大半の原本は「<span class="tnum">4621</span>○○工業　20231025取引口座申請書.pdf」のように' +
      '<b>ファイル名の先頭に取引先コード</b>を付けて置かれています）。<br>' +
      '🔴ファイル名の数字は<b>取引先コード</b>であって<b>会社マスタIDではありません</b>' +
      '（例: Boxの「<span class="tnum">1417</span>○○工業」の1417は取引先コード。同じ数字の会社マスタIDは別の会社です）。' +
      '<span style="color:var(--amber)">中身が出ない場合はBoxにサインインしていないか、フォルダの閲覧権限がありません。</span></div>' +
      '<div class="fmtbar"><span class="lb">表示</span>' +
      seg('folder', '📁 フォルダを見る', true, false) +
      seg('code', `🔎 コード ${this.esc(code || '未採番')} で絞る`, true, !code) +
      seg('name', '🔎 社名で絞る', true, !(c.official_name || '')) +
      '<span class="fmthint">絞り込みはBox側の検索です。結果が出ないときは「フォルダを見る」に戻してください</span></div>' +
      (this.boxMode === 'folder'
        ? '<div class="tool" style="margin:8px 0"><span class="mf" style="font-size:11px">フォルダ</span>' +
          `<select class="inp" id="tmk-box-sub">${this.BOX_SUBS.map(([id, nm]) =>
            `<option value="${id}"${this.boxFolder === id ? ' selected' : ''}>${this.esc(nm)}</option>`).join('')}</select>` +
          `<a class="btn btn-sm" href="${this.boxFolderUrl(this.boxFolder)}" target="_blank" rel="noopener">↗ Boxで開く</a></div>`
        : `<div class="tool" style="margin:8px 0"><a class="btn btn-sm" href="${this.boxSearchUrl(q)}" target="_blank" rel="noopener">↗ Boxで開く（別タブ）</a></div>`) +
      `<div class="boxwrap"><iframe id="tmk-box-frame" src="${this.esc(url)}" ` +
      'title="Box 取引先コード" allow="clipboard-read *; clipboard-write *" ' +
      'allowfullscreen webkitallowfullscreen msallowfullscreen></iframe></div>';
    host.querySelectorAll('[data-boxm]').forEach(b => b.onclick = () => {
      if (b.disabled) return;
      this.boxMode = b.dataset.boxm;
      this.renderDbody();
    });
    const sel = this.el('tmk-box-sub');
    if (sel) sel.onchange = () => { this.boxFolder = sel.value; this.renderDbody(); };
  },

  async renderHistGlobal() {
    const wrap = this.el('tmk-wrap');
    if (!wrap) return;
    wrap.innerHTML = '<p class="mf" style="padding:20px">変更履歴を読み込み中…</p>';
    try {
      const sb = this.getClient();
      // 🔴PostgRESTの1リクエスト上限は1,000行。全社横断はここまで出し、
      //   これを超える場合は「取引先ごとの変更履歴」（詳細ページのタブ）で追う
      const HIST_MAX = 1000;
      const res = await sb.from('company_history').select('*').order('changed_at', { ascending: false }).limit(HIST_MAX);
      if (res.error) throw new Error(res.error.message);
      const rs = res.data || [];
      if (!rs.length) {
        wrap.innerHTML = `<div class="sub">全社横断の変更履歴（新しい順・最大${HIST_MAX.toLocaleString()}件）。</div><div class="fcard mf">まだ変更履歴はありません。項目を編集・新規登録すると「誰が・いつ・何を」変えたかがここに記録されます。</div>`;
        return;
      }
      const nameByCid = {};
      (this.rows || []).forEach(r => nameByCid[r.company_id] = r.official_name);
      // 🔴打ち切りが起きたことを黙らない（全部見えている、と誤解させないため）
      const capped = rs.length >= HIST_MAX
        ? `<span style="color:var(--amber)">直近${HIST_MAX.toLocaleString()}件のみ表示中です。これより古い履歴は、取引先の詳細ページ「変更履歴」タブ（1社あたり最大1,000件）で追えます。</span>`
        : '';
      wrap.innerHTML = `<div class="sub">全社横断の変更履歴（新しい順・${rs.length.toLocaleString()}件）。会社名クリックで詳細へ。${capped}</div><div class="tl">` + rs.map(r => {
        const nm = nameByCid[r.company_id] || r.company_id;
        const isCreate = r.column_name === '(新規作成)';
        const dot = isCreate ? 'create' : (r.approved_by ? 'approve' : 'human');
        const label = this.fieldLabel(r.table_name, r.column_name);
        const diff = isCreate
          ? `<b>${this.esc(r.new_value || '')}</b> を作成`
          : `<a data-hcid="${this.esc(r.company_id)}" style="cursor:pointer;text-decoration:underline">${this.esc(nm)}</a> の <b>${this.esc(label)}</b> を <span class="old">${this.esc(r.old_value === null ? '（空）' : r.old_value)}</span> → <b>${this.esc(r.new_value === null ? '（空）' : r.new_value)}</b>`;
        const appr = !isCreate && r.approved_by ? ` <span class="badge b-green">承認: ${this.esc(r.approved_by)}</span>` : '';
        return `<div class="tlrow"><div class="tldot ${dot}"></div><div><b>${this.esc(r.changed_by)}</b> ${diff}${appr}<div class="ts tnum">${this.esc(this.jstStamp(r.changed_at))}</div></div></div>`;
      }).join('') + '</div>';
      wrap.querySelectorAll('[data-hcid]').forEach(a => a.onclick = () => this.openDetail(a.dataset.hcid));
    } catch (e) {
      wrap.innerHTML = `<div class="alert warn">変更履歴の読み込みに失敗しました: ${this.esc(String(e.message || e))}</div>`;
    }
  },

  // ===== 新規登録（4経路・モックのchooser文言） =====
  openChooser() {
    const ov = this.el('tmk-ov-chooser');
    const body = this.el('tmk-chooser-body');
    if (!ov || !body) return;
    body.innerHTML = `<div class="mf" style="font-size:11.5px;margin-bottom:10px">空欄を埋めるのではなく、まず「どう入れるか」を選びます。どの経路でも<b>申請中</b>として登録され、本人以外の承認で正式登録になります。</div>
      <div class="chooser">
        <button class="mcard" data-m="sansan"><div class="t">① 名刺・Sansan取込 <span class="badge b-sansan">自動</span></div><div class="d">名刺があれば素性が自動で埋まる。人は空欄だけ確認。<b style="color:var(--amber)">API接続は9月以降（手入力フォームへ進みます）</b></div></button>
        <button class="mcard" data-m="hojin"><div class="t">② 法人番号オートフィル</div><div class="d">基本13桁で社名・住所を補完。表記ゆれ・同名会社を回避。登録済みなら既存社を開いて二重登録を防ぎます。</div></button>
        <button class="mcard" data-m="dup"><div class="t">③ 既存社を複製 <span class="badge b-slate">雛形</span></div><div class="d">似た会社の枠組みをコピーして固有情報だけ入力。</div></button>
        <button class="mcard" data-m="quick"><div class="t">④ 名前だけ先行登録 <span class="badge b-amber">最短</span></div><div class="d">社名だけで下書き登録。後から肉付け。</div></button>
      </div>
      <div id="tmk-chooser-extra" style="margin-top:10px"></div>`;
    ov.classList.add('on');
    body.querySelectorAll('.mcard').forEach(b => b.onclick = () => this.chooseMethod(b.dataset.m));
  },

  async chooseMethod(m) {
    const extra = this.el('tmk-chooser-extra');
    if (m === 'sansan') {
      // 名刺経由。Open API（APIキー・会社名で検索）と Data Hub（SOC/法人番号）のどちらが使えるかで入口が変わる
      await TM_ENRICH.probe();
      const useOpen = TM_ENRICH.available('sansan_open');
      const useHub = TM_ENRICH.available('sansan');
      if (!useOpen && !useHub) {
        extra.innerHTML = '<div class="alert warn">Sansan は未接続です。<br>' +
          `・${this.esc(TM_ENRICH.PROVIDERS.sansan_open.label)}: ${this.esc(TM_ENRICH.status.sansan_open.reason)}<br>` +
          `・${this.esc(TM_ENRICH.PROVIDERS.sansan.label)}: ${this.esc(TM_ENRICH.status.sansan.reason)}<br>` +
          '接続後は名刺から会社情報が自動で入ります。今は手入力で登録できます。</div>' +
          '<button class="btn btn-primary" id="tmk-sansan-go">手入力で続ける</button>';
        this.el('tmk-sansan-go').onclick = () => { this.el('tmk-ov-chooser').classList.remove('on'); this.startNew('sansan', {}); };
        return;
      }
      // Open API は会社名検索（法人番号での検索は仕様上できない）。Data Hub は SOC/法人番号。
      const ph = useOpen ? '会社名（名刺に登録されている表記で検索）' : 'SOC(13桁) または 法人番号(13桁)';
      extra.innerHTML =
        (useOpen && !useHub
          ? '<div class="mf" style="font-size:11px;margin-bottom:6px">名刺に載っている情報（社名・住所・電話・FAX・URL）が取得できます。' +
            '法人番号・資本金などは Sansan Open API では取得できません。</div>'
          : '') +
        `<div style="display:flex;gap:8px"><input class="inp" id="tmk-soc" placeholder="${this.esc(ph)}" style="flex:1">` +
        '<button class="btn btn-primary" id="tmk-soc-go">Sansanから取得</button></div>';
      this.el('tmk-soc-go').onclick = () => this.sansanFetch(useOpen ? 'sansan_open' : 'sansan');
      return;
    }
    if (m === 'hojin') {
      extra.innerHTML = `<div style="display:flex;gap:8px"><input class="inp" id="tmk-hojin" maxlength="13" placeholder="法人番号（13桁）" style="flex:1"><button class="btn btn-primary" id="tmk-hojin-go">確認して進む</button></div>` +
        '<div class="mf hs-entry">番号が分からないとき：<a href="#" id="tmk-hojin-find">🔎 社名で探す</a>（国税庁に問い合わせます）</div>';
      this.el('tmk-hojin-go').onclick = () => this.hojinCheck();
      this.el('tmk-hojin-find').onclick = e => { e.preventDefault(); this.openHojinSearch({ from: 'new' }); };
      this.el('tmk-hojin').focus();
      return;
    }
    if (m === 'dup') {
      extra.innerHTML = `<input class="inp" id="tmk-dupq" placeholder="複製元の社名・コードで検索" style="width:100%"><div id="tmk-duphits" style="max-height:180px;overflow:auto;margin-top:6px"></div>`;
      const q = this.el('tmk-dupq'), hits = this.el('tmk-duphits');
      q.oninput = () => {
        const nq = this.norm(q.value);
        if (!nq) { hits.innerHTML = ''; return; }
        const ch = this.codeHits(nq);   // 打った番号とぴったり同じコード・旧コード（2026-11-25）。候補の枠（hits）と名前を分ける
        const found = this.hitsFirst((this.rows || []).filter(r => !r.is_suspended &&
          (ch[r.company_id] || this.norm(r.official_name).includes(nq) || this.norm((this.codesByCid[r.company_id] || {}).tera).includes(nq))), ch).slice(0, 8);
        hits.innerHTML = found.map(r => `<div class="cmdrow" data-dcid="${this.esc(r.company_id)}">🏢 ${this.esc(r.official_name)} <span class="mf">(コード ${this.esc((this.codesByCid[r.company_id] || {}).tera || '—')})</span>${this.oldCodeBadge(r.company_id, ch)}</div>`).join('') || '<div class="mf" style="padding:6px">該当なし</div>';
        hits.querySelectorAll('[data-dcid]').forEach(x => x.onclick = async () => {
          this.el('tmk-ov-chooser').classList.remove('on');
          await this.openDetail(x.dataset.dcid);
          this.startDup();
        });
      };
      q.focus();
      return;
    }
    if (m === 'quick') {
      extra.innerHTML = `<div style="border-top:1px solid var(--border);padding-top:10px">
        <input class="inp" id="tmk-qname" maxlength="200" placeholder="正式社名（必須）" style="width:100%">
        <div class="typechips" style="margin-top:8px">${TM_META.TYPES.map(t => `<button class="tc" data-qt="${this.esc(t)}">${this.esc(t)}</button>`).join('')}</div>
        <label class="ck"><input type="checkbox" id="tmk-qtera" checked>tera の取引先コードも、空いている番号を自動で振る</label>
        <button class="btn btn-primary" id="tmk-qsave" style="margin-top:4px">下書きで登録</button></div>`;
      extra.querySelectorAll('[data-qt]').forEach(b => b.onclick = () => b.classList.toggle('on'));
      this.el('tmk-qsave').onclick = () => this.quickSave();
      this.el('tmk-qname').focus();
      return;
    }
  },

  async hojinCheck() {
    const num = (this.el('tmk-hojin').value || '').trim();
    if (!/^\d{13}$/.test(num)) { alert('法人番号は13桁の数字です。'); return; }
    const dup = (this.rows || []).find(r => r.corporate_number === num);
    if (dup) {
      this.el('tmk-ov-chooser').classList.remove('on');
      alert(`この法人番号は登録済みです：\n${dup.official_name}\n\n既存の会社を開きます（二重登録の防止）。`);
      this.openDetail(dup.company_id);
      return;
    }
    // 外部APIで補完（キーが無ければ静かに手入力へ）
    this.enrichNotice = null;
    const btn = this.el('tmk-hojin-go');
    if (btn) { btn.disabled = true; btn.textContent = '照会中…'; }
    const prefill = { 'company.corporate_number': num };
    let note = null;
    let usedProvider = null;
    try {
      await TM_ENRICH.probe();
      const provider = TM_ENRICH.available('kokuzei') ? 'kokuzei' : (TM_ENRICH.available('gbizinfo') ? 'gbizinfo' : null);
      usedProvider = provider;
      if (provider) {
        const got = await TM_ENRICH.fetchCompany(provider, { corporateNumber: num });
        if (got) {
          Object.assign(prefill, this.enrichToCols(got.values));
          note = `${TM_ENRICH.PROVIDERS[provider].label} から ${Object.keys(got.values).length}項目を取得しました（内容を確認してください）`;
          const raw = got.raw || {};
          if (raw._closeDate) {
            note += `／⚠ 国税庁の公表では ${raw._closeDate} に登記記録の閉鎖等（${raw._closeCause || '理由不明'}）`
              + (raw._successorCorporateNumber ? `・承継先の法人番号 ${raw._successorCorporateNumber}` : '') + '。登録してよいか確認してください';
          }
          if (raw._hihyoji === '1') note += '／⚠ 国税庁で「非表示」の法人（商号・所在地は公表されません）';
        } else {
          note = `${TM_ENRICH.PROVIDERS[provider].label} に該当がありませんでした。手入力で登録できます`;
        }
      } else {
        note = 'API未接続のため手入力です（' + (TM_ENRICH.status.kokuzei || {}).reason + '）';
      }
    } catch (e) {
      note = '外部APIの照会に失敗しました: ' + String(e.message || e) + '（手入力で続けられます）';
    }
    if (btn) { btn.disabled = false; btn.textContent = '確認して進む'; }
    this.el('tmk-ov-chooser').classList.remove('on');
    this.startNew('hojin', prefill);
    // API由来の値に印を付ける（法人番号そのものは人の入力なので除く）
    if (usedProvider) {
      const apLabel = TM_ENRICH.badgeLabel(usedProvider);
      this.apiPrefill = {};
      Object.keys(prefill).forEach(c => {
        if (c !== 'company.corporate_number') this.apiPrefill[c] = { val: prefill[c], label: apLabel };
      });
      this.renderNewFields();
    }
    if (note) this.toast(note);
  },

  // ===== 法人番号を社名で探す（2026-12-07・経理の依頼） =====
  // 国税庁の法人番号Web-API（関数の search_kokuzei）で候補を出し、本店所在地で見分けて選ぶ。
  //   入口 A＝新規登録の②「社名で探す」：選ぶ → 13 桁を入れて今の hojinCheck（登録済みなら既存の会社を開く／無ければ国税庁から 9 項目）
  //   入口 B＝一覧の上「法人番号を調べる」：登録済みなら開く／無ければ新規登録の②へ進めて同じ確認を通す
  //   入口 C＝会社の詳細の法人番号の欄の横（第 2 段）：選ぶ → その欄に入れる（未保存）
  //   一覧＝左の「法人番号の無い会社」の「窓で探す」（第 2 段）：選ぶ → 一覧のその会社の候補に加えて選んだ状態にする
  // 🔴文字を打つたびには問い合わせない（「探す」か Enter のときだけ）。規約が禁じる「短時間における大量アクセス」に当たらないように
  //   会社ごとの入口（C・一覧）だけは、開いたときに 1 回探す（人が押して開いたとき）
  HS_INVOICE_AUTO: 20,   // インボイスを自動で照会する社数（残りは行ごとの「照会」）
  hsState: null,         // { from, ctx, form, genForm, last, closedOk }。窓を閉じても条件と結果を覚えておく（会社ごとの入口は毎回その会社で始める）
  hsCity: null,          // 都道府県・市区町村の表（assets/jp_city_codes.json・総務省の団体コード）

  async hsLoadCity() {
    if (this.hsCity) return this.hsCity;
    const res = await fetch('assets/jp_city_codes.json?v=20261207');
    if (!res.ok) throw new Error('都道府県・市区町村の表を読めませんでした（HTTP ' + res.status + '）');
    this.hsCity = await res.json();
    return this.hsCity;
  },

  async openHojinSearch(opts = {}) {
    const ov = this.el('tmk-ov-hojin');
    const body = this.el('tmk-hojin-body');
    if (!ov || !body) return;
    const st = this.hsState || (this.hsState = { genForm: { name: '', mode: '2', pref: '', city: '', change: true, close: true }, last: null });
    const from = opts.from || 'lookup';
    // 入口が変わったら前の結果は出さない（ボタンの意味が変わるため）。会社ごとの入口は、前の会社の結果も出さない
    if (opts.ctx || st.ctx || (st.from && st.from !== from)) st.last = null;
    st.from = from;
    st.ctx = opts.ctx || null;
    st.closedOk = null;
    st.form = st.ctx ? { name: st.ctx.name || '', mode: '2', pref: '', city: '', change: true, close: true } : st.genForm;
    const f = st.form;
    body.innerHTML =
      '<div class="hs-form">' +
        `<input class="inp" id="tmk-hs-name" maxlength="150" placeholder="社名（「株式会社」は付けなくて構いません）か法人番号13桁" value="${this.esc(f.name)}" autocomplete="off">` +
        '<select class="inp" id="tmk-hs-mode"><option value="2">部分一致</option><option value="1">前方一致</option></select>' +
        '<select class="inp" id="tmk-hs-pref"><option value="">都道府県（すべて）</option></select>' +
        '<select class="inp" id="tmk-hs-city" disabled><option value="">市区町村（すべて）</option></select>' +
        `<label class="hs-chk"><input type="checkbox" id="tmk-hs-change"${f.change ? ' checked' : ''}> 旧商号でも探す</label>` +
        `<label class="hs-chk"><input type="checkbox" id="tmk-hs-close"${f.close ? ' checked' : ''}> 閉鎖した法人も出す</label>` +
        '<button class="btn btn-primary" id="tmk-hs-go">探す</button>' +
      '</div>' +
      '<div class="mf hs-hint">ひらがな・カタカナ・空白の違いは国税庁が吸収します。同じ名前の会社が多いときは、本店所在地で見分けてください。' +
        (st.from === 'new' ? '選ぶと法人番号が入り、いつもの確認（登録済みなら既存の会社を開く）に進みます。'
          : st.from === 'edit' ? '「入れる」で、この会社の法人番号の欄に入ります（「保存」で確定）。'
          : st.from === 'bulk' ? '「選ぶ」で、一覧のこの会社の候補に加えて選んだ状態にします。'
          : '登録済みの会社は「開く」、無い会社は「新規登録へ」で登録に進めます。') +
        '<span id="tmk-hs-ctxnote"></span></div>' +
      '<div id="tmk-hs-msg"></div><div id="tmk-hs-res"></div>' +
      `<div class="hs-credit">${TM_ENRICH.CREDIT.map(s => this.esc(s)).join('<br>')}</div>`;
    ov.classList.add('on');
    this.el('tmk-hs-mode').value = f.mode;
    const nameInp = this.el('tmk-hs-name');
    nameInp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); this.hsRun(); } });
    this.el('tmk-hs-go').onclick = () => this.hsRun();
    const prefSel = this.el('tmk-hs-pref');
    prefSel.onchange = () => this.hsFillCity(prefSel.value, '');
    nameInp.focus();
    try {
      const cc = await this.hsLoadCity();
      prefSel.insertAdjacentHTML('beforeend', cc.prefs.map(([c, n]) => `<option value="${this.esc(c)}">${this.esc(n)}</option>`).join(''));
      if (st.ctx) {
        // 会社ごとの入口：台帳の本社住所から都道府県・市区町村を選んでおく（同じ市区町村の候補には印が付く）
        const ad = this.hbAddrOf({ prefecture: st.ctx.pref, address_line: st.ctx.line, registered_address: st.ctx.reg });
        st.ctx.ad = ad;
        if (ad) { f.pref = ad.pref; f.city = ad.city ? (ad.city.kind === 'd' ? `d:${ad.city.code}:${ad.city.name}` : `c:${ad.city.code}`) : ''; }
        const note = this.el('tmk-hs-ctxnote');
        if (note) note.textContent = ad ? `台帳の本社住所（${ad.prefName}${ad.city ? ad.city.name : ''}）で絞ってあります。` : '台帳に本社住所が無いので、全国で探します。';
      }
      prefSel.value = f.pref || '';
      this.hsFillCity(prefSel.value, f.city || '');
    } catch (e) {
      prefSel.disabled = true;
      this.el('tmk-hs-msg').innerHTML = `<div class="alert warn">${this.esc(String(e.message || e))}（都道府県・市区町村で絞らずに探せます）</div>`;
    }
    if (st.last) this.hsRender(st.last);
    else if (st.ctx && f.name) this.hsRun();   // 会社ごとの入口は、開いたらすぐ探す
  },

  // 市区町村の選択肢。政令市は「〇〇市（全区）」（都道府県で引いて市の名前で絞る）と、その下に区（区のコードで引く）
  hsFillCity(pref, sel) {
    const citySel = this.el('tmk-hs-city');
    if (!citySel) return;
    const rows = (pref && this.hsCity && this.hsCity.cities[pref]) || [];
    citySel.innerHTML = '<option value="">市区町村（すべて）</option>' + rows.map(([c, n, k]) => (k === 'd'
      ? `<option value="d:${this.esc(c)}:${this.esc(n)}">${this.esc(n)}（全区）</option>`
      : `<option value="c:${this.esc(c)}">${k === 'w' ? '　' : ''}${this.esc(n)}</option>`)).join('');
    citySel.disabled = !rows.length;
    citySel.value = sel && [...citySel.options].some(o => o.value === sel) ? sel : '';
  },

  hsReadForm() {
    const f = {
      name: (this.el('tmk-hs-name').value || '').trim(),
      mode: this.el('tmk-hs-mode').value,
      pref: this.el('tmk-hs-pref').value,
      city: this.el('tmk-hs-city').value,
      change: this.el('tmk-hs-change').checked,
      close: this.el('tmk-hs-close').checked,
    };
    this.hsState.form = f;
    if (!this.hsState.ctx) this.hsState.genForm = f;   // 会社ごとの入口の条件は、調べるだけの入口に持ち越さない
    const p = { name: f.name, mode: f.mode, change: f.change ? '1' : '0', close: f.close ? '1' : '0' };
    if (f.pref) p.pref = f.pref;
    if (f.city.startsWith('c:')) p.city = f.city.slice(2);
    else if (f.city.startsWith('d:')) p.cityPrefix = f.city.split(':').slice(2).join(':');
    return p;
  },

  async hsRun() {
    const p = this.hsReadForm();
    const msg = this.el('tmk-hs-msg'), res = this.el('tmk-hs-res'), btn = this.el('tmk-hs-go');
    this.hsState.closedOk = null;
    if (!p.name) { msg.innerHTML = '<div class="alert warn">社名か法人番号を入れてください。</div>'; return; }
    msg.innerHTML = '';
    res.innerHTML = '<div class="mf" style="padding:10px 2px">国税庁に問い合わせています…</div>';
    btn.disabled = true;
    try {
      const d = await TM_ENRICH.searchHojin(p);
      if (d.ok === false) {
        res.innerHTML = '';
        msg.innerHTML = `<div class="alert warn">${this.esc(d.message || '探せませんでした')}</div>`;
        return;
      }
      this.hsState.last = d;
      this.hsRender(d);
    } catch (e) {
      res.innerHTML = '';
      msg.innerHTML = `<div class="alert warn">国税庁への問い合わせに失敗しました: ${this.esc(String(e.message || e))}</div>`;
    } finally {
      btn.disabled = false;
    }
  },

  // 台帳にこの法人番号の会社があるか（法人番号の二重登録は保存の時点で止めている）
  hsRegistered(num) { return (this.rows || []).find(r => r.corporate_number === num) || null; },

  hsRender(d) {
    const res = this.el('tmk-hs-res');
    if (!res) return;
    const from = this.hsState.from;
    const cs = d.companies || [];
    const fmtZip = z => (/^\d{7}$/.test(z || '') ? `${z.slice(0, 3)}-${z.slice(3)}` : (z || ''));
    const notes = [];
    if (d.truncated) notes.push(`多いので上の ${cs.length} 社だけ出しています（全部で ${d.companyCount} 社）。都道府県・市区町村で絞ってください。`);
    if (d.divideSize > 1) notes.push('国税庁の行が 2,000 を超えています（続きは出していません）。都道府県・市区町村で絞ってください。');
    if (d.currentMissing) notes.push(`${d.currentMissing} 社は今の商号を引き直せていません（当たった昔の行のまま出しています。選ぶと国税庁から取り直します）。`);
    (d.notes || []).forEach(n => notes.push(n));
    const head = `<div class="hs-sum"><b>${cs.length ? this.esc(d.companyCount) + ' 社' : '該当なし'}</b> ` +
      `<span class="mf">（国税庁の ${this.esc(d.count)} 行・国税庁の最終更新 ${this.esc(d.lastUpdateDate || '—')}${cs.length > 1 ? '　並び：閉鎖していない会社が先' : ''}）</span></div>` +
      notes.map(n => `<div class="alert warn">${this.esc(n)}</div>`).join('');
    const ctx = this.hsState.ctx;
    if (!cs.length) {
      // 会社ごとの入口は台帳の住所で絞って開くので、移転した会社は出ない。絞りを外す近道を出す
      const wide = ctx && (this.hsState.form.city || this.hsState.form.pref)
        ? ` <button class="btn btn-sm" id="tmk-hs-wide">${this.hsState.form.city ? '市区町村を外して探す' : '都道府県を外して探す'}</button>` : '';
      res.innerHTML = head + `<div class="mf" style="padding:8px 2px">見つかりませんでした。部分一致にする・旧商号や閉鎖も含める・所在地の絞り込みを外す、を試してください。${wide}</div>`;
      const w = this.el('tmk-hs-wide');
      if (w) w.onclick = () => {
        if (this.el('tmk-hs-city').value) this.el('tmk-hs-city').value = '';
        else { this.el('tmk-hs-pref').value = ''; this.hsFillCity('', ''); }
        this.hsRun();
      };
      return;
    }
    const rowsHtml = cs.map(c => {
      const num = c.corporateNumber;
      const reg = this.hsRegistered(num);
      const closed = !!c.closeDate;
      // 会社ごとの入口：別の会社に登録済みの番号は入れられない（二重登録）。いま欄に入っている番号には印
      const other = ctx && reg && reg.company_id !== ctx.cid;
      const cur = ctx && ctx.current && ctx.current === num;
      const cityMark = ctx && ctx.ad && this.hbSameCity(ctx.ad, c)
        ? `<div><span class="badge b-green">${this.hbStreetHit(ctx.ad, c) ? '台帳と番地まで同じ' : '台帳と同じ市区町村'}</span></div>` : '';
      const tera = reg && (this.codesByCid[reg.company_id] || {}).tera;
      const nm = c.hihyoji ? '<span class="mf">（非表示の法人＝商号・所在地は公表されていません）</span>' : `<b>${this.esc(c.name)}</b>`;
      const old = (c.oldNames || []).length ? `<div class="hs-old">旧商号：${c.oldNames.map(x => this.esc(x)).join('／')}</div>` : '';
      const unk = c.currentKnown === false ? '<div class="mf">（今の商号は未取得）</div>' : '';
      const state = closed
        ? `<span class="badge b-red">閉鎖</span><div class="mf">${this.esc(c.closeDate)} ${this.esc(c.closeCauseLabel || '')}` +
          (c.successorCorporateNumber ? `<br>承継先 <a href="#" data-hs-num="${this.esc(c.successorCorporateNumber)}">${this.esc(c.successorCorporateNumber)}</a>` : '') + '</div>'
        : '<span class="badge b-green">存続</span>';
      const regHtml = reg
        ? `<span class="badge b-slate">登録済み</span><div class="mf">${this.esc(reg.official_name)}${tera ? '（' + this.esc(tera) + '）' : ''}</div>`
        : '<span class="mf">—</span>';
      const pickLabel = from === 'new' ? '選ぶ' : from === 'edit' ? '入れる' : from === 'bulk' ? '選ぶ' : (reg ? '開く' : '新規登録へ');
      const pickBtn = cur ? '<span class="badge b-slate">いまの番号</span>'
        : other ? `<button class="btn btn-sm" disabled title="別の会社（${this.esc(reg.official_name)}）に登録済みです">${pickLabel}</button>`
        : `<button class="btn btn-sm${closed ? '' : ' btn-primary'}" data-hs-pick="${this.esc(num)}">${pickLabel}</button>`;
      return `<tr class="${closed ? 'hs-closed' : ''}">` +
        `<td class="mono">${this.esc(num)}</td>` +
        `<td>${nm}${old}${unk}</td>` +
        `<td>${this.esc(c.address || '')}${cityMark}</td>` +
        `<td class="mono">${this.esc(fmtZip(c.postCode))}</td>` +
        `<td>${state}</td>` +
        `<td data-hs-inv="${this.esc(num)}"><span class="mf">—</span></td>` +
        `<td>${regHtml}</td>` +
        `<td class="hs-act"><button class="btn btn-sm" data-hs-copy="${this.esc(num)}" title="法人番号を写す">写す</button> ${pickBtn}</td></tr>`;
    }).join('');
    res.innerHTML = head + '<div class="hs-tblwrap"><table class="tbl hs-tbl"><thead><tr><th>法人番号</th><th>商号</th><th>本店所在地</th><th>〒</th><th>状態</th><th>インボイス</th><th>この台帳</th><th></th></tr></thead>' +
      `<tbody>${rowsHtml}</tbody></table></div>`;
    res.querySelectorAll('[data-hs-pick]').forEach(b => { b.onclick = () => this.hsPick(b.dataset.hsPick); });
    res.querySelectorAll('[data-hs-copy]').forEach(b => { b.onclick = () => this.hsCopy(b.dataset.hsCopy); });
    res.querySelectorAll('[data-hs-num]').forEach(a => { a.onclick = e => { e.preventDefault(); this.el('tmk-hs-name').value = a.dataset.hsNum; this.hsRun(); }; });
    // インボイス：上の HS_INVOICE_AUTO 社だけ自動で照会し、残りは行ごとに「照会」（問い合わせを増やしすぎない）
    const nums = cs.filter(c => !c.hihyoji).map(c => c.corporateNumber);
    nums.slice(this.HS_INVOICE_AUTO).forEach(n => {
      const td = res.querySelector(`[data-hs-inv="${n}"]`);
      if (!td) return;
      td.innerHTML = '<button class="btn btn-sm">照会</button>';
      td.querySelector('button').onclick = () => this.hsInvoice([n]);
    });
    this.hsInvoice(nums.slice(0, this.HS_INVOICE_AUTO));
  },

  // 同じ 13 桁に T を付けて、インボイスの登録の有無を照会する（インボイスの API は社名では探せないため）
  async hsInvoice(nums) {
    if (!nums.length) return;
    const cell = n => document.querySelector(`#tmk-hs-res [data-hs-inv="${n}"]`);
    nums.forEach(n => { const td = cell(n); if (td) td.innerHTML = '<span class="mf">照会中…</span>'; });
    try {
      const d = await TM_ENRICH.checkInvoices(nums.map(n => 'T' + n));
      (d.results || []).forEach(r => {
        const td = cell(String(r.number || '').slice(1));
        if (!td) return;
        const cls = r.state === 'valid' ? 'b-green'
          : (r.state === 'expiring' || r.state === 'revoking') ? 'b-amber'
          : (r.state === 'expired' || r.state === 'revoked') ? 'b-red' : 'b-slate';
        const label = r.state === 'notfound' ? '登録なし' : r.state === 'error' ? '照会失敗' : r.label;
        const tip = r.state === 'notfound' ? '公表データに無し（登録していないか、取消・失効から日が経ったもの）' : String(r.number || '');
        td.innerHTML = `<span class="badge ${cls}" title="${this.esc(tip)}">${this.esc(label)}</span>` +
          (r.on && r.state !== 'valid' ? `<div class="mf">${this.esc(r.on)}</div>` : '');
      });
    } catch (e) {
      nums.forEach(n => { const td = cell(n); if (td) td.innerHTML = `<span class="mf" title="${this.esc(String(e.message || e))}">照会できず</span>`; });
    }
  },

  async hsCopy(num) {
    try {
      await navigator.clipboard.writeText(num);
    } catch (e) {
      // クリップボードの API が使えないとき（http の画面など）は、選んだ文字を写す昔の方法で
      const ta = document.createElement('textarea');
      ta.value = num; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const done = document.execCommand('copy');
      ta.remove();
      if (!done) { this.toast(`写せませんでした。法人番号は ${num} です`); return; }
    }
    this.toast(`法人番号 ${num} を写しました`);
  },

  async hsPick(num) {
    const st = this.hsState;
    const c = ((st.last && st.last.companies) || []).find(x => x.corporateNumber === num);
    // 閉鎖した法人は、確かめの一言を挟む（承継先をたどれるように）
    if (c && c.closeDate && st.closedOk !== num) {
      const msg = this.el('tmk-hs-msg');
      msg.innerHTML = `<div class="alert warn"><div>⚠ この法人は <b>${this.esc(c.closeDate)}</b> に登記記録が閉鎖されています（${this.esc(c.closeCauseLabel || '事由は不明')}）。` +
        (c.successorCorporateNumber ? `承継先の法人番号は <b>${this.esc(c.successorCorporateNumber)}</b> です。` : '') + '</div>' +
        '<div style="display:flex;gap:6px">' +
        (c.successorCorporateNumber ? '<button class="btn btn-sm btn-primary" id="tmk-hs-succ">承継先を探す</button>' : '') +
        '<button class="btn btn-sm" id="tmk-hs-anyway">このまま進む</button><button class="btn btn-sm" id="tmk-hs-cancel">やめる</button></div></div>';
      msg.scrollIntoView({ block: 'nearest' });
      const succ = this.el('tmk-hs-succ');
      if (succ) succ.onclick = () => { msg.innerHTML = ''; this.el('tmk-hs-name').value = c.successorCorporateNumber; this.hsRun(); };
      this.el('tmk-hs-anyway').onclick = () => { st.closedOk = num; msg.innerHTML = ''; this.hsPick(num); };
      this.el('tmk-hs-cancel').onclick = () => { msg.innerHTML = ''; };
      return;
    }
    st.closedOk = null;
    // 会社ごとの入口（C・一覧）：別の会社に登録済みの番号は入れない（ボタンも押せなくしてある・二重登録の止めは保存の時点にもある）
    if ((st.from === 'edit' || st.from === 'bulk') && st.ctx) {
      const x = st.ctx;
      const reg = this.hsRegistered(num);
      if (reg && reg.company_id !== x.cid) {
        this.el('tmk-hs-msg').innerHTML = `<div class="alert warn">この法人番号は登録済みです：${this.esc(reg.official_name)}（二重登録はできません）</div>`;
        return;
      }
      this.el('tmk-ov-hojin').classList.remove('on');
      if (st.from === 'edit') this.hsPutEdit(x, num, c);
      else this.hbAdopt(x.cid, c);
      return;
    }
    this.el('tmk-ov-hojin').classList.remove('on');
    if (st.from === 'new' && this.el('tmk-hojin')) {
      this.el('tmk-hojin').value = num;
      await this.hojinCheck();
      return;
    }
    const reg = this.hsRegistered(num);
    if (reg) { this.openDetail(reg.company_id); return; }
    // 調べるだけの入口から台帳に無い会社を選んだ → 新規登録の②へ進めて、いつもの確認を通す
    this.openChooser();
    await this.chooseMethod('hojin');
    this.el('tmk-hojin').value = num;
    await this.hojinCheck();
  },

  // 入口 C：選んだ番号を会社の詳細の法人番号の欄に入れる（未保存の変更・出所の印は「国税庁API」）
  hsPutEdit(x, num, c) {
    if (!this.detail || this.detail.company.company_id !== x.cid) return;   // 窓を開いているあいだに別の会社へ移っていたら入れない
    const label = TM_ENRICH.badgeLabel('kokuzei');
    this.setApiValue(x.host, x.api, x.f, 'company.corporate_number', num, label);
    x.refreshBadge(x.f);
    if (x.box && x.box.isConnected) {
      x.box.innerHTML = `<span class="badge b-green">入れました</span> ${this.esc(num)}${c && c.name ? '（' + this.esc(c.name) + '）' : ''}。` +
        `「保存」で確定します（出所は「${this.esc(label)}」と記録されます）。 <a href="#" data-hs-edit>もう一度探す</a>`;
      x.box.querySelector('[data-hs-edit]').onclick = e => {
        e.preventDefault();
        this.openHojinSearch({ from: 'edit', ctx: Object.assign({}, x, { current: num, ad: undefined }) });
      };
    }
  },

  // ===== 法人番号の無い会社に候補を当てる（第 2 段・2026-12-07） =====
  // 法人番号が空の有効社（休止・試験の会社と、法人/個人区分＝個人・国内/海外区分＝海外は除く）を社名で国税庁に問い合わせ、
  //   本店所在地と照らして候補を並べる。🔴候補は人が選ぶ（自動では入れない）。反映は CSV 取込と同じ経路＝1 社ずつ変更履歴に「(国税庁API)」
  //   問い合わせは 1 社ずつ・間を空ける（API更新チェックと同じ。規約の「短時間における大量アクセス」に当たらないように）
  HB_PAUSE: 350,
  HB_SHOW: 3,          // 1 社に並べる候補の数（残りは「窓で探す」で見る）
  hbState: null,       // { res: {cid: 照会の結果}, pick: {cid: 選んだ法人番号}, busy }。画面を離れても覚えておく

  // 対象の会社を、国税庁で見つかりやすい順に並べて返す（照会も一覧の表示もこの順）
  //   2026-12-07 に本番で確かめた：社名に法人格がある会社は 8 割で候補が出て、空白のある社名（個人の名前など）は 1 社も出なかった。
  //   台帳の順（会社コードの小さい順）のままだと、はじめの 50 社にほとんど候補が出ない
  hbTargets() {
    const list = (this.rows || []).filter(r => !r.is_suspended && !r.is_test && !String(r.corporate_number || '').trim()
      && r.entity_class !== '個人' && r.domestic_class !== '海外');
    const rank = new Map(list.map(r => [r, this.hbRank(r)]));
    const num = v => (/^\d+$/.test(String(v)) ? Number(v) : NaN);
    return list.sort((a, b) => {
      const ia = num(a.company_id), ib = num(b.company_id);
      return rank.get(a) - rank.get(b)
        || (!isNaN(ia) && !isNaN(ib) ? ib - ia : String(b.company_id).localeCompare(String(a.company_id)));   // 同じ中では新しく登録した会社から
    });
  },

  // 0＝社名に法人格（略記も）がある 1＝法人格は無く空白も無い 2＝空白がある・社名なし（空白は支店の名前を落としてから見る）
  hbRank(r) {
    const n = String(r.official_name || '').normalize('NFKC');
    const q = this.hbQueryName(r.official_name);
    if (!q) return 2;
    if (this.HB_ABBR.test(n) || this.hbForms().some(x => n.includes(x))) return 0;
    return /\s/.test(q) ? 2 : 1;
  },

  HB_ABBR: /\((?:株|有|同|資|名|合|一社|一財|公社|公財|特非|医|社福|学|宗|独|財|社)\)/,   // 略記（NFKC の後なので括弧は半角・㈱ も (株) になる）
  hbForms() {
    if (!this._hbForms) this._hbForms = this.CORP_FORMS.map(x => x.normalize('NFKC')).sort((a, b) => b.length - a.length);   // 長いものから外す
    return this._hbForms;
  },

  // 社名を照らし合わせる鍵：法人格・略記・空白・中黒を除き、カタカナをひらがなに寄せる（関数の ntaLooseKey と同じ考え方）
  hbKey(s) {
    let t = String(s || '').normalize('NFKC');
    t = t.replace(new RegExp(this.HB_ABBR.source, 'g'), '');
    this.hbForms().forEach(x => { t = t.split(x).join(''); });
    t = t.replace(/[\s・.,，、。]/g, '').toLowerCase();
    return t.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  },

  // 国税庁には本店の商号しか無い。「○○株式会社 大阪支店」のように空白のあとに付いた支店・営業所の名前は落として送る
  hbQueryName(name) {
    return String(name || '').replace(/[\s　]+\S*(?:支店|支社|営業所|出張所|事業所|工場)$/, '').trim();
  },

  // 台帳の住所 → { pref: '13', prefName: '東京都', city: { code, name, kind } | null }
  //   市区町村は団体コードの表で、住所の書き出しに最も長く合うもの（政令市は区まで合えば区）。都道府県が無ければ登記の所在地から
  hbAddrOf(r) {
    const cc = this.hsCity;
    if (!cc || !r) return null;
    const flat = s => String(s || '').normalize('NFKC').replace(/\s/g, '');
    const pname = flat(r.prefecture), ra = flat(r.registered_address);
    let line = flat(r.address_line);
    let pref = cc.prefs.find(([, n]) => n === pname) || cc.prefs.find(([, n]) => line.startsWith(n));
    if (!pref) pref = cc.prefs.find(([, n]) => ra.startsWith(n));
    if (!pref) return null;
    if (!line && ra.startsWith(pref[1])) line = ra;
    if (line.startsWith(pref[1])) line = line.slice(pref[1].length);
    const find = s => {
      let hit = null;
      (cc.cities[pref[0]] || []).forEach(([code, name, kind]) => {
        if (s && s.startsWith(name) && (!hit || name.length > hit.name.length)) hit = { code, name, kind: kind || 'c' };
      });
      return hit;
    };
    // 「○○郡△△町」は郡を外して引く（団体コードの表の町村名に郡は付いていない）。郡山市のように郡で始まる市はそのまま当たる
    const g = line.replace(/^[^\d郡]{1,5}郡/, '');
    const c1 = find(line), c2 = c1 ? null : find(g);
    const city = c1 || c2;
    const rest = city ? (c1 ? line : g).slice(city.name.length) : '';   // 市区町村より後ろ（町名・番地）
    return { pref: pref[0], prefName: pref[1], city, rest };
  },

  // 町名・番地を比べる形：NFKC・空白なし・頭の「大字」「字」を外す・漢数字の丁目は数字に・丁目／番地／番／号／の と数字の間のハイフンのゆれを「-」に
  //   例「黒石113番地11」「黒石113-11」→ 黒石113-11 ／「吉原三丁目12番16号」→ 吉原3-12-16
  hbStreetKey(s) {
    let t = String(s || '').normalize('NFKC').replace(/\s/g, '').replace(/^(?:大字|字)/, '');
    t = t.replace(/([一二三四五六七八九十]+)丁目/g, (m, k) => this.hbKanjiNum(k) + '丁目');
    t = t.replace(/(\d)[‐‑‒–—―−ー](?=\d)/g, '$1-');
    t = t.replace(/(\d)(?:丁目|番地の|番地|番の|番|号の|号|の)(?=\d)/g, '$1-');
    t = t.replace(/(\d)(?:丁目|番地|番|号)(?!\d)/g, '$1');
    return t.replace(/-+/g, '-');
  },
  hbKanjiNum(k) {   // 一〜九十九（丁目に使う分だけ）
    const d = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    const i = k.indexOf('十');
    if (i < 0) return k.split('').reduce((a, ch) => a * 10 + (d[ch] || 0), 0);
    return (i === 0 ? 1 : d[k[0]] || 0) * 10 + (d[k.slice(i + 1)] || 0);
  },

  // 台帳の住所と候補の本店の、市区町村より後ろ（町名・番地）が同じか。両方に番地の数字があるときだけ比べる。
  //   片方の後ろにビルの名前などが続いても同じとみる（続く字が数字なら別の番地）
  hbStreetHit(ad, c) {
    if (!this.hbSameCity(ad, c)) return false;
    const a = this.hbStreetKey(ad.rest);
    const full = String(c.address || '').normalize('NFKC').replace(/\s/g, '');
    const head = (String(c.prefectureName || '') + String(c.cityName || '')).normalize('NFKC').replace(/\s/g, '');
    const b = this.hbStreetKey(full.startsWith(head) ? full.slice(head.length) : '');
    if (!/\d/.test(a) || !/\d/.test(b)) return false;
    const pre = (x, y) => x.startsWith(y) && !/\d/.test(x.charAt(y.length));
    return a === b || pre(b, a) || pre(a, b);
  },

  // 社名の法人格（略記は正式な名前に直す）。無ければ null
  HB_ABBR_MAP: { 株: '株式会社', 有: '有限会社', 同: '合同会社', 資: '合資会社', 名: '合名会社', 一社: '一般社団法人', 一財: '一般財団法人',
    公社: '公益社団法人', 公財: '公益財団法人', 特非: '特定非営利活動法人', 医: '医療法人', 社福: '社会福祉法人', 学: '学校法人', 宗: '宗教法人',
    独: '独立行政法人', 財: '財団法人', 社: '社団法人' },
  hbFormOf(s) {
    const n = String(s || '').normalize('NFKC');
    const a = n.match(this.HB_ABBR);
    if (a) return this.HB_ABBR_MAP[a[0].slice(1, -1)] || null;
    return this.hbForms().find(x => n.includes(x)) || null;
  },

  // 候補の本店が台帳の市区町村と同じか（同じ名前の区が別の市にあるので、都道府県もそろえて見る）
  hbSameCity(ad, c) {
    if (!ad || !ad.city || String(c.prefectureName || '') !== ad.prefName) return false;
    const cn = String(c.cityName || '');
    return cn === ad.city.name || cn.endsWith(ad.city.name) || (ad.city.kind === 'd' && cn.startsWith(ad.city.name));
  },

  // 一致の印と並びの点（社名 4／旧商号 2 ＋ 番地まで 3／市区町村 2／都道府県 1 ＋ 法人格も同じ 1 − 閉鎖 3）
  hbMatch(r, ad, c) {
    const q = this.hbQueryName(r.official_name);
    const k = this.hbKey(q);
    const nameHit = !!k && this.hbKey(c.name) === k;
    const oldHit = !nameHit && !!k && (c.oldNames || []).some(o => this.hbKey(o) === k);
    const sameCity = this.hbSameCity(ad, c);
    const samePref = !!ad && String(c.prefectureName || '') === ad.prefName;
    const streetHit = sameCity && this.hbStreetHit(ad, c);
    const form = this.hbFormOf(q);
    const formHit = !!form && form === this.hbFormOf(c.name);
    const score = (nameHit ? 4 : oldHit ? 2 : 0) + (streetHit ? 3 : sameCity ? 2 : samePref ? 1 : 0) + (formHit ? 1 : 0) - (c.closeDate ? 3 : 0);
    return { nameHit, oldHit, sameCity, samePref, streetHit, formHit, hasAddr: !!ad, score };
  },

  // 強い一致（「強い一致だけ選ぶ」で選ぶ候補）：社名が一致し（閉鎖は除く）、番地まで同じ候補が 1 社だけ。
  //   番地まで同じ候補が無ければ、市区町村（台帳に市区町村が無ければ都道府県）が同じ候補が 1 社だけ。台帳に住所が無ければ無し
  hbStrong(ad, all) {
    if (!ad) return null;
    const ok = all.filter(x => x.m.nameHit && !x.c.closeDate);
    const st = ok.filter(x => x.m.streetHit);
    if (st.length) return st.length === 1 ? st[0] : null;
    const loc = ok.filter(x => (ad.city ? x.m.sameCity : x.m.samePref));
    return loc.length === 1 ? loc[0] : null;
  },

  async renderHojinBulk() {
    const wrap = this.el('tmk-wrap');
    if (!wrap || this.rows === null) return;
    this.el('tmk-title').textContent = this.TITLES.hojin;
    const st = this.hbState || (this.hbState = { res: {}, pick: {}, busy: false });
    await TM_ENRICH.probe();
    try { await this.hsLoadCity(); } catch (e) { /* 表が読めなくても社名だけで探せる（所在地の照らし合わせが無くなるだけ） */ }
    if (this.view !== 'hojin') return;
    const on = TM_ENRICH.available('kokuzei');
    const all = this.hbTargets();
    const blank = (this.rows || []).filter(r => !r.is_suspended && !r.is_test && !String(r.corporate_number || '').trim()).length;
    const done = all.filter(r => st.res[r.company_id]).length;
    wrap.innerHTML =
      '<div class="sub">法人番号が空の会社に、国税庁の候補を当てます。社名で問い合わせ、本店所在地と照らして並べます。' +
      '<b>候補は人が選んで反映します（自動では入れません）。</b></div>' +
      (on ? '' : `<div class="alert warn">国税庁に接続できません（${this.esc(TM_ENRICH.status.kokuzei.reason)}）。接続すると探せます。</div>`) +
      '<div class="fcard" style="margin-bottom:12px"><h4>対象</h4>' +
        `<div class="mf" style="font-size:11.5px;margin-bottom:8px">法人番号が空の有効社 <b>${all.length}社</b>` +
        (blank > all.length ? `（法人/個人区分が「個人」・国内/海外区分が「海外」の ${blank - all.length}社は除く）` : '') +
        `・照会済み ${done}社。見つかりやすい会社から照会します（社名に法人格がある会社が先、空白のある社名は最後）。1 社に 1〜2 秒かかります。</div>` +
        '<div class="tool" style="margin-bottom:0">' +
          '<select class="inp" id="tmk-hb-limit"><option value="20">20社ずつ</option><option value="50" selected>50社ずつ</option><option value="100">100社ずつ</option></select>' +
          `<button class="btn btn-primary" id="tmk-hb-run" ${on && !st.busy && done < all.length ? '' : 'disabled'}>🔎 候補を探す（まだの会社から）</button>` +
          `<span class="mf" id="tmk-hb-prog" style="font-size:11.5px">${st.busy ? '照会中…' : ''}</span>` +
        '</div></div>' +
      '<div id="tmk-hb-result"></div>';
    this.el('tmk-hb-run').onclick = () => this.hbRun();
    this.hbRenderResult();
  },

  async hbRun() {
    const st = this.hbState;
    if (!st || st.busy) { this.toast('照会中です。終わるまでお待ちください'); return; }
    const limit = +((this.el('tmk-hb-limit') || {}).value || 50);
    const targets = this.hbTargets().filter(r => !st.res[r.company_id]).slice(0, limit);
    if (!targets.length) { this.toast('まだ照会していない会社はありません'); return; }
    st.busy = true;
    const btn = this.el('tmk-hb-run');
    if (btn) btn.disabled = true;
    let n = 0;
    try {
      for (const r of targets) {
        if (this.view !== 'hojin') break;   // 画面を離れたら止める（照会した分の結果は残る）
        n++;
        const prog = this.el('tmk-hb-prog');
        if (prog) prog.textContent = `照会中… ${n} / ${targets.length}社`;
        st.res[r.company_id] = await this.hbSearchOne(r);
        if (n % 10 === 0) this.hbRenderResult();
        await new Promise(res => setTimeout(res, this.HB_PAUSE));
      }
    } finally {
      st.busy = false;
    }
    if (this.view === 'hojin') this.renderHojinBulk();
  },

  // 1 社ぶんの照会：社名（前方一致・旧商号も・閉鎖も）で全国。全国では多すぎて切れたとき（エラー180・関数の 200 社の上限・国税庁の続きのページ）は、
  //   台帳の市区町村（無ければ都道府県）でも引いて足す＝同じ名前の会社が多くても、台帳の所在地の会社を取りこぼさない（1 社に最大 2 回）
  async hbSearchOne(r) {
    const ad = this.hbAddrOf(r);
    const base = { name: this.hbQueryName(r.official_name), mode: '1', change: '1', close: '1' };
    const cut = d => d.ok === false || !!d.truncated || Number(d.divideSize || 1) > 1;
    try {
      const d = await TM_ENRICH.searchHojin(base);
      if (d.ok === false && d.reason !== 'too_many') return { state: d.reason === 'params' ? 'none' : 'error', message: d.message || '' };
      let pool = d.ok === false ? [] : (d.companies || []);
      let local = '';
      if (cut(d) && ad) {
        const where = !ad.city ? { pref: ad.pref }
          : ad.city.kind === 'd' ? { pref: ad.pref, cityPrefix: ad.city.name }   // 政令市の「市」のコードは国税庁で 0 件＝都道府県で引いて市の名前で絞る
          : { city: ad.city.code };
        await new Promise(res => setTimeout(res, this.HB_PAUSE));
        const d2 = await TM_ENRICH.searchHojin(Object.assign({}, base, where));
        if (d2.ok !== false) {
          local = ad.prefName + (ad.city ? ad.city.name : '');
          const seen = new Set(pool.map(c => c.corporateNumber));
          pool = pool.concat((d2.companies || []).filter(c => !seen.has(c.corporateNumber)));
        } else if (d.ok === false) {
          return { state: d2.reason === 'too_many' ? 'many' : 'error', message: d2.message || '' };
        }
      }
      if (d.ok === false && !local) return { state: 'many', message: d.message || '' };
      const all = pool.filter(c => !c.hihyoji).map(c => ({ c, m: this.hbMatch(r, ad, c) }));
      const strong = this.hbStrong(ad, all);
      // 強い一致を先頭に、あとは点の高い順（同点は国税庁の並び＝存続が先・今の商号が当たるものが先のまま）
      all.sort((a, b) => (Number(b === strong) - Number(a === strong)) || (b.m.score - a.m.score));
      return { state: all.length ? 'ok' : 'none', total: all.length, more: cut(d), local,
        cands: all.slice(0, this.HB_SHOW), strong: strong ? strong.c.corporateNumber : null };
    } catch (e) {
      return { state: 'error', message: String(e.message || e) };
    }
  },

  hbRenderResult() {
    const box = this.el('tmk-hb-result');
    const st = this.hbState;
    if (!box || !st) return;
    const rows = this.hbTargets().filter(r => st.res[r.company_id]);
    if (!rows.length) { box.innerHTML = ''; return; }
    const cnt = { ok: 0, none: 0, many: 0, error: 0 };
    rows.forEach(r => { cnt[st.res[r.company_id].state] += 1; });
    const badge = (cls, t) => `<span class="badge ${cls}">${t}</span>`;
    const groups = rows.map(r => {
      const cid = r.company_id, res = st.res[cid];
      const tera = (this.codesByCid[cid] || {}).tera || '';
      const addr = [r.prefecture, r.address_line].filter(Boolean).join('');
      const pick = st.pick[cid] || '';
      const cands = res.state === 'ok' ? res.cands : [];
      const moreN = Math.max(0, (res.total || 0) - cands.length);
      const co = `<td class="hb-co" rowspan="${Math.max(cands.length + (moreN ? 1 : 0), 1)}">` +
        `<div>${tera ? `<span class="mono">${this.esc(tera)}</span> ` : ''}<a href="#" data-hb-open="${this.esc(cid)}">${this.esc(r.official_name || '（社名なし）')}</a></div>` +
        `<div class="mf">${addr ? this.esc(addr) : '（台帳に本社住所なし）'}</div>` +
        (res.local ? `<div class="mf">（全国では多すぎるため ${this.esc(res.local)} でも照会）</div>` : '') +
        `<div class="hb-ops"><label><input type="radio" name="hb-${this.esc(cid)}" value="" ${pick ? '' : 'checked'}> 選ばない</label>` +
        `<button class="btn btn-sm" data-hb-win="${this.esc(cid)}">窓で探す</button></div></td>`;
      if (!cands.length) {
        const why = res.state === 'none' ? '候補なし（社名を変えて探すときは「窓で探す」）'
          : res.state === 'many' ? '候補が多すぎます。「窓で探す」で所在地を絞ってください'
          : `照会できませんでした：${this.esc(res.message || '')}`;
        return `<tbody class="hb-grp"><tr>${co}<td colspan="6" class="mf">${why}</td></tr></tbody>`;
      }
      const lines = cands.map((x, i) => {
        const c = x.c, m = x.m, num = c.corporateNumber;
        const reg = this.hsRegistered(num);
        const marks = [
          m.nameHit ? badge('b-green', '社名が一致') : m.oldHit ? badge('b-amber', '旧商号が一致') : '',
          m.streetHit ? badge('b-green', '番地まで同じ') : m.sameCity ? badge('b-green', '市区町村が同じ')
            : m.samePref ? badge('b-slate', '都道府県が同じ') : m.hasAddr ? badge('b-amber', '所在地が違う') : '',
          x.byWin ? badge('b-slate', '窓で選んだ') : '',
        ].join('');
        const state = c.closeDate ? `${badge('b-red', '閉鎖')}<div class="mf">${this.esc(c.closeDate)} ${this.esc(c.closeCauseLabel || '')}</div>` : badge('b-green', '存続');
        const old = (c.oldNames || []).length ? `<div class="hs-old">旧商号：${c.oldNames.map(o => this.esc(o)).join('／')}</div>` : '';
        const radio = reg
          ? `<input type="radio" disabled title="別の会社（${this.esc(reg.official_name)}）に登録済みです">`
          : `<input type="radio" name="hb-${this.esc(cid)}" value="${this.esc(num)}" ${pick === num ? 'checked' : ''}>`;
        return `<tr class="${pick === num ? 'hb-on' : ''}">` + (i === 0 ? co : '') +
          `<td class="hb-pick">${radio}</td><td class="mono">${this.esc(num)}</td>` +
          `<td><b>${this.esc(c.name || '')}</b>${old}${reg ? `<div class="mf">登録済み：${this.esc(reg.official_name)}</div>` : ''}</td>` +
          `<td>${this.esc(c.address || '')}</td><td>${marks}</td><td>${state}</td></tr>`;
      }).join('');
      const more = moreN ? `<tr><td colspan="6" class="mf">ほか ${moreN} 社${res.more ? '以上' : ''}（「窓で探す」で見られます）</td></tr>` : '';
      return `<tbody class="hb-grp">${lines}${more}</tbody>`;
    }).join('');
    box.innerHTML =
      `<div class="hs-sum"><b>照会済み ${rows.length}社</b> <span class="mf">候補あり ${cnt.ok}社・候補なし ${cnt.none}社` +
        (cnt.many ? `・多すぎる ${cnt.many}社` : '') + (cnt.error ? `・照会できず ${cnt.error}社` : '') + '</span></div>' +
      '<div class="tblwrap"><table class="tbl hb-tbl"><thead><tr><th>台帳の会社</th><th>選ぶ</th><th>法人番号</th><th>商号</th><th>本店所在地</th><th>一致</th><th>状態</th></tr></thead>' +
      groups + '</table></div>' +
      '<div class="savebar" style="margin-top:14px">' +
        '<span id="tmk-hb-count"></span>' +
        '<span class="mf" style="font-size:11px" title="番地まで同じ候補が 1 社だけ。番地まで同じ候補が無ければ、市区町村（台帳に市区町村が無ければ都道府県）が同じ候補が 1 社だけ。閉鎖した会社と、別の会社に登録済みの番号は選びません">' +
          '強い一致＝社名が一致し、所在地も台帳と合う候補が 1 社だけ</span>' +
        '<span style="flex:1"></span>' +
        '<button class="btn" id="tmk-hb-strong">強い一致だけ選ぶ</button>' +
        '<button class="btn" id="tmk-hb-clear">選択を外す</button>' +
        '<button class="btn btn-primary" id="tmk-hb-apply">💾 選んだ番号を反映</button>' +
      '</div>';
    const upd = () => {
      const n = this.hbTargets().filter(r => st.pick[r.company_id]).length;
      const el = this.el('tmk-hb-count');
      if (el) el.textContent = `${n}社を選択中`;
    };
    box.querySelectorAll('input[type=radio][name^="hb-"]').forEach(rb => rb.addEventListener('change', () => {
      const cid = rb.name.slice(3);
      if (rb.value) st.pick[cid] = rb.value; else delete st.pick[cid];
      const grp = rb.closest('tbody');
      if (grp) grp.querySelectorAll('tr').forEach(tr => tr.classList.toggle('hb-on', !!tr.querySelector('input[type=radio]:checked:not([value=""])')));
      upd();
    }));
    box.querySelectorAll('[data-hb-open]').forEach(a => { a.onclick = e => { e.preventDefault(); this.openDetail(a.dataset.hbOpen); }; });
    box.querySelectorAll('[data-hb-win]').forEach(b => {
      b.onclick = () => {
        const r = (this.rows || []).find(x => x.company_id === b.dataset.hbWin);
        if (!r) return;
        this.openHojinSearch({ from: 'bulk', ctx: { cid: r.company_id, name: this.hbQueryName(r.official_name),
          pref: r.prefecture, line: r.address_line, reg: r.registered_address, current: '' } });
      };
    });
    this.el('tmk-hb-strong').onclick = () => this.hbSelectStrong();
    this.el('tmk-hb-clear').onclick = () => { st.pick = {}; this.hbRenderResult(); };
    this.el('tmk-hb-apply').onclick = () => this.hbApply();
    upd();
  },

  // 「強い一致だけ選ぶ」：人が押したときだけ選ぶ（反映は下見の窓で確かめてから）
  hbSelectStrong() {
    const st = this.hbState;
    let n = 0;
    this.hbTargets().forEach(r => {
      const res = st.res[r.company_id];
      if (!res || res.state !== 'ok' || !res.strong || this.hsRegistered(res.strong)) return;
      st.pick[r.company_id] = res.strong;
      n++;
    });
    this.hbRenderResult();
    this.toast(n ? `${n}社に強い一致の候補を選びました。反映の前に確かめてください` : '強い一致の候補はありませんでした');
  },

  hbApply() {
    const st = this.hbState;
    const f = this.fieldByNo(6);   // 法人番号(13桁)
    const label = TM_ENRICH.badgeLabel('kokuzei');
    const errs = [], changes = [], byNum = {};
    this.hbTargets().forEach(r => {
      const num = st.pick[r.company_id];
      if (!num) return;
      const reg = this.hsRegistered(num);
      if (reg) { errs.push(`・${r.official_name}: ${num} は ${reg.official_name} に登録済みです`); return; }
      if (byNum[num]) { errs.push(`・${num} を 2 社（${byNum[num]}・${r.official_name}）に選んでいます`); return; }
      byNum[num] = r.official_name;
      changes.push({ cid: r.company_id, name: r.official_name, f, oldV: r.corporate_number || null, newV: num, src: label });
    });
    if (errs.length) { alert('次の選び方では反映できません。選び直してください。\n\n' + errs.join('\n')); return; }
    if (!changes.length) { this.toast('反映する番号が選ばれていません'); return; }
    // CSV 取込と同じ経路で入れる（下見の窓 → 適用で 1 社ずつ変更履歴に「(国税庁API)」）
    this.showCsvPreview(changes, [], label, null, '法人番号の反映');
  },

  // 窓（一覧の「窓で探す」）で選んだ候補を、その会社の候補に加えて選んだ状態にする
  hbAdopt(cid, c) {
    const st = this.hbState;
    const r = (this.rows || []).find(x => x.company_id === cid);
    if (!st || !r || !c) return;
    let res = st.res[cid];
    if (!res || res.state !== 'ok') res = st.res[cid] = { state: 'ok', total: 0, more: false, local: '', cands: [], strong: null };
    if (!res.cands.some(x => x.c.corporateNumber === c.corporateNumber)) {
      res.cands = [{ c, m: this.hbMatch(r, this.hbAddrOf(r), c), byWin: true }].concat(res.cands);
      res.total = Math.max(res.total || 0, res.cands.length);
    }
    st.pick[cid] = c.corporateNumber;
    if (this.view === 'hojin') this.hbRenderResult();
    this.toast(`${r.official_name} に ${c.corporateNumber} を選びました（まだ反映していません）`);
  },

  // Sansan名刺から採った値の「確からしさ」を人に伝える文言を組み立てる。
  // 🔴同じ会社に支店の名刺が混ざるため、黙って1つ選ぶのは危険。何枚から選んだかを必ず見せる。
  sansanNotice(raw) {
    if (!raw || !raw._matched) return null;
    const parts = [`名刺${raw._matched}枚が該当`];
    if (raw._addressVariants > 1) {
      parts.push(`住所が${raw._addressVariants}種類あり、最も多い1件（${raw._pickedCount}枚）を採用しました`);
      if (raw._otherAddresses && raw._otherAddresses.length) {
        parts.push('他の候補: ' + raw._otherAddresses.join(' / '));
      }
      parts.push('🔴支店の住所が混ざることがあります。本社住所かどうか確認してください');
    }
    return parts.join('。');
  },

  // TM_ENRICH の {項目No: 値} → 新規フォームの {col: 値}
  // 複数列にまたがる項目（社名カナ・本社住所など）は先頭列に入れる（分割は人が直す前提）
  // APIの取得値（項目No→値）を編集パスへ展開する。
  // 複数列の項目（本社住所・社名カナ）は splitValue で列ごとに分解（半角カナは自動変換）。
  enrichToCols(values) {
    const out = {};
    Object.keys(values).forEach(no => {
      const f = this.fieldByNo(+no);
      if (!f) return;
      const plan = this.editPlan(f);   // 承認制・カード系はここで null ＝ 自動で入れない
      if (!plan) return;
      if (plan.kind === 'multi' && this.SPLIT_COLS[f.no]) {
        this.splitValue(f, values[no]).forEach(part => { out[`company.${part.col}`] = part.val; });
        return;
      }
      if (plan.kind === 'single') out[plan.path] = values[no];
    });
    return out;
  },

  // 経路①: Sansan から取得して新規フォームへ（接続済みのときだけ到達する）
  //   provider='sansan_open' … 会社名で名刺を検索（APIキー1本の方）
  //   provider='sansan'      … SOC/法人番号で Data Hub を引く
  async sansanFetch(provider) {
    const v = (this.el('tmk-soc').value || '').trim();
    const isOpen = provider === 'sansan_open';
    if (isOpen) {
      if (v.length < 2) { alert('会社名を入力してください（2文字以上）。'); return; }
    } else if (!/^\d{13}$/.test(v)) {
      alert('SOC または 法人番号を13桁で入力してください。'); return;
    }
    this.enrichNotice = null;
    const btn = this.el('tmk-soc-go');
    if (btn) { btn.disabled = true; btn.textContent = '取得中…'; }
    let prefill = {}, note = null;
    try {
      const params = isOpen ? { name: v } : { soc: v, corporateNumber: v };
      const got = await TM_ENRICH.fetchCompany(provider, params);
      if (got) {
        prefill = this.enrichToCols(got.values);
        this.enrichNotice = this.sansanNotice(got.raw);
        note = `${TM_ENRICH.PROVIDERS[provider].label} から ${Object.keys(got.values).length}項目を取得しました（内容を確認してください）`;
      } else {
        note = '該当する名刺が見つかりませんでした。手入力で登録できます';
      }
    } catch (e) {
      note = 'Sansan の取得に失敗しました: ' + String(e.message || e);
    }
    if (btn) { btn.disabled = false; btn.textContent = 'Sansanから取得'; }
    this.el('tmk-ov-chooser').classList.remove('on');
    // 会社名は検索語をそのまま初期値に（取得できていれば上書きされる）
    if (isOpen && !prefill['company.official_name']) prefill['company.official_name'] = v;
    this.startNew('sansan', prefill);
    // API由来の値に印を付ける（出所バッジが「Sansan API」になる）
    const apLabel = 'Sansan API';
    this.apiPrefill = {};
    Object.keys(prefill).forEach(c => { this.apiPrefill[c] = { val: prefill[c], label: apLabel }; });
    if (isOpen) delete this.apiPrefill['company.official_name'];   // 検索語の初期値はAPI値ではない
    this.renderNewFields();
    if (note) this.toast(note);
  },

  async quickSave() {
    const name = (this.el('tmk-qname') || {}).value || '';
    if (!name.trim()) { alert('正式社名は必須です。'); return; }
    const types = [...document.querySelectorAll('#tmk-chooser-extra .tc.on')].map(b => b.dataset.qt);
    const qt = this.el('tmk-qtera');   // tera の取引先コードも自動で振る（既定はオン・2026-12-09）
    this.el('tmk-ov-chooser').classList.remove('on');
    await this.insertCompany({ official_name: name.trim() }, types, 'quick', {}, [], { teraAuto: !qt || qt.checked });
  },

  startDup() {
    if (!this.detail || !this.detail.company.company_id) return;
    const d = this.detail;
    const OMIT = ['company_id', 'official_name', 'name_kana', 'name_kana_half', 'name_half', 'corporate_number',
      'representative_name', 'search_name_normalized', 'search_rep_normalized', 'sansan_soc',
      'postal_code', 'prefecture', 'address_line', 'building', 'registered_address', 'phone', 'fax', 'website_url',
      'invoice_reg_number', 'invoice_status', 'invoice_registered_on', 'invoice_expired_on', 'is_suspended', 'suspend_reason', 'suspend_merged_into',
      'trade_end_on', 'last_trade_on', 'registration_stage', 'data_source', 'remarks',
      'created_at', 'created_by', 'updated_at', 'updated_by'];
    const seed = {};
    Object.keys(d.company || {}).forEach(k => {
      if (OMIT.indexOf(k) < 0 && d.company[k] !== null) seed['company.' + k] = d.company[k];
    });
    ['company_billing', 'company_subcontractor', 'company_customer', 'company_scrap'].forEach(t => {
      const r = (d[t] || [])[0];
      if (r) Object.keys(r).forEach(k => {
        if (k === 'company_id' || r[k] === null) return;
        if (typeof r[k] === 'object') {   // JSONB（送付先）はキーごとのパスに分解して複製
          Object.keys(r[k]).forEach(jk => { if (r[k][jk] != null) seed[`${t}.${k}#${jk}`] = r[k][jk]; });
          return;
        }
        seed[t + '.' + k] = r[k];
      });
    });
    const types = this.detailTypes();
    this.startNew('dup', {}, seed, types, d.company.official_name);
  },

  startNew(method, prefillCols, dupSeed, types, dupFrom) {
    if (!this.guardUnsaved()) return;
    this.apiPrefill = null;   // APIから来た値の印（sansanFetch/hojinCheck が設定する）
    this.isNew = true;
    this.newMethod = method;
    this.dupFrom = dupFrom || null;
    this.dupSeed = dupSeed || null;
    this.newTypes = (types || []).slice();
    this.newVals = {};
    this.autoNew = {};
    this.newTeraAuto = true;   // tera の取引先コードは、登録のときに自動で振る（#60 の欄の横のチェックで外せる・2026-12-09）
    // プレフィル（法人番号・複製値）を入力値として持つ
    Object.keys(prefillCols || {}).forEach(col => { this.newVals[col] = String(prefillCols[col]); });
    Object.keys(dupSeed || {}).forEach(col => {
      const v = dupSeed[col];
      this.newVals[col] = v === true ? 'true' : v === false ? 'false' : String(v);
    });
    this.view = 'new';
    this.markNav();
    this.renderNew();
    const scroller = document.scrollingElement || document.documentElement;
    scroller.scrollTop = 0;
  },

  newFields() {
    // モックの新規と同じ: 共通(*)＋選択種別のブロック
    return TM_META.FIELDS.filter(f => f.types.includes('*') || (() => {
      const blocks = new Set();
      this.newTypes.forEach(t => (TM_META.TYPE_BLOCKS[t] || []).forEach(b => blocks.add(b)));
      return blocks.has(f.block);
    })());
  },

  renderNew() {
    const wrap = this.el('tmk-wrap');
    if (!wrap) return;
    this.el('tmk-title').textContent = '新規登録・編集';
    wrap.innerHTML = `
    <button class="btn btn-ghost btn-sm" id="tmk-back" style="margin-bottom:10px">← 一覧へ</button>
    <div class="grid2">
     <div>
      <div class="sec"><h3>① 種別と入力経路 <span class="badge b-slate">${this.esc(this.NEW_METHOD_LABELS[this.newMethod] || '')}</span></h3>
        <div class="mf" style="font-size:11.5px;margin-bottom:8px">${
          this.newMethod === 'sansan' ? (TM_ENRICH.available('sansan') || TM_ENRICH.available('sansan_open')
              ? '名刺（Sansan）から取得した内容を確認して登録します。' : 'Sansan API が未接続のため手入力です。')
          : this.newMethod === 'hojin' ? (TM_ENRICH.available('kokuzei')
              ? '法人番号から登録します。国税庁 法人番号Web-API（登記ベース）で商号・住所などを埋めました。内容を確認してください。'
              : TM_ENRICH.available('gbizinfo') ? '法人番号から登録します。gBizINFO で商号・住所などを埋めました。内容を確認してください。'
              : '法人番号から登録します。外部APIが未接続のため手入力です。')
          : this.newMethod === 'dup' ? `「${this.esc(this.dupFrom || '')}」の枠組みを複製しました。固有情報だけ入れ替えてください。`
          : '社名だけで下書き登録できます。'}</div>
        ${this.enrichNotice ? `<div class="alert warn" style="font-size:11px;margin:0">${this.esc(this.enrichNotice)}</div>` : ''}
        <div style="font-size:11px;font-weight:700;color:var(--mf2);margin-bottom:4px">取引先種別（選ぶと必要な欄だけ表示）</div>
        <div class="typechips" id="tmk-ntypes">${TM_META.TYPES.map(t => `<button class="tc ${this.newTypes.includes(t) ? 'on' : ''}" data-nt="${this.esc(t)}">${this.esc(t)}</button>`).join('')}</div>
      </div>
      ${this.fmtBarHtml()}
      <div id="tmk-nfields"></div>
      <div style="display:flex;gap:8px;margin-top:14px">
        <button class="btn" id="tmk-ncancel">キャンセル</button>
        <span style="flex:1"></span>
        <button class="btn btn-primary" id="tmk-nsave" ${this.busy ? 'disabled' : ''}>${this.busy ? '登録中…' : '💾 申請中として登録'}</button>
      </div>
     </div>
     <div>
      <div class="sec"><h3>外部APIからの取得</h3><div class="mf" style="font-size:11px;margin-bottom:8px">会社情報を自動で埋める取得元。未接続でも手入力で登録できます</div>
        <div id="tmk-enrich-status">${TM_ENRICH.statusHtml()}</div></div>
      <div class="sec"><h3>登録後に必要な作業</h3><div class="mf" style="font-size:11px;margin-bottom:8px">🔴自動配信はありません。承認後、各システムへは<b>人が手で登録</b>します（API配信は今回スコープ外）</div>${
        this.SYSLINK.map(s => `<div class="slink"><span class="nm2">${this.esc(s.name)}</span>${s.mode === 'manual' ? '<span class="badge b-amber">要・手動登録</span>' : '<span class="badge b-slate">対象外（今後）</span>'}</div>`).join('')}</div>
     </div>
    </div>`;
    this.el('tmk-back').onclick = () => { if (this.guardUnsaved()) { this.isNew = false; this.go('list'); } };
    this.el('tmk-ncancel').onclick = () => { if (this.guardUnsaved()) { this.isNew = false; this.go('list'); } };
    this.el('tmk-nsave').onclick = () => this.saveNew();
    this.el('tmk-ntypes').querySelectorAll('[data-nt]').forEach(b => b.onclick = () => {
      const t = b.dataset.nt;
      const i = this.newTypes.indexOf(t);
      if (i >= 0) this.newTypes.splice(i, 1); else this.newTypes.push(t);
      b.classList.toggle('on');
      this.renderNewFields();
      this.refreshNewAi();
    });
    const bar = wrap;
    this.wireFmtBar(bar, () => this.renderNewFields());
    this.renderNewFields();
    // プレフィル済み（法人番号経路・複製）でも自動判定を効かせる。埋まったら描き直して反映
    this.syncAutoJudgeNew(null, null);
    this.renderNewFields();
    this.refreshNewAi();
  },

  renderNewFields() {
    const host = this.el('tmk-nfields');
    if (!host) return;
    this.renderFieldsGeneric(host, this.newFields(), this.newApi());
  },

  // 新規画面の項目値（複数欄は結合表示）。#53は種別チップの選択を映す
  newFieldValue(f) {
    if (f.no === 53) return this.newTypes.join('・');
    return this.fieldPaths(f).map(p => this.newVals[p])
      .filter(v => v !== undefined && String(v).trim() !== '').join(' ／ ');
  },
  newApi() {
    return {
      get: p => this.newVals[p] !== undefined ? this.newVals[p] : '',
      set: (f, p, val) => {
        if (String(val).trim() === '') delete this.newVals[p]; else this.newVals[p] = val;
        this.syncAutoJudgeNew(f, p);
        this.refreshNewAi();
      },
      val: f => this.newFieldValue(f),
      srcOf: f => {
        // 実際の出所主義（2026-08-26整理）: 値が無い欄に「Sansanから取れる予定」の予告は出さない
        if (f.approval) return ['lock', '🔒承認'];
        if (f.no === 1) return ['code', 'コード'];
        if (f.no === 53) return this.newTypes.length ? ['edit', '手入力'] : ['none', '—'];
        if (f.no === 60 && this.teraAutoOn()) return ['auto', '自動採番'];   // 登録のときに DB が振る（2026-12-09）
        const paths = this.fieldPaths(f);
        const filled = paths.filter(p => this.newVals[p] !== undefined && String(this.newVals[p]).trim() !== '');
        if (!filled.length) return ['none', '—'];
        // APIから取得してプレフィルされた値（未編集）→「○○ API」
        if (this.apiPrefill) {
          const hit = filled.find(p => this.apiPrefill[p] && String(this.apiPrefill[p].val) === String(this.newVals[p]));
          if (hit) return ['api', this.apiPrefill[hit].label];
        }
        // 自動判定で入った値（人が触っていない）→「自動判定」
        if (filled.some(p => this.autoNew[p] !== undefined && String(this.autoNew[p]) === String(this.newVals[p])))
          return ['auto', '自動判定'];
        if (this.dupSeed && filled.some(p => this.dupSeed[p] !== undefined && String(this.dupSeed[p]) === String(this.newVals[p]))) return ['mig', '複製'];
        return ['edit', '手入力'];
      },
      types: () => this.newTypes.slice(),
      setTypes: null,   // 新規は上の種別チップで選ぶ
    };
  },

  // 新規登録の画面の入力チェックの枠は 2026-11-02 に撤去（#tmk-nai は無い＝何もしない）
  refreshNewAi() {
    const a = this.el('tmk-nai');
    if (a) a.innerHTML = this.aiHtml(f => this.newFieldValue(f), this.newTypes);
  },

  // 新規登録フォーム: 社名・法人番号・住所を入れた時点で、空欄の区分を自動で埋める。
  // 🔴再描画はしない（入力中にフォーカスを奪わないため）。対象欄のDOMとバッジだけを直接更新する。
  syncAutoJudgeNew(f, changedPath) {
    const host = this.el('tmk-nfields');
    if (!host) return;
    // 人が区分そのものを触った → その欄は以後、自動判定で上書きしない
    if (f && this.AUTO_BY_NO[f.no]) { delete this.autoNew[changedPath]; return; }
    Object.keys(this.AUTO_BY_NO).forEach(noStr => {
      const no = Number(noStr);
      const fd = this.fieldByNo(no);
      const plan = fd && this.editPlan(fd);
      if (!plan || !plan.path) return;
      const path = plan.path;
      const cur = this.newVals[path];
      const curStr = cur === undefined || cur === null ? '' : String(cur);
      const isAuto = this.autoNew[path] !== undefined && String(this.autoNew[path]) === curStr;
      if (curStr.trim() !== '' && !isAuto) return;      // 人が入れた値は触らない
      const j = this.autoJudge(no, p => (this.newVals[p] === undefined ? '' : this.newVals[p]));
      const next = j ? j.val : '';
      if (curStr === next) return;
      if (next === '') { delete this.newVals[path]; delete this.autoNew[path]; }
      else { this.newVals[path] = next; this.autoNew[path] = next; }
      const el = host.querySelector(`[data-path="${CSS.escape(path)}"]`);
      if (el) el.value = next;
      const badge = host.querySelector(`.src[data-src="${CSS.escape(fd.col)}"]`);
      if (badge) { const [sc, sl] = this.newApi().srcOf(fd); badge.className = 'src ' + sc; badge.textContent = sl; }
    });
  },

  async saveNew() {
    if (this.busy || !this.isNew) return;
    const errs = [];
    const coVals = {};
    const subTables = {};   // 1社1行テーブル（JSONBは列単位のオブジェクトに組む）
    const keyedRows = [];   // system_code / permit_license の行
    Object.keys(this.newVals).forEach(path => {
      const meta = this.pathMeta(path);
      if (!meta) return;
      const msg = this.inputErrorDt(meta.dtype, this.newVals[path]);
      if (msg) { errs.push(`・${meta.label}: ${msg}`); return; }
      const v = this.normInDt(meta.dtype, this.newVals[path], meta.norm);
      if (v === null) return;
      const p = this.parsePath(path);
      if (p.jsonKey) {
        const t = (subTables[p.table] = subTables[p.table] || {});
        (t[p.column] = t[p.column] || {})[p.jsonKey] = v;
      } else if (p.keyVal) {
        let g = keyedRows.find(x => x.table === p.table && x.keyVal === p.keyVal);
        if (!g) { g = { table: p.table, keyCol: p.keyCol, keyVal: p.keyVal, patch: {} }; keyedRows.push(g); }
        g.patch[p.column] = v;
      } else if (p.table === 'company') coVals[p.column] = v;
      else (subTables[p.table] = subTables[p.table] || {})[p.column] = v;
    });
    if (errs.length) { alert('入力を確認してください。\n\n' + errs.join('\n')); return; }
    if (subTables.credit_line && this.CREDIT_GUARD_COLS.some(k => subTables.credit_line[k] != null)) {
      alert('与信（限度額・種類・期限・決裁日・決裁者）は、会社を作ってから詳細の画面で入れてください（根拠を入れるため）。');
      return;
    }
    if (!coVals.official_name) { alert('正式社名は必須です。'); return; }
    if (coVals.corporate_number) {
      const dup = (this.rows || []).find(r => r.corporate_number === coVals.corporate_number);
      if (dup) { alert(`この法人番号は登録済みです：${dup.official_name}\n二重登録はできません。`); return; }
    }
    // tera の取引先コードを自動で振るとき（既定）は、欄に残っていた番号を使わない（2026-12-09）
    const teraAuto = this.teraAutoOn();
    if (teraAuto) { const i = keyedRows.findIndex(g => g.table === 'system_code' && g.keyVal === 'tera'); if (i >= 0) keyedRows.splice(i, 1); }
    if (!confirm(`「${coVals.official_name}」を申請中として登録します。\n\n取引先番号（親コード・5 桁）${teraAuto ? 'と tera の取引先コード（4 桁）' : ''}がハブで採番され、本人以外の admin/accounting の承認で正式登録になります。よろしいですか？`)) return;
    this.busy = true;
    const btn = this.el('tmk-nsave');
    if (btn) { btn.disabled = true; btn.textContent = '登録中…'; }
    const cid = await this.insertCompany(coVals, this.newTypes, this.newMethod, subTables, keyedRows, { teraAuto });
    this.busy = false;
    if (cid === null && btn) { btn.disabled = false; btn.textContent = '💾 申請中として登録'; }
  },

  // 新規登録の書込本体（quick とフル・フォームの共通経路・採番リトライ付き）
  //   opt.teraAuto＝tera の取引先コード（4 桁）も DB が振る（2026-12-09）。人が番号を入れて登録したときは振らない
  async insertCompany(coVals, typeLabels, method, subTables, keyedRows, opt) {
    const who = this.whoAmI();
    const sb = this.getClient();
    const typeCodes = typeLabels.map(l => Object.keys(TM_META.TYPE_CODES).find(c => TM_META.TYPE_CODES[c] === l)).filter(Boolean);
    // #55 取引先大区分は種別から自動＝新規登録でも company.major_class に入れる（2026-11-25。種別を変えて保存したときにしか入れておらず、新規登録の会社は DB の欄だけ空で残っていた）
    const majorClass = this.majorClassOf(typeCodes);
    let cid = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      // 取引先番号（親コード）は DB が振る（本物の帯 10001〜・順序＝重複しない）。試験の帯は SF の受け口（sf-intake）だけが使う（2026-10-21 案 B）
      const rpc = await sb.rpc('next_parent_code', { p_band: 'real' });
      if (rpc.error) { alert('取引先番号の採番に失敗しました: ' + rpc.error.message); return null; }
      const tryId = String(rpc.data);
      const res = await sb.from('company').insert(Object.assign({
        company_id: tryId, registration_stage: 'temp', data_source: method,
        created_by: who, updated_by: who,
      }, coVals, { major_class: majorClass }));
      if (!res.error) { cid = tryId; break; }
      if (!/duplicate|23505/i.test(res.error.message || '')) { alert('登録に失敗しました: ' + res.error.message); return null; }
    }
    if (!cid) { alert('採番が競合しました。もう一度お試しください。'); return null; }

    const warn = [];
    if (typeCodes.length) {
      const r = await sb.from('company_type').insert(typeCodes.map(t => ({ company_id: cid, type_code: t })));
      if (r.error) warn.push('種別: ' + r.error.message);
    }
    for (const t of Object.keys(subTables || {})) {
      const row = subTables[t];
      if (row && Object.keys(row).length) {
        const r = await sb.from(t).insert(Object.assign({ company_id: cid }, row));
        if (r.error) warn.push(`${t}: ${r.error.message}`);
      }
    }
    // キー付きテーブル（各システムコード・許認可）
    let teraTyped = false;   // 人が入れた tera のコードが入ったか
    for (const g of keyedRows || []) {
      const row = Object.assign({ company_id: cid }, g.patch);
      row[g.keyCol] = g.keyVal;
      if (g.table === 'system_code' && !row.code) continue;   // code は NOT NULL
      const r = await sb.from(g.table).insert(row);
      if (r.error) {
        warn.push(`${g.table}: ` + (/duplicate|23505/i.test(r.error.message || '')
          ? `コードが他社と重複しています（${this.SYSTEM_LABEL[g.keyVal] || g.keyVal}）` : r.error.message));
      } else if (g.table === 'system_code' && g.keyVal === 'tera') teraTyped = true;
    }
    const histRows = [{
      company_id: cid, table_name: 'company', column_name: '(新規作成)',
      old_value: null, new_value: `${coVals.official_name || ''}（経路: ${this.NEW_METHOD_LABELS[method] || method}${this.dupFrom ? '・複製元: ' + this.dupFrom : ''}）`,
      changed_by: who,
    }];
    Object.keys(coVals).forEach(k => {
      if (coVals[k] !== null && k !== 'official_name') histRows.push({
        company_id: cid, table_name: 'company', column_name: k,
        old_value: null, new_value: String(coVals[k]),
        // 自動判定で入った値（人が触っていない）は印を残す＝出所バッジが「自動判定」になる
        // APIから取得してそのまま登録した値（人が触っていない）は取得元の印＝出所バッジが「国税庁API」等になる
        changed_by: (this.apiPrefill && this.apiPrefill['company.' + k]
          && String(this.apiPrefill['company.' + k].val) === String(coVals[k])) ? who + '(' + this.apiPrefill['company.' + k].label + ')'
          : (this.autoNew['company.' + k] !== undefined
          && String(this.autoNew['company.' + k]) === String(coVals[k])) ? who + '(自動判定)' : who,
      });
    });
    const rh = await sb.from('company_history').insert(histRows);
    if (rh.error) warn.push('履歴: ' + rh.error.message);
    // tera の取引先コード（4 桁）を DB が振る（2026-12-09）。履歴は DB が書く＝「(新規作成)」の行のあとに並ぶように、ここで呼ぶ。
    //   振れなかったときは、登録はそのままにして知らせる（会社の画面の「空いている番号を振る」で振り直せる）
    let teraCode = null;
    if (opt && opt.teraAuto && !teraTyped) {
      const a = await this.callAssignTera(cid);
      if (a.error) warn.push('tera の取引先コード: ' + a.error + '（会社の画面の「空いている番号を振る」で振れます）');
      else teraCode = a.code;
    }
    if (warn.length) alert('登録は完了しましたが、一部の保存に失敗しました:\n' + warn.join('\n'));

    // 一覧キャッシュへ反映（company 全列キャッシュに合わせる）
    if (this.rows) {
      const row = Object.assign({ company_id: cid, is_suspended: false, registration_stage: 'temp', created_by: who, updated_by: who, data_source: method }, coVals, { major_class: majorClass });
      this.rows.push(row);
      this.typesByCid[cid] = typeCodes.slice();
      (keyedRows || []).filter(g => g.table === 'system_code' && g.patch.code).forEach(g => {
        (this.codesByCid[cid] = this.codesByCid[cid] || {})[g.keyVal] = g.patch.code;
      });
      if (teraCode) (this.codesByCid[cid] = this.codesByCid[cid] || {}).tera = teraCode;
    }
    this.isNew = false;
    this.newMethod = null;
    this.dupFrom = null;
    this.dupSeed = null;
    this.newVals = {};
    this.autoNew = {};
    this.newTypes = [];
    this.toast(`登録しました（取引先番号 ${cid}${teraCode ? '・取引先コード ' + teraCode : ''}・申請中）`);
    await this.openDetail(cid);
    return cid;
  },

  // ===== CSV出力 =====
  //   押すと出す中身を選ぶ（2026-11-19 坂本さん・経理が自由に出せるように）:
  //   ① 取引先マスタ（いまの絞り込み）＝従来どおり（2026-11-02）② 取引先マスタ（停止も含む全件）③ 振込先口座（全件・1 口座 1 行）。
  //   「全件」は試験の会社（is_test＝dev6・dev7 から来た箱）を入れない＝本物の会社だけ。
  openExportChooser() {
    if (this.rows === null) return;
    const ov = this.el('tmk-ov-exp');
    const n = this.filtered().length;
    const all = this.rows.filter(r => !r.is_test).length;
    const item = (k, title, sub) => `<button class="btn" data-exp="${k}" style="display:block;width:100%;text-align:left;padding:10px 12px;margin-bottom:8px"><b>${title}</b><br><span class="mf" style="font-size:11px">${sub}</span></button>`;
    this.el('tmk-exp-body').innerHTML =
      item('filtered', `取引先マスタ（いまの絞り込み・${n.toLocaleString()}社）`, '一覧で絞り込んだ会社だけ。CSV取込でそのまま戻せる形') +
      item('all', `取引先マスタ（停止も含む全件・${all.toLocaleString()}社）`, '絞り込みに関係なく全部の会社。これも CSV取込でそのまま戻せる') +
      item('bank', '振込先口座（全件）', '1 口座 1 行。1 社に口座が複数あれば複数行。停止した会社の口座も出す。直して CSV取込 すると口座の変更の申請になる（承認制）');
    this.el('tmk-exp-body').querySelectorAll('[data-exp]').forEach(b => b.onclick = () => {
      ov.classList.remove('on');
      if (b.dataset.exp === 'bank') this.expBankCSV();
      else this.expCSV(b.dataset.exp === 'all');
    });
    ov.classList.add('on');
  },

  /** CSV の 1 セル。数字だけの文字列で先頭が 0 か 12 桁以上、または text=true の列の数字は ="…" で出す（Excel で開いても先頭の 0 や桁が崩れない）。
   *  ="…" の形は CSV取込（impCSV）で外して読む */
  csvCell(x, text) {
    const s = x === null || x === undefined ? '' : String(x);
    if (/^\d+$/.test(s) && (text || s[0] === '0' || s.length >= 12)) return `"=""${s}"""`;
    return `"${s.replace(/"/g, '""')}"`;
  },
  /** rows（1 行目は見出し）を CSV で保存する。textCols＝数字でも文字列で出す列の番号 */
  saveCSV(rows, name, textCols) {
    const tc = new Set(textCols || []);
    const csv = '﻿' + rows.map((row, ri) => row.map((x, ci) => this.csvCell(x, ri > 0 && tc.has(ci))).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = name;
    a.click();
  },
  ymdNow() { return new Date().toISOString().slice(0, 10).replace(/-/g, ''); },

  /** 統合で寄せた会社: 統合先の番号 → 寄せてきた会社（A→B→C と続けて寄せた分も C に集める） */
  mergedSourcesMap() {
    const direct = {};
    (this.rows || []).forEach(r => { if (r.suspend_merged_into) (direct[r.suspend_merged_into] = direct[r.suspend_merged_into] || []).push(r); });
    const out = {};
    Object.keys(direct).forEach(cid => {
      const acc = []; const seen = new Set([cid]); const stack = direct[cid].slice();
      while (stack.length) {
        const r = stack.shift();
        if (seen.has(r.company_id)) continue;
        seen.add(r.company_id); acc.push(r);
        (direct[r.company_id] || []).forEach(x => stack.push(x));
      }
      out[cid] = acc;
    });
    return out;
  },

  // 取引先マスタの CSV（モック互換ヘッダ「no:項目名」＝CSV取込でそのまま戻せる形）。
  //   all=false: 一覧で絞り込んだ会社だけ（状態・種別・検索語・並び順も一覧のまま）（2026-11-02 坂本さん）
  //   all=true : 停止も含む全件（試験の会社は除く）
  //   後ろに「与信・停止・統合」の列を足す（2026-11-19）。見出しに「no:」が無いので CSV取込では読まない
  expCSV(all) {
    if (this.rows === null) return;
    const list = all ? this.rows.filter(r => !r.is_test) : this.filtered();
    if (!list.length) { this.toast('絞り込みに当てはまる会社がありません'); return; }
    const STATE_LABELS = { active: '有効', suspended: '欠番', temp: '申請中', test: 'テスト', credit: '与信期限切れ・間近', notice: '与信の稟議あり' };
    const cond = all ? ['全件'] : [STATE_LABELS[this.stateFilter], this.typeFilter ? TM_META.TYPE_CODES[this.typeFilter] : '', this.filtQ ? '検索「' + this.filtQ + '」' : '']
      .filter(Boolean);
    const fields = TM_META.FIELDS;
    const tera = cid => (this.codesByCid[cid] || {}).tera || '';
    const merged = this.mergedSourcesMap();
    const MODE = { self: '単体で与信', group: 'グループの与信', exempt: '与信不要' };
    const yn = b => b ? 'はい' : 'いいえ';
    // 与信の行（credit_line）の項目は一覧では空になる（1 対多）＝CSV では会社の与信の行から埋める
    const fieldVal = (r, f) => {
      const m = (f.col || '').match(/^credit_line\.(.+)$/);
      if (!m) return this.getListVal(r, f) || '';
      const cr = this.creditByCid[r.company_id];
      if (!cr) return '';
      return m[1].split('/').map(s => cr[s.trim()]).filter(v => v !== null && v !== undefined && v !== '').join(' ');
    };
    const extraHead = ['与信限度額', '与信種類', '与信有効期限', '与信決裁日', '与信決裁者', '与信不要先', '与信の取り方',
      '与信先の取引先マスタ番号', '与信先の社名', 'グループの与信限度額',   // グループの与信限度額＝与信先と一括手続先の合計（2026-11-25。期限は会社ごとの「与信有効期限」の列）
      '停止フラグ', '停止の理由', '統合先の取引先マスタ番号', '統合で寄せた旧4桁コード', '統合で寄せた取引先マスタ番号',
      ...(this.oldCodes !== null ? ['旧コード'] : [])];   // 旧コード（2026-11-25）＝手で入れた分。統合で寄せた分は「統合で寄せた旧4桁コード」の列
    const head = ['取引先マスタ番号', 'システムコード', ...fields.map(f => f.no + ':' + f.name), ...extraHead];
    const rows = [head];
    list.forEach(r => {
      const cr = this.creditByCid[r.company_id] || {};
      const mode = this.creditModeOf(r);
      const holder = mode === 'group' ? this.rowById(r.credit_holder_id) : null;
      const eg = this.effCredit(r.company_id);
      const src = merged[r.company_id] || [];
      rows.push([r.company_id, tera(r.company_id), ...fields.map(f => fieldVal(r, f)),
        cr.limit_amount != null ? Number(cr.limit_amount) : '', cr.limit_type || '', cr.valid_until || '', cr.approved_on || '', cr.decided_by || '',
        yn(!!r.credit_exempt), MODE[mode],
        mode === 'group' ? r.credit_holder_id : '', holder ? holder.official_name : '',
        eg.inGroup && eg.groupLimit != null ? eg.groupLimit : '',
        yn(!!r.is_suspended), r.suspend_reason || '', r.suspend_merged_into || '',
        src.map(x => tera(x.company_id)).filter(Boolean).join('／'), src.map(x => x.company_id).join('／'),
        ...(this.oldCodes !== null ? [this.oldCodes.filter(o => o.company_id === r.company_id).map(o => o.code).join('／')] : [])]);
    });
    // 数字でも文字列で出す列: 取引先マスタ番号・システムコード・与信先／統合先の番号
    const at = name => head.indexOf(name);
    this.saveCSV(rows, '取引先マスタ_' + this.ymdNow() + '_' + cond.map(s => s.replace(/[\\/:*?"<>|]/g, '')).join('_') + '.csv',
      [0, 1, at('与信先の取引先マスタ番号'), at('統合先の取引先マスタ番号'), at('旧コード')].filter(i => i >= 0));
    this.toast(`CSVを出力しました（${list.length.toLocaleString()}社・${cond.join('・') || 'すべて'}）`);
  },

  // 振込先口座の CSV（2026-11-19）。1 口座 1 行・停止した会社も含めて全件（試験の会社は除く）・並びは一覧と同じ取引先コード順→優先順位。
  //   承認状態は口座カード（bankStatus）と同じ決め方＝承認者あり→承認済み／変更の記録あり→承認待ち／どちらも無い→移行データ・未確認
  async expBankCSV() {
    this.toast('口座を読み込んでいます…');
    let accs, hist;
    try {
      const sb = this.getClient();
      accs = await this.fetchAll('bank_account', 'account_id,company_id,priority,bank_name,bank_code,branch_code,account_type,account_number,account_holder_kana,payment_method,approved_by,approved_at', 'account_id');
      hist = [];
      for (let start = 0; ; start += 1000) {   // 承認待ちの判定に使う口座の変更記録（口座の分だけ）
        const res = await sb.from('company_history').select('company_id,column_name').eq('table_name', 'bank_account').order('history_id').range(start, start + 999);
        if (res.error) throw new Error('company_history: ' + res.error.message);
        hist.push(...(res.data || []));
        if ((res.data || []).length < 1000) break;
      }
    } catch (e) { alert('口座を読み込めませんでした: ' + e.message); return; }
    const histByCid = {};
    hist.forEach(h => (histByCid[h.company_id] = histByCid[h.company_id] || []).push(h.column_name));
    const order = {};
    (this.rows || []).forEach((r, i) => { order[r.company_id] = i; });
    const list = accs.filter(a => { const c = this.rowById(a.company_id); return c && !c.is_test; })
      .sort((a, b) => (order[a.company_id] - order[b.company_id]) || ((a.priority || 1) - (b.priority || 1)));
    const status = a => a.approved_by ? '承認済み'
      : (histByCid[a.company_id] || []).some(col => this.bankHistMatch(col, a.priority || 1)) ? '承認待ち' : '移行データ・未確認';
    const head = ['取引先マスタ番号', '旧4桁コード', '正式社名', '銀行名', '銀行コード', '支店コード', '預金種別', '口座番号', '口座名義（カナ）',
      '支払方法', '優先順位', '承認状態', '承認者', '承認日', '会社の停止'];
    const rows = [head];
    list.forEach(a => {
      const c = this.rowById(a.company_id);
      rows.push([a.company_id, (this.codesByCid[a.company_id] || {}).tera || '', c.official_name || '',
        ...['bank_name', 'bank_code', 'branch_code', 'account_type', 'account_number', 'account_holder_kana'].map(k => String(a[k] || '').trim()),  // CHAR(4) の後ろの空白を落とす
        a.payment_method || '', a.priority || 1, status(a), a.approved_by || '', a.approved_at ? this.jstStamp(a.approved_at).slice(0, 10) : '',
        c.is_suspended ? 'はい' : 'いいえ']);
    });
    this.saveCSV(rows, '取引先マスタ_口座_' + this.ymdNow() + '.csv', [0, 1, 4, 5, 7]);
    const cos = new Set(list.map(a => a.company_id)).size;
    this.toast(`口座のCSVを出力しました（${list.length.toLocaleString()}口座・${cos.toLocaleString()}社）`);
  },

  // ===== 複数列にまたがる項目の分解（CSV取込・外部API補完で使う） =====
  // 🔴外部APIは「本社住所」を1本の文字列で返すが、スキーマは3列（都道府県/番地/建物）に分かれている。
  //   一括補完で最も埋めたいのがこの2項目のため、取込時に分解する経路を用意する。
  SPLIT_COLS: {
    25: [   // 本社住所
      { col: 'prefecture', label: '都道府県', dtype: 'VARCHAR(20)' },
      { col: 'address_line', label: '番地', dtype: 'VARCHAR(200)' },
      { col: 'building', label: '建物', dtype: 'VARCHAR(100)' },
    ],
    3: [    // 社名カナ
      { col: 'name_kana', label: '全角カナ', dtype: 'VARCHAR(200)' },
      { col: 'name_kana_half', label: '半角カナ', dtype: 'VARCHAR(200)' },
    ],
  },
  PREFS: ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県',
    '埼玉県', '千葉県', '東京都', '神奈川県', '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県',
    '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県',
    '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県',
    '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'],

  // 全角カナ → 半角カナ（teraServationは振込名義人が半角カナでないと通らない＝ブリーフ§9-6）
  toHalfKana(s) {
    const M = {
      'ガ': 'ｶﾞ', 'ギ': 'ｷﾞ', 'グ': 'ｸﾞ', 'ゲ': 'ｹﾞ', 'ゴ': 'ｺﾞ', 'ザ': 'ｻﾞ', 'ジ': 'ｼﾞ', 'ズ': 'ｽﾞ', 'ゼ': 'ｾﾞ', 'ゾ': 'ｿﾞ',
      'ダ': 'ﾀﾞ', 'ヂ': 'ﾁﾞ', 'ヅ': 'ﾂﾞ', 'デ': 'ﾃﾞ', 'ド': 'ﾄﾞ', 'バ': 'ﾊﾞ', 'ビ': 'ﾋﾞ', 'ブ': 'ﾌﾞ', 'ベ': 'ﾍﾞ', 'ボ': 'ﾎﾞ',
      'パ': 'ﾊﾟ', 'ピ': 'ﾋﾟ', 'プ': 'ﾌﾟ', 'ペ': 'ﾍﾟ', 'ポ': 'ﾎﾟ', 'ヴ': 'ｳﾞ',
      'ア': 'ｱ', 'イ': 'ｲ', 'ウ': 'ｳ', 'エ': 'ｴ', 'オ': 'ｵ', 'カ': 'ｶ', 'キ': 'ｷ', 'ク': 'ｸ', 'ケ': 'ｹ', 'コ': 'ｺ',
      'サ': 'ｻ', 'シ': 'ｼ', 'ス': 'ｽ', 'セ': 'ｾ', 'ソ': 'ｿ', 'タ': 'ﾀ', 'チ': 'ﾁ', 'ツ': 'ﾂ', 'テ': 'ﾃ', 'ト': 'ﾄ',
      'ナ': 'ﾅ', 'ニ': 'ﾆ', 'ヌ': 'ﾇ', 'ネ': 'ﾈ', 'ノ': 'ﾉ', 'ハ': 'ﾊ', 'ヒ': 'ﾋ', 'フ': 'ﾌ', 'ヘ': 'ﾍ', 'ホ': 'ﾎ',
      'マ': 'ﾏ', 'ミ': 'ﾐ', 'ム': 'ﾑ', 'メ': 'ﾒ', 'モ': 'ﾓ', 'ヤ': 'ﾔ', 'ユ': 'ﾕ', 'ヨ': 'ﾖ',
      'ラ': 'ﾗ', 'リ': 'ﾘ', 'ル': 'ﾙ', 'レ': 'ﾚ', 'ロ': 'ﾛ', 'ワ': 'ﾜ', 'ヲ': 'ｦ', 'ン': 'ﾝ',
      'ァ': 'ｧ', 'ィ': 'ｨ', 'ゥ': 'ｩ', 'ェ': 'ｪ', 'ォ': 'ｫ', 'ッ': 'ｯ', 'ャ': 'ｬ', 'ュ': 'ｭ', 'ョ': 'ｮ',
      'ー': 'ｰ', '・': '･', '　': ' ',
    };
    return String(s || '').replace(/[ァ-ヴー・　]/g, c => M[c] || c);
  },

  // 1本の値を複数列へ分解する。戻り値: [{col, label, val, dtype}]
  splitValue(f, raw) {
    const s = String(raw || '').trim();
    const defs = this.SPLIT_COLS[f.no] || [];
    if (!s) return [];
    if (f.no === 25) {
      // 都道府県を切り出す。建物名は判別が難しいため番地にまとめ、人の確認に委ねる
      const pref = this.PREFS.find(p => s.startsWith(p)) || '';
      const rest = pref ? s.slice(pref.length).trim() : s;
      return [
        { col: 'prefecture', label: '都道府県', val: pref || null, dtype: 'VARCHAR(20)' },
        { col: 'address_line', label: '番地', val: rest || null, dtype: 'VARCHAR(200)' },
      ].filter(x => x.val);
    }
    if (f.no === 3) {
      // 全角カナと、そこから機械変換した半角カナ。半角社名(name_half)は別物なので触らない
      return [
        { col: 'name_kana', label: '全角カナ', val: s, dtype: 'VARCHAR(200)' },
        { col: 'name_kana_half', label: '半角カナ', val: this.toHalfKana(s), dtype: 'VARCHAR(200)' },
      ];
    }
    return defs.map(d => ({ col: d.col, label: d.label, val: s, dtype: d.dtype }));
  },

  /** CSV取込で、複数列をまとめて出した項目（本社住所・社名カナ）の 1 セルを分解の前に整える（2026-11-19）。
   *  CSV出力はこの項目を列の値を空白でつないで出す（本社住所＝都道府県 番地 建物／社名カナ＝全角カナ 半角カナ 半角社名）。
   *  ・出したときのままなら '' を返す＝変更なし（以前は建物・半角社名まで番地・全角カナに入る差分が全件に出ていた）
   *  ・直してあれば、後ろに今のままの値（建物／半角カナ 半角社名）が残っている分を外してから分解する */
  csvSplitRaw(row, f, raw) {
    const s = String(raw || '').trim();
    if (s === String(this.getListVal(row, f) || '').trim()) return '';
    const tailCols = f.no === 25 ? ['building'] : f.no === 3 ? ['name_kana_half', 'name_half'] : [];
    const tail = tailCols.map(c => this.fmtVal(row[c])).filter(Boolean).join(' ');
    if (tail && s.endsWith(' ' + tail)) return s.slice(0, -tail.length - 1).trim();
    return s;
  },

  // ===== 振込先口座の CSV取込（2026-11-19 坂本さん） =====
  //   口座の CSV（expBankCSV の形）を Excel で直して取り込む。鍵＝取引先マスタ番号＋優先順位。
  //   直せる列＝下の BANK_CSV_COLS だけ（社名・旧4桁コード・承認状態・承認者・承認日・会社の停止は読まない）。
  //   🔴口座は承認制のまま＝取り込んだ口座は未承認に戻り、本人以外の admin/accounting が口座カードで承認する（画面の「変更を申請」と同じ記録）。
  //   ・出したときのままのセルは変えない。直したセルの全角の数字は半角に直して入れる（銀行コード・支店コード・口座番号）
  //   ・優先順位がまだ無い行＝口座の追加（登録申請）。CSV に無い口座は消さない
  BANK_CSV_COLS: { '銀行名': 'bank_name', '銀行コード': 'bank_code', '支店コード': 'branch_code', '預金種別': 'account_type',
    '口座番号': 'account_number', '口座名義（カナ）': 'account_holder_kana', '支払方法': 'payment_method' },
  async impBankCSV(rows) {
    const head = rows[0];
    const ni = head.indexOf('取引先マスタ番号'), pi = head.indexOf('優先順位');
    const colIdx = {};
    Object.entries(this.BANK_CSV_COLS).forEach(([h, c]) => { const i = head.indexOf(h); if (i >= 0) colIdx[c] = i; });
    let accs;
    try {
      accs = await this.fetchAll('bank_account', 'account_id,company_id,priority,' + this.BANK_COLS.join(','), 'account_id');
    } catch (e) { alert('口座を読み込めませんでした: ' + e.message); return; }
    const byKey = {};
    accs.forEach(a => { byKey[a.company_id + '|' + (a.priority || 1)] = a; });
    const byNo = {};
    (this.rows || []).forEach(r => { byNo[+r.company_id] = r; });
    const z2h = s => s.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    await this.bmLoad();
    const useMaster = this.bmReady();   // 銀行マスタが使えるとき（2026-11-26）: 銀行名は銀行マスタから入る＝CSV の銀行名は空でもよい
    const REQ = { bank_name: '銀行名', account_type: '預金種別', account_number: '口座番号', account_holder_kana: '口座名義（カナ）' };
    const check = (c, v) => {
      if (REQ[c] && !v) return c === 'bank_name' && useMaster ? '' : `${REQ[c]}は空にできません`;
      if (v === null) return '';
      if (c === 'bank_code' && !/^\d{4}$/.test(v)) return `銀行コードは4桁の数字です（${v}）`;
      if (c === 'branch_code' && !/^\d{3}$/.test(v)) return `支店コードは3桁の数字です（${v}）`;
      if (c === 'account_number' && !/^[\dA-Za-z-]{1,20}$/.test(v)) return `口座番号に使えない文字があります（${v}）`;
      if (this.BANK_CHOICES[c] && this.BANK_CHOICES[c].indexOf(v) < 0) return `${this.BANK_LABELS[c]}は ${this.BANK_CHOICES[c].join('／')} のどれかです（${v}）`;
      return '';
    };
    const items = [], errs = [], seen = new Set();
    rows.slice(1).forEach((rw, k) => {
      const line = k + 2;
      const rawNo = String(rw[ni] || '').trim();
      if (!rawNo) return;
      const co = byNo[+rawNo];
      if (!co || co.is_test) { errs.push(`${line}行目: 取引先マスタ番号 ${rawNo} の会社がありません`); return; }
      const priority = +String(rw[pi] || '').trim() || 1;
      const key = co.company_id + '|' + priority;
      if (seen.has(key)) { errs.push(`${line}行目: ${co.official_name} の第${priority}口座が CSV に 2 行あります`); return; }
      seen.add(key);
      const acc = byKey[key] || null;
      const changes = [], bad = [];
      Object.entries(colIdx).forEach(([c, i]) => {
        const raw = String(rw[i] === undefined ? '' : rw[i]).trim();
        const cur = acc && acc[c] !== null && acc[c] !== undefined ? String(acc[c]).trim() : '';   // 銀行コードは CHAR(4)＝3 桁だと後ろに空白が付いて返る
        if (acc && raw === cur) return;                                   // 出したときのまま
        let v = ['bank_code', 'branch_code', 'account_number'].includes(c) ? z2h(raw) : raw;
        v = v || null;
        if (!acc && c === 'payment_method' && !v) v = '振込';
        if (!acc && !v && REQ[c]) { const m0 = check(c, v); if (m0) bad.push(m0); return; }   // 新しい口座: 必須の欄が空（口座の入力と同じ決まり）
        if (this.sameVal(acc ? cur : null, v)) return;
        const msg = check(c, v);
        if (msg) bad.push(msg); else changes.push({ column: c, oldV: acc ? acc[c] : null, newV: v });
      });
      if (!acc) Object.keys(REQ).forEach(c => { if (!(c in colIdx) && !(c === 'bank_name' && useMaster)) bad.push(`${REQ[c]}の列がありません`); });
      if (bad.length) { errs.push(`${line}行目（${co.official_name}・第${priority}口座）: ${bad.join('・')}`); return; }
      if (changes.length) items.push({ cid: co.company_id, name: co.official_name, priority, acc, changes, line });
    });
    // 銀行マスタと合わない口座（無い店・廃止の店・コードが空）は「取り込めない行」へ。銀行名は銀行マスタの名前にそろえる
    if (useMaster) await this.bmCheckCsvItems(items, errs);
    errs.sort((x, y) => (parseInt(x, 10) || 0) - (parseInt(y, 10) || 0));   // 取り込めない行は CSV の行の順に並べる
    if (!items.length && !errs.length) { this.toast('変更はありません（口座のCSVは現在の値と同じです）'); return; }
    if (items.length > 500) { alert(`口座の変更が${items.length}口座あります。一度に取り込めるのは500口座までです。CSVを分割してください。`); return; }
    this.showBankCsvPreview(items, errs);
  },
  showBankCsvPreview(items, errs) {
    const ov = this.el('tmk-ov-csv');
    const body = this.el('tmk-csv-body');
    const nNew = items.filter(it => !it.acc).length;
    const lines = [];
    items.forEach(it => it.changes.forEach(c => lines.push(`<div style="padding:5px 10px;border-bottom:1px solid var(--muted);font-size:11.5px"><b>${this.esc(it.name)}</b> 第${it.priority}口座${it.acc ? '' : '（追加）'} ${this.esc(this.BANK_LABELS[c.column])}: <span class="mf" style="text-decoration:line-through">${this.esc(c.oldV === null || c.oldV === undefined || c.oldV === '' ? '（空）' : String(c.oldV))}</span> → <b>${this.esc(c.newV === null ? '（空）' : String(c.newV))}</b></div>`)));
    body.innerHTML = `<div class="mf" style="font-size:12px;margin-bottom:8px"><b>振込先口座 ${items.length}口座</b>（うち追加 ${nNew}）の変更を検出しました。` +
      `適用すると変更履歴に記録され、<b>その口座は未承認に戻ります</b>（本人以外の admin/accounting が口座カードで承認）。` +
      (errs.length ? `<div style="color:var(--red,#c0392b);margin-top:6px">⚠ 取り込めない行 ${errs.length}件（この行は適用しません）:<br>${errs.slice(0, 8).map(e => this.esc(e)).join('<br>')}${errs.length > 8 ? '<br>…' : ''}</div>` : '') + '</div>' +
      `<div style="max-height:280px;overflow:auto;border:1px solid var(--border);border-radius:8px;margin-bottom:12px">${lines.slice(0, 40).join('')}` +
      (lines.length > 40 ? `<div class="mf" style="padding:5px 10px;font-size:11px">…ほか${lines.length - 40}件</div>` : '') + '</div>' +
      `<div style="display:flex;gap:8px"><button class="btn" data-tmk-ovclose>やめる</button><span style="flex:1"></span>` +
      (items.length ? `<button class="btn btn-primary" id="tmk-csv-apply">申請する（${items.length}口座）</button>` : '') + '</div>';
    ov.classList.add('on');
    const btn = this.el('tmk-csv-apply');
    if (btn) btn.onclick = () => this.applyBankCsv(items);
  },
  // 1 口座ずつ: 履歴（画面の申請と同じ形＝changed_by は本人の名前だけ。承認の「本人以外」の判定がこれを見る）→ 口座を更新／追加して未承認に
  async applyBankCsv(items) {
    const btn = this.el('tmk-csv-apply');
    if (btn) { btn.disabled = true; btn.textContent = '申請中…'; }
    const who = this.whoAmI();
    const sb = this.getClient();
    let done = 0;
    try {
      for (const it of items) {
        const colName = c => it.priority > 1 ? `${c}#p${it.priority}` : c;
        const ins = await sb.from('company_history').insert(it.changes.map(c => ({
          company_id: it.cid, table_name: 'bank_account', column_name: colName(c.column),
          old_value: c.oldV === null || c.oldV === undefined ? null : String(c.oldV),
          new_value: c.newV === null ? null : String(c.newV), changed_by: who,
        }))).select('history_id');
        if (ins.error) throw new Error(`${it.name} 第${it.priority}口座の変更履歴の記録に失敗しました: ` + ins.error.message);
        const patch = { approved_by: null, approved_at: null, updated_at: new Date().toISOString() };
        it.changes.forEach(c => { patch[c.column] = c.newV; });
        const res = it.acc
          ? await sb.from('bank_account').update(patch).eq('account_id', it.acc.account_id)
          : await sb.from('bank_account').insert(Object.assign({ company_id: it.cid, priority: it.priority, payment_method: '振込' }, patch));
        if (res.error) {
          const ids = (ins.data || []).map(r => r.history_id);
          if (ids.length) await sb.from('company_history').delete().in('history_id', ids);
          throw new Error(`${it.name} 第${it.priority}口座の保存に失敗しました: ` + res.error.message);
        }
        done++;
      }
    } catch (e) {
      alert('口座のCSV取込が途中で止まりました。\n\n' + (e.message || e) + `\n\n${done}口座は申請済みです（変更履歴で確認できます）。`);
      if (btn) { btn.disabled = false; btn.textContent = '申請する'; }
      return;
    }
    this.el('tmk-ov-csv').classList.remove('on');
    this.toast(`口座 ${done}件を申請しました（本人以外の承認待ち）`);
    if (this.view === 'detail' && this.detail && items.some(it => it.cid === this.detail.company.company_id)) await this.openDetail(this.detail.company.company_id);
  },

  // ===== CSV取込（モック互換形式・差分プレビュー→確定で履歴つき一括更新） =====
  parseCSV(t) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (q) {
        if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && t[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  },

  impCSV(file) {
    const rd = new FileReader();
    rd.onload = () => {
      // CSV出力が先頭の 0 を守るために付けた ="…" の形は外して読む（csvCell・2026-11-19）
      const rows = this.parseCSV(String(rd.result).replace(/^﻿/, '')).map(rw => rw.map(c => { const m = /^="(.*)"$/.exec(c); return m ? m[1] : c; }));
      if (rows.length < 2) { this.toast('CSVが読めません'); return; }
      const head = rows[0];
      // 口座の CSV（expBankCSV の形）は口座の取込へ（2026-11-19）
      if (head.includes('口座番号') && head.includes('優先順位') && !head.some(h => /^\d+:/.test(h))) { this.impBankCSV(rows); return; }
      const ni = head.indexOf('取引先マスタ番号');
      if (ni < 0) { alert('ヘッダに『取引先マスタ番号』が必要です（CSV出力の形式で読み込めます）。'); return; }
      // "no:項目名" 列 → company.* 項目を取込対象にする。
      // 🔴複数列にまたがる項目（本社住所＝都道府県/番地/建物・社名カナ＝全角/半角カナ/半角社名）も受ける。
      //   これらは isEditable() が false だが、外部APIからの一括補完で最も埋めたい項目のため
      //   CSV取込に限って「1本の文字列を複数列へ分解する」経路を用意する（画面の手入力は段階Dで対応）。
      const colIdx = {};
      head.forEach((h, ix) => {
        const m = String(h).match(/^(\d+):/);
        if (!m) return;
        const f = this.fieldByNo(+m[1]);
        if (!f || !f.col || !f.col.startsWith('company.')) return;
        if (this.isEditable(f) || this.SPLIT_COLS[f.no]) colIdx[ix] = f;
      });
      const byNo = {};
      (this.rows || []).forEach(r => byNo[+r.company_id] = r);
      const changes = [];   // {cid, f, oldV, newV}
      const skipped = [];
      // 取り込めない値（数値・日付・桁数・文字数・はい／いいえ）は適用しない。黙ってとばさず、下見の窓に 1 行で知らせる（2026-11-25 坂本さん）
      const unread = [];    // {cid, name, f, raw, msg}
      const note = (row, f, raw, msg) => unread.push({ cid: row.company_id, name: row.official_name, f, raw: String(raw).trim(), msg });
      // 会社を指す欄（#16 親会社・#50 与信先）と与信不要（#49）は、行の単位で DB の決まりと照らす＝csvGroupCheck（2026-11-26）
      rows.slice(1).forEach(rw => {
        const rawNo = String(rw[ni] === undefined ? '' : rw[ni]).trim();
        const no = +rawNo;
        const row = rawNo === '' ? null : byNo[no];
        if (!row) { if (rawNo !== '') skipped.push(Number.isNaN(no) ? rawNo : no); return; }   // 番号の欄が数字でない行（「合計」など）は書いてある文字のまま知らせる
        const at0 = changes.length;   // この行の変更の始まり（会社を指す欄は、行の単位で DB の決まりと照らす＝csvGroupCheck）
        for (const ix in colIdx) {
          const f = colIdx[ix];
          const raw = rw[ix] || '';
          if (this.SPLIT_COLS[f.no]) {
            // 1本の文字列を複数列へ分解する（本社住所・社名カナ）
            const parts = this.splitValue(f, this.csvSplitRaw(row, f, raw));
            const bad = parts.map(part => this.inputErrorDt(part.dtype, part.val)).find(Boolean);
            if (bad) { note(row, f, raw, bad); continue; }   // 列に入りきらない長さ＝適用すると履歴だけ書かれて DB で失敗する
            parts.forEach(part => {
              const oldV = row[part.col];
              if (this.sameVal(oldV, part.val)) return;
              changes.push({
                cid: row.company_id, name: row.official_name,
                f: { no: f.no, name: `${f.name}（${part.label}）`, col: `company.${part.col}`, dtype: part.dtype },
                oldV, newV: part.val,
              });
            });
            continue;
          }
          const isBool = /^BOOLEAN/i.test(f.dtype || '');
          const isRef = !!this.CSV_REF_COLS[f.col];   // 会社を指す欄（親会社・与信先）＝番号かどうかは csvGroupCheck が確かめる（文字数の決まりで先に断らない）
          const msg = isRef ? null : isBool ? (this.csvBool(raw) === undefined ? 'はい・いいえで入力してください' : null) : this.inputError(f, raw);
          if (msg) {
            // 出したときのままのセル（前から入っている値が今の入力の決まりに合わないだけ）は知らせない
            if (String(raw).trim() !== String(this.getListVal(row, f) || '').trim()) note(row, f, raw, msg);
            continue;
          }
          const newV = isRef ? this.csvRefId(raw) : isBool ? this.csvBool(raw) : this.normIn(f, raw);
          const oldV = row[f.col.split('.')[1]];
          if (!this.sameVal(oldV, newV)) changes.push({ cid: row.company_id, name: row.official_name, f, oldV, newV, raw });
        }
        this.csvGroupCheck(row, changes, at0, note);
      });
      if (!changes.length && !unread.length && !skipped.length) { this.toast('変更はありません（CSVは現在の値と同じです）'); return; }
      if (changes.length > 500) { alert(`変更が${changes.length}件あります。一度に取り込めるのは500件までです。CSVを分割してください。`); return; }
      this.showCsvPreview(changes, skipped, null, unread);
    };
    rd.readAsText(file, 'utf-8');
  },

  // CSV取込の「会社を指す欄」（2026-11-26）。きっかけ＝塩田さんの報告: 10864 の「50:与信の取り方」に「グループの与信」と入れて取り込むと、
  //   変更履歴にだけ残って値は変わらなかった（列の中身は与信先の取引先マスタ番号。文字をそのまま DB に送り、DB の決まりで更新が止まった）。
  //   #16 親会社（company.parent_company_id）・#50 与信の取り方＝与信先（company.credit_holder_id）・#49 与信不要（company.credit_exempt）は、
  //   DB のトリガ company_group_guard（supabase/credit_group.sql）が決まりを守る＝合わない値は、適用の前に「取り込めない値」として知らせる。
  //   与信先を付ける・替えるのは画面だけ（別紙に載せた常務会の日が要る＝save の ②''）。CSV では「変えない」「外す（空にする）」だけ受ける。
  //   確かめるのは今の一覧の姿（同じ CSV のほかの行の変更は見ない）。すり抜けた分は DB が止め、applyCsv が履歴を残さずに知らせる
  CSV_REF_COLS: { 'company.parent_company_id': 1, 'company.credit_holder_id': 1 },
  /** 会社を指す欄の値 → 取引先マスタ番号の形（全角の数字・前後の空白をそろえ、5 桁に満たない数字は先頭を 0 で埋める）。空は null */
  csvRefId(raw) { return this.normInDt('VARCHAR(8)', String(raw == null ? '' : raw).normalize('NFKC'), 'cid'); },
  /** 1 行ぶんの変更（changes の at0 から後ろ）のうち、親会社・与信先・与信不要が DB の決まりに合わないものを外して、note で知らせる */
  csvGroupCheck(row, changes, at0, note) {
    const pick = col => { for (let i = at0; i < changes.length; i++) if (changes[i].f.col === col) return changes[i]; return null; };
    const drop = (c, msg) => { changes.splice(changes.indexOf(c), 1); note(row, c.f, c.raw, msg); };
    const cid = row.company_id;
    const h = pick('company.credit_holder_id');
    if (h && h.newV !== null) drop(h, '画面の「与信の取り方」で入れてください（この列は与信先の取引先マスタ番号です。付けるには、別紙に載せた常務会の日が要ります）');
    const holder = (h && h.newV === null) ? null : (row.credit_holder_id || null);   // この行を取り込んだあとの与信先（CSV で変えられるのは「外す」だけ）
    let p = pick('company.parent_company_id');
    if (p && p.newV !== null) {
      const msg = !this.rowById(p.newV) ? '取引先マスタ番号で入力してください（マスタに無い番号・社名は入れられません）'
        : p.newV === cid ? '自分自身は親会社にできません'
        : this.ancestorsOf(p.newV).some(a => a.company_id === cid) ? '親会社の指定が輪になります（指定した会社の上に、この会社があります）' : null;
      if (msg) { drop(p, msg); p = null; }
    }
    // 親を替える・外すと、今の与信先が上の会社でなくなる
    if (p && holder && !(p.newV !== null && (p.newV === holder || this.ancestorsOf(p.newV).some(a => a.company_id === holder)))) {
      drop(p, '先にグループの与信を外してください（親会社を変えると、与信先が上の会社でなくなります）');
    }
    const x = pick('company.credit_exempt');
    if (x && x.newV === true && holder) drop(x, '先にグループの与信を外してください（与信の取り方は 1 社に 1 つです）');
  },

  // CSV取込の はい／いいえ の欄: はい・いいえ（true・false も可。大文字小文字・全角半角は問わない）→ true／false、空 → null。
  //   それ以外（○・1 など）は undefined＝読めない値（以前は「いいえ」と読んでいた）
  csvBool(raw) {
    const t = String(raw == null ? '' : raw).normalize('NFKC').trim().toLowerCase();
    if (t === '') return null;
    if (t === 'はい' || t === 'true') return true;
    if (t === 'いいえ' || t === 'false') return false;
    return undefined;
  },

  // CSV取込の下見に出す「取り込めない値」の 1 行。項目ごとに件数と例を 1 つ（番号「値」＝理由）・多い順に 3 項目まで。
  //   1 件ずつの中身（30 件まで）は、行にマウスを乗せると出る
  csvUnreadNote(unread) {
    if (!unread || !unread.length) return '';
    const cut = s => { const a = [...String(s)]; return a.length > 16 ? a.slice(0, 16).join('') + '…' : a.join(''); };
    const groups = [], byNo = {};
    unread.forEach(u => { let g = byNo[u.f.no]; if (!g) { g = byNo[u.f.no] = { f: u.f, items: [] }; groups.push(g); } g.items.push(u); });
    groups.sort((a, b) => b.items.length - a.items.length);
    const text = `⚠ 取り込めない値 ${unread.length}件はとばします: ` +
      groups.slice(0, 3).map(g => {
        const u = g.items[0];
        return `${g.f.name} ${g.items.length}件（${u.cid}「${cut(u.raw)}」${g.items.length > 1 ? 'ほか' : ''}＝${u.msg.replace(/（.*$/, '')}）`;
      }).join('・') + (groups.length > 3 ? ` …ほか${groups.length - 3}項目` : '');
    const all = unread.slice(0, 30).map(u => `${u.cid} ${u.name} ${u.f.name}「${cut(u.raw)}」${u.msg}`).join('\n') +
      (unread.length > 30 ? `\n…ほか${unread.length - 30}件` : '');
    return `<div id="tmk-csv-unread" style="color:var(--red,#c0392b);margin-top:6px" title="${this.esc(all)}">${this.esc(text)}</div>`;
  },

  // sourceTag: 反映経路の出所ラベル（'gBizINFO' 等）。履歴の changed_by に「(gBizINFO)」の形で残り、
  //   画面の出所バッジが「gBizINFO API」と表示する根拠になる。省略時は手動のCSV取込。
  //   unread: CSV取込で取り込めなかった値（impCSV）。変更が 0 件でも、知らせるものがあれば窓を出す（一覧と適用のボタンは出さない）
  // doneLabel＝終わったとき・止まったときの知らせに出す作業の名前（既定「CSV取込」・法人番号の無い会社からは「法人番号の反映」）
  showCsvPreview(changes, skipped, sourceTag, unread, doneLabel) {
    this._csvSourceTag = sourceTag || 'CSV取込';
    this._csvDoneLabel = doneLabel || 'CSV取込';
    const ov = this.el('tmk-ov-csv');
    const body = this.el('tmk-csv-body');
    const h3 = ov.querySelector('.dhd h3');
    if (h3) h3.textContent = `${this._csvDoneLabel}の確認`;   // 窓の題（index.html の既定は「CSV取込の確認」）
    const nCo = new Set(changes.map(c => c.cid)).size;
    const has = changes.length > 0;
    body.innerHTML = `<div class="mf" style="font-size:12px;margin-bottom:8px">` +
      (has ? `<b>${nCo}社・${changes.length}件</b>の変更を検出しました。適用すると1件ずつ変更履歴に記録されます。` : '取り込める変更はありません。') +
      `${skipped.length ? `<br>⚠ マスタ番号が見つからない行: ${skipped.slice(0, 5).map(x => this.esc(x)).join(', ')}${skipped.length > 5 ? ' …' : ''}` : ''}${this.csvUnreadNote(unread)}</div>` +
      (has ? `<div style="max-height:280px;overflow:auto;border:1px solid var(--border);border-radius:8px;margin-bottom:12px">` +
        changes.slice(0, 30).map(c => `<div style="padding:5px 10px;border-bottom:1px solid var(--muted);font-size:11.5px"><b>${this.esc(c.name)}</b> ${this.esc(c.f.name)}: <span class="mf" style="text-decoration:line-through">${this.esc(c.oldV === null || c.oldV === undefined ? '（空）' : String(c.oldV))}</span> → <b>${this.esc(c.newV === null ? '（空）' : String(c.newV))}</b></div>`).join('') +
        (changes.length > 30 ? `<div class="mf" style="padding:5px 10px;font-size:11px">…ほか${changes.length - 30}件</div>` : '') + '</div>' : '') +
      `<div style="display:flex;gap:8px"><button class="btn" data-tmk-ovclose>${has ? 'やめる' : '閉じる'}</button><span style="flex:1"></span>` +
      (has ? `<button class="btn btn-primary" id="tmk-csv-apply">適用する（${changes.length}件）</button>` : '') + '</div>';
    ov.classList.add('on');
    const btn = this.el('tmk-csv-apply');
    if (btn) btn.onclick = () => this.applyCsv(changes);
  },

  // 適用（CSV取込・外部 API の下見から）。会社ごとに「会社の更新 → その会社の履歴」の順で書く（2026-11-26）。
  //   以前は全社分の履歴を先に書いていた＝会社の更新が DB の決まりで止まると、止まった会社と残りの会社の履歴だけが残った
  //   （11/26 10:45 の 10864。変更履歴を消せるのは管理者だけ＝経理の画面からは片づけられない）。
  //   履歴は CSV_HIST_CHUNK 社ごとにまとめて書く（1 社ずつ書くと、会社の多い取込が倍の時間になる）。
  //   止まったら、更新が通った会社の履歴を書いてから知らせ、窓を閉じる（開いたままもう一度適用すると、取り込み済みの会社の履歴が二重になる）
  CSV_HIST_CHUNK: 20,
  async applyCsv(changes) {
    const sourceTag = this._csvSourceTag || 'CSV取込';
    const btn = this.el('tmk-csv-apply');
    if (btn) { btn.disabled = true; btn.textContent = '適用中…'; }
    const who = this.whoAmI();
    const sb = this.getClient();
    const text = e => String((e && e.message) || e);
    const byCid = {}, histBy = {};
    changes.forEach(c => {
      const col = c.f.col.split('.')[1];
      (byCid[c.cid] = byCid[c.cid] || {})[col] = c.newV;
      (histBy[c.cid] = histBy[c.cid] || []).push({
        company_id: c.cid, table_name: 'company', column_name: col,
        old_value: c.oldV === null || c.oldV === undefined ? null : String(c.oldV),
        new_value: c.newV === null ? null : String(c.newV),
        changed_by: who + '(' + (c.src || sourceTag) + ')',
      });
    });
    const cids = Object.keys(byCid);
    let doneN = 0;
    let wait = [];        // 更新が通って、履歴をまだ書いていない会社
    let noHist = null;    // 履歴を書けなかった会社（更新は済んでいる）
    const flush = async () => {
      if (!wait.length) return null;
      const part = wait; wait = [];
      let ng = null;
      try { const ins = await sb.from('company_history').insert(part.reduce((a, cid) => a.concat(histBy[cid]), [])); if (ins.error) ng = text(ins.error); }
      catch (e) { ng = text(e); }
      if (ng === null) return null;
      noHist = (noHist || []).concat(part);
      return '変更履歴の記録に失敗しました: ' + ng;
    };
    let fail = null;
    for (const cid of cids) {
      const patch = Object.assign({}, byCid[cid], { updated_at: new Date().toISOString(), updated_by: who });
      let res;
      try { res = await sb.from('company').update(patch).eq('company_id', cid); } catch (e) { res = { error: { message: text(e) } }; }
      if (res.error) { fail = `${cid} の更新に失敗しました: ` + text(res.error); break; }
      const row = (this.rows || []).find(r => r.company_id === cid);
      if (row) Object.assign(row, byCid[cid]);
      doneN++;
      wait.push(cid);
      if (wait.length >= this.CSV_HIST_CHUNK) { fail = await flush(); if (fail) break; }
    }
    const tail = await flush();   // 止まったときも、更新が通った会社の履歴は書く
    this.el('tmk-ov-csv').classList.remove('on');
    const doneLabel = this._csvDoneLabel || 'CSV取込';
    if (!fail && !tail) this.toast(`${doneN}社を更新しました（${doneLabel}・履歴記録済み）`);
    else {
      const rest = cids.length - doneN;
      alert(`${doneLabel}に失敗しました。\n\n` + [fail, tail].filter(Boolean).join('\n') + '\n\n' +
        (doneN ? `※ ${doneN}社は取り込み済みです${noHist ? '' : '（変更履歴で確認できます）'}。` + (rest ? `残りの${rest}社は取り込んでいません。` : '') : '※ 変更は反映されていません。') +
        (noHist ? '\n\n🔴 次の会社は更新済みですが、変更履歴を書けていません: ' + noHist.join('・') + '\n管理者に知らせてください。' : ''));
    }
    if (this.view === 'list') this.renderList();
    else if (this.view === 'hojin') this.renderHojinBulk();   // 番号が入った会社は一覧から外れる
  },

  // ===== ⌘K コマンドパレット =====
  openCmd() {
    const ov = this.el('tmk-ov-cmd');
    const inp = this.el('tmk-cmd-input');
    if (!ov || !inp) return;
    inp.value = '';
    this._cmdSel = 0;
    this.buildCmd('');
    ov.classList.add('on');
    setTimeout(() => inp.focus(), 30);
    inp.oninput = () => { this._cmdSel = 0; this.buildCmd(inp.value); };
  },

  buildCmd(q) {
    const nq = this.norm(q);
    const hits = this.codeHits(nq);
    this._cmdItems = this.hitsFirst((this.rows || []).filter(r => !nq || hits[r.company_id] || this.norm(r.official_name).includes(nq)
      || this.norm((this.codesByCid[r.company_id] || {}).tera).includes(nq) || this.norm(String(r.company_id)).includes(nq)), hits)
      .slice(0, 10)
      .map(r => ({ label: `🏢 ${r.official_name}  (No.${+r.company_id}${(this.codesByCid[r.company_id] || {}).tera ? ' / ' + (this.codesByCid[r.company_id] || {}).tera : ''})${hits[r.company_id] && hits[r.company_id].rank === 1 ? '　旧コード ' + hits[r.company_id].code : ''}`, cid: r.company_id }));
    this.drawCmd();
  },

  drawCmd() {
    const list = this.el('tmk-cmd-list');
    if (!list) return;
    list.innerHTML = this._cmdItems.map((it, i) => `<div class="cmdrow ${i === this._cmdSel ? 'sel' : ''}" data-i="${i}">${this.esc(it.label)}</div>`).join('') || '<div class="cmdrow mf">該当なし</div>';
    list.querySelectorAll('[data-i]').forEach(r => r.onclick = () => {
      const it = this._cmdItems[+r.dataset.i];
      this.el('tmk-ov-cmd').classList.remove('on');
      if (it) this.openDetail(it.cid);
    });
  },

  cmdKey(e) {
    if (e.key === 'ArrowDown') { this._cmdSel = Math.min(this._cmdItems.length - 1, this._cmdSel + 1); this.drawCmd(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { this._cmdSel = Math.max(0, this._cmdSel - 1); this.drawCmd(); e.preventDefault(); }
    else if (e.key === 'Enter' && this._cmdItems[this._cmdSel]) {
      const it = this._cmdItems[this._cmdSel];
      this.el('tmk-ov-cmd').classList.remove('on');
      this.openDetail(it.cid);
    }
  },
};

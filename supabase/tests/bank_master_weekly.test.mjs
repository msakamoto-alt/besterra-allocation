// 銀行マスタの毎週の更新（supabase/bank_master_weekly.sql と Edge Function bank-master-weekly）を、手元の PostgreSQL（PGlite）で通す
// 使い方: node bank_master_weekly.test.mjs [tera の取込用 CSV] [batch9 の SQL] [取得元の CSV]      → 最後に ALL OK
//   引数なし = 中に持っている架空の銀行・店（6 銀行・24 店）だけで、すべての道筋を通す（どこでも動く）
//   3 つ渡す = 本番と同じ姿（tera の取込用 CSV を入れて batch9 を流した姿）に、取得元の本物の CSV を毎週の更新で置き、
//              何も変わらないこと・正式名が戻らないこと・書き出しが 1 バイトも変わらないことまで見る
//   環境変数 BANK_WEEKLY_EXTRA_SQL＝本番に貼る一回きりの SQL（関数の置き換え）のパス。毎週の SQL のあとに流してから、同じ試験を通す
//   Edge Function はこのファイルが index.ts をそのまま読む（取得元と DB を差し替えて runWeekly を通す）。
//   CSV・SQL は経理の資料と公開の一覧から作ったもの＝ git に入れない（このファイルには架空の名前しか無い）
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWeekly, parsePage, parseSourceCsv, HEADER, PAGE_URL, VERSION } from '../functions/bank-master-weekly/index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(HERE, '..', f), 'utf8');
const ddl = read(path.join('torihikisaki_prod', 'prod_01_schema_rls.sql'));
const extractTable = (name) => ddl.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\([\\s\\S]*?\\n\\);`, 'i'))[0];
const BM = read('bank_master.sql');
const ILOG = read('integration_log.sql');
const HEALTH = read('integration_health.sql');
const HEALTH_NO_CRON = HEALTH.slice(0, HEALTH.indexOf('-- ===== 5.'));
const WEEKLY = read('bank_master_weekly.sql');
const EXTRA = process.env.BANK_WEEKLY_EXTRA_SQL ? fs.readFileSync(process.env.BANK_WEEKLY_EXTRA_SQL, 'utf8') : '';
const [TERA_CSV, BATCH9_SQL, SOURCE_CSV] = process.argv.slice(2);

let fails = 0;
const show = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? Number(x) : x));
const ok = (label, cond, info) => { console.log((cond ? 'OK   ' : 'FAIL ') + label + (info !== undefined && !cond ? '  ' + show(info) : '')); if (!cond) fails++; };
const section = (t) => console.log('\n== ' + t);

// ---------- DB ----------
async function newDb(seed) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create function app_role() returns text language sql stable as $$ select coalesce(nullif(current_setting('test.role', true), ''), 'admin') $$;`);
  await pg.exec(['company', 'bank_account'].map(extractTable).join('\n'));
  await pg.exec('create table audit_logs (id bigserial primary key, at timestamptz not null default now(), table_name text, op text, changes jsonb);');
  await pg.exec(BM);
  await pg.exec(ILOG);
  await pg.exec(HEALTH_NO_CRON);
  if (seed) await seed(pg);
  const res = await pg.exec(WEEKLY);
  if (EXTRA) await pg.exec(EXTRA);
  return { pg, result: res[res.length - 1].rows[0] };
}
const one = async (pg, q, p) => (await pg.query(q, p)).rows[0];
const all = async (pg, q, p) => (await pg.query(q, p)).rows;
const errOf = async (pg, q, p) => { try { await pg.query(q, p); return null; } catch (e) { return e.message; } };
// PostgREST の rpc と同じ形（名前つきの引数・jsonb は JSON で・戻りは JSON の値）
const rpcOf = (pg) => async (fn, params) => {
  const keys = Object.keys(params);
  const isObj = (v) => v !== null && typeof v === 'object';
  const vals = keys.map((k) => (isObj(params[k]) ? JSON.stringify(params[k]) : params[k]));
  const args = keys.map((k, i) => `${k} => $${i + 1}${isObj(params[k]) ? '::jsonb' : ''}`);
  const r = (await pg.query(`select public.${fn}(${args.join(', ')}) as r`, vals)).rows[0].r;
  return typeof r === 'bigint' ? Number(r) : r;
};
const lastLog = (pg) => one(pg, `select id, kind, trigger, actor, counts, message, meta, duration_ms from integration_log where system = 'bank_master' order by id desc limit 1`);
const bankHealth = (pg) => one(pg, `select ok, detail, last_success from integration_health_core() where alert_key = 'bank_master_weekly'`);
const setting = (pg, sets) => pg.query(`update bank_master_weekly_setting set ${sets} where id = 1`);
const stagedOf = async (pg, run) => (await one(pg, 'select count(*)::int n from bank_master_stage where run_id = $1', [run])).n;
const today = async (pg) => (await one(pg, `select (now() at time zone 'Asia/Tokyo')::date::text d`)).d;

// ---------- 取得元（架空のページと CSV）----------
const ymd = (fileName) => fileName.match(/(\d{4})(\d{2})(\d{2})/).slice(1);
const pageHtml = (fileName, pageDate) => {
  const [y, m, d] = pageDate.split('-');
  const [fy, fm] = ymd(fileName);
  return `<html><body><h1>最新の銀行コード</h1><p>CSV最終更新日：${y}年${+m}月${+d}日</p>
    <a href="https://senrinomitiwohitoaside.com/wp-content/uploads/${fy}/${fm}/${fileName}">CSV をダウンロード</a>
    <a href="https://senrinomitiwohitoaside.com/wp-content/uploads/${fy}/${fm}/${fileName}">（もう一度）</a></body></html>`;
};
const toCsv = (rows, header = HEADER) => Buffer.from('﻿' + [header.join(','),
  ...rows.map((r) => [r.bank, r.bank.replace(/銀行$/, ''), r.bankKana, r.name, r.kana, r.bc, r.br, '0'].join(','))].join('\r\n') + '\r\n', 'utf8');
function sourceOf(pg, fileName, pageDate, csv, opt = {}) {
  const calls = { page: 0, csv: 0 };
  const deps = {
    fetchText: async (u) => { calls.page++; if (u !== PAGE_URL) throw new Error('ページの URL が違う ' + u); return opt.html ?? pageHtml(fileName, pageDate); },
    fetchBytes: async (u) => {
      calls.csv++;
      if (!u.endsWith('/' + fileName)) throw new Error('CSV の URL が違う ' + u);
      if (opt.failCsv) throw new Error('取得元に届きませんでした（試験）');
      return typeof csv === 'function' ? csv() : csv;
    },
    rpc: rpcOf(pg),
  };
  return { deps, calls };
}

// 架空の銀行・店。2004・0401・0484 は取得元の名前（src）と正式名（off）が違う＝本番と同じ形
const BANKS = [
  { bc: '0001', src: 'テスト第一銀行', off: 'テスト第一銀行', kana: 'ﾃｽﾄﾀﾞｲｲﾁ', n: 10 },
  { bc: '0005', src: 'テスト第五銀行', off: 'テスト第五銀行', kana: 'ﾃｽﾄﾀﾞｲｺﾞ', n: 5 },
  { bc: '0401', src: 'テスト・エヌ・エイ銀行', off: 'テスト・エヌ・エイ', kana: 'ﾃｽﾄｴﾇｴｲ', n: 1 },
  { bc: '0484', src: 'テスト・リミテッド銀行', off: 'テスト・リミテッド', kana: 'ﾃｽﾄﾘﾐﾃﾂﾄﾞ', n: 1 },
  { bc: '1234', src: 'テスト信用金庫', off: 'テスト信用金庫', kana: 'ﾃｽﾄｼﾝｷﾝ', n: 4 },
  { bc: '2004', src: 'テスト中央金庫', off: 'テスト組合中央金庫', kana: 'ﾃｽﾄﾁﾕｳｵｳ', n: 3 },
];
const OFFICIAL = Object.fromEntries(BANKS.filter((b) => b.src !== b.off).map((b) => [b.bc, b.off]));
const baseRows = () => BANKS.flatMap((b) => Array.from({ length: b.n }, (_, i) => {
  const br = String(i + 1).padStart(3, '0');
  return { bc: b.bc, br, bank: b.src, bankKana: b.kana, name: `支店${br}`, kana: `ｼﾃﾝ${br}` };
}));
const N = baseRows().length;   // 24
// 今の銀行マスタ＝前に反映した一覧（bank_data-20261101.csv・正式名に直したあと）。所在地などは前の tera の取込から入っている形
async function seedFake(pg) {
  const run = (await one(pg, `insert into bank_master_run(source, file_name, as_of, mode, actor) values ('bank_data（快適生活IT力）', 'bank_data-20261101.csv', date '2026-11-01', 'latest', '試験の準備') returning run_id::int`)).run_id;
  for (const r of baseRows()) {
    await pg.query(`insert into bank_master_stage(run_id, bank_code, branch_code, bank_name, bank_kana, branch_name, branch_kana, postal_code, address, phone, clearing_no)
                    values ($1, $2, $3, $4, $5, $6, $7, '100-0001', '東京都千代田区（試験）', '03-0000-0000', '0101')`,
    [run, r.bc, r.br, OFFICIAL[r.bc] || r.bank, r.bankKana, r.name, r.kana]);
  }
  await pg.query('select bank_master_apply($1, true)', [run]);
  await pg.exec(`insert into company(company_id, official_name, is_suspended) values ('90001', '試験 有効A', false), ('90002', '試験 有効B', false), ('90003', '試験 停止', true)`);
  const ins = `insert into bank_account(company_id, priority, bank_name, bank_code, branch_code, account_type, account_number) values ($1, 1, 'x', $2, $3, '普', '0000001')`;
  await pg.query(ins, ['90001', '0001', '002']);
  await pg.query(ins, ['90002', '1234', '004']);
  await pg.query(ins, ['90003', '0005', '005']);
}

// ======================================================================
section('A. SQL を入れる（前提の確かめ・結果の 1 行・2 回目・見張りの形が違うとき）');
{
  const { pg, result } = await newDb(seedFake);
  ok('結果の 1 行: 表 2・関数 10・正式名 3・自動の反映はオフ・見張りの本体は新しい形', Number(result.tables_2) === 2 && Number(result.functions_10) === 10
    && Number(result.overrides) === 3 && result.auto_apply === false && result.health_core_new === true, result);
  ok('正式名の表＝今の銀行マスタの名前を写した 3 行（取得元の名前ではない）',
    result.override_names === `0401 ${OFFICIAL['0401']}・0484 ${OFFICIAL['0484']}・2004 ${OFFICIAL['2004']}`, result.override_names);
  ok('見張りの銀行マスタの行: 動く前は ok（最後に見た日 まだ無し）', /^true｜最後に見た日 まだ無し/.test(result.bank_health), result.bank_health);
  const again = await pg.exec(WEEKLY);
  const r2 = again[again.length - 1].rows[0];
  ok('2 回目も通る（何も増えない）', Number(r2.overrides) === 3 && Number(r2.functions_10) === 10 && r2.health_core_new === true, r2);
  const rows = await all(pg, 'select alert_key, ok, detail from integration_health_core() order by alert_key');
  ok('見張りの前からの行（配置の取込）はそのまま', rows.some((x) => x.alert_key === 'sf_import' && x.ok === false && x.detail === '取込の記録がありません'), rows);
  const priv = await one(pg, `select has_function_privilege('authenticated', 'public.bank_master_weekly_begin(text, date, jsonb)', 'execute') a,
      has_function_privilege('anon', 'public.bank_master_weekly_finish(bigint, jsonb)', 'execute') b,
      has_function_privilege('service_role', 'public.bank_master_weekly_stage(bigint, jsonb)', 'execute') c,
      has_function_privilege('authenticated', 'public.bank_master_weekly_apply(bigint, boolean)', 'execute') d,
      has_table_privilege('authenticated', 'public.bank_master_weekly_setting', 'select') e,
      has_table_privilege('authenticated', 'public.bank_name_override', 'select') f,
      has_table_privilege('authenticated', 'public.bank_name_override', 'insert') g`);
  ok('権限: 毎週の口は service_role だけ・設定は画面から読めない・正式名の表は読むだけ', priv.a === false && priv.b === false && priv.c === true && priv.d === false
    && priv.e === false && priv.f === true && priv.g === false, priv);
  const t = await one(pg, `insert into bank_name_override(bank_code, name, created_at) values ('0001', 'テスト第一銀行', timestamptz '2000-01-01') returning created_at > now() - interval '1 minute' as fresh`);
  ok('正式名の表の登録日時は DB が付ける（人が入れた日時は使わない）', t.fresh === true);
  await pg.query(`delete from bank_name_override where bank_code = '0001'`);
}
{
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create function app_role() returns text language sql stable as $$ select 'admin' $$;`);
  await pg.exec(['company', 'bank_account'].map(extractTable).join('\n'));
  await pg.exec('create table audit_logs (id bigserial primary key, at timestamptz not null default now(), table_name text, op text, changes jsonb);');
  await pg.exec(BM); await pg.exec(ILOG);
  await pg.exec(HEALTH_NO_CRON.replace('-- --- 配置の取込 ---', '-- --- 配置の取込（本番で手で直した形の試験） ---'));
  let msg = null;
  try { await pg.exec(WEEKLY); } catch (e) { msg = e.message; }
  ok('見張りの本体がリポジトリの形と違えば、何もせずに止まる', /形と違います/.test(msg || '') && (await one(pg, `select to_regclass('public.bank_master_weekly_setting') is null as none`)).none === true, msg);
  const pg2 = new PGlite();
  await pg2.exec(`create role anon; create role authenticated; create role service_role;`);
  let msg2 = null;
  try { await pg2.exec(WEEKLY); } catch (e) { msg2 = e.message; }
  ok('銀行マスタが入っていない DB では、何もせずに止まる', /銀行マスタ（bank_master.sql）が入っていません/.test(msg2 || ''), msg2);
}

// ======================================================================
section('B. ページと CSV を読む（Edge Function の中の確かめ）');
{
  const p = parsePage(pageHtml('bank_data-20261118.csv', '2026-11-18'));
  ok('ページ: CSV最終更新日・直リンク・ファイル名・ファイル名の日付', p.pageDate === '2026-11-18' && p.fileName === 'bank_data-20261118.csv'
    && p.csvUrl === 'https://senrinomitiwohitoaside.com/wp-content/uploads/2026/11/bank_data-20261118.csv' && p.fileDate === '2026-11-18', p);
  const bad = (html) => { try { parsePage(html); return null; } catch (e) { return e.reasons || [e.message]; } };
  ok('ページ: 日付が無い・リンクが無い → 止める理由が 2 つ', show(bad('<p>なにもない</p>')) === show(['ページに「CSV最終更新日：YYYY年M月D日」が見つかりません', 'ページに取得元のサイトの CSV（bank_data-YYYYMMDD.csv）へのリンクが見つかりません']));
  ok('ページ: 別のサイトの CSV へのリンクは使わない', (bad('<p>CSV最終更新日：2026年11月18日</p><a href="https://example.com/wp-content/uploads/2026/11/bank_data-20261118.csv">x</a>') || []).length === 1);
  ok('ページ: あり得ない日付は止める', (bad(pageHtml('bank_data-20261340.csv', '2026-11-18')) || []).some((m) => /日付になっていません/.test(m)));
  const g = parseSourceCsv(toCsv(baseRows()), 10);
  ok(`CSV: ${N} 行・6 銀行・置く行は tera の形式の先頭 10 項目（所在地など 4 つは空）`, g.reasons.length === 0 && g.count === N && g.banks === 6
    && show(g.rows[0]) === show(['0001', '001', 'ﾃｽﾄﾀﾞｲｲﾁ', 'テスト第一銀行', 'ｼﾃﾝ001', '支店001', '', '', '', '']), g.reasons);
  const reasonsOf = (rows, header, min = 10) => parseSourceCsv(toCsv(rows, header), min).reasons;
  const r0 = baseRows();
  ok('CSV: 見出しが変われば止める', /見出しの行が前と違います/.test(reasonsOf(r0, [...HEADER.slice(0, 7), 'ゆうちょ'])[0] || ''));
  ok('CSV: 行が少なければ止める（欠けた一覧）', /一覧の行が 24 しかありません（30 より少ない/.test(reasonsOf(r0, HEADER, 30)[0] || ''));
  const mod = (f) => { const rows = baseRows(); f(rows); return reasonsOf(rows); };
  ok('CSV: 全角のカナ → 止める', mod((rows) => { rows[0].kana = 'シテン'; }).some((m) => /半角でない字/.test(m)));
  ok('CSV: tera の桁を超える名前 → 止める', mod((rows) => { rows[1].name = 'あ'.repeat(31); }).some((m) => /30 桁を超えています/.test(m)));
  ok('CSV: Shift_JIS に無い字 → 止める', mod((rows) => { rows[2].name = '𠮷野'; }).some((m) => /Shift_JIS に無い字/.test(m)));
  ok('CSV: 引用符 → 止める', mod((rows) => { rows[3].name = '"支店"'; }).some((m) => /引用符/.test(m)));
  ok('CSV: 銀行コードの形 → 止める', mod((rows) => { rows[4].bc = '1'; }).some((m) => /4 桁の数字ではありません/.test(m)));
  ok('CSV: 同じ店が 2 行 → 止める', mod((rows) => { rows.push({ ...rows[0] }); }).some((m) => /2 行あります/.test(m)));
  ok('CSV: 同じ銀行で名前が 2 通り → 止める', mod((rows) => { rows[1].bank = 'テスト第一ぎんこう'; }).some((m) => /前の行と違います/.test(m)));
  ok('CSV: 支店カナが空の行は置く（空のまま＝今の値を残す）', (() => { const rows = baseRows(); rows[5].kana = ''; const p2 = parseSourceCsv(toCsv(rows), 10); return p2.reasons.length === 0 && p2.emptyBranchKana === 1 && p2.rows[5][4] === ''; })());
  ok('CSV: UTF-8 でなければ止める', /UTF-8 ではありません/.test(parseSourceCsv(Uint8Array.of(0x82, 0xa0, 0xff), 1).reasons[0] || ''));
}

// ======================================================================
section('C. 毎週の 1 回（前と同じ・下見だけ・反映・止める・見送る・エラー・見張り）');
{
  const { pg } = await newDb(seedFake);
  await setting(pg, 'min_rows = 10, stale_days = 36500');   // 架空の日付が古くなっても C11 以外で「更新していない」が出ないように
  const run = async (fileName, pageDate, rows, opt) => { const s = sourceOf(pg, fileName, pageDate, toCsv(rows), opt); const r = await runWeekly(s.deps, { chunk: 7 }); return { r, calls: s.calls }; };

  // C1 前と同じ一覧
  let { r, calls } = await run('bank_data-20261101.csv', '2026-11-01', baseRows());
  let L = await lastLog(pg);
  ok('C1 前に反映した一覧と同じ → same・CSV は取りに行かない', r.status === 'same' && calls.page === 1 && calls.csv === 0 && r.version === VERSION, { r, calls });
  ok('C1 連携ログ: bank_master・run・same・ページの日付・関数の名乗り', L.kind === 'run' && L.meta.status === 'same' && L.meta.page_date === '2026-11-01'
    && L.trigger === '自動（毎週）' && L.actor === 'bank-master-weekly' && /前と同じ/.test(L.message), L);
  let H = await bankHealth(pg);
  ok('C1 見張り: ok・最後に見た日と取得元の更新日', H.ok === true && /最後に見た日 \d{4}-\d{2}-\d{2}・取得元の CSV最終更新日 2026-11-01/.test(H.detail), H);
  ok('C1 動いている印は外れている', (await one(pg, 'select busy_since is null as f from bank_master_weekly_setting')).f === true);

  // C2 新しい一覧・中身は同じ（取得元の名前は正式名と違う）・自動の反映はオフ → 下見だけ
  ({ r, calls } = await run('bank_data-20261102.csv', '2026-11-02', baseRows()));
  const run2 = r.run_id;
  ok('C2 新しい一覧 → preview（自動の反映はオフ）・CSV を 1 回取った・7 行ずつ置いた', r.status === 'preview' && calls.csv === 1 && r.rows === N && await stagedOf(pg, run2) === N, r);
  ok('C2 正式名で置き換えた＝銀行の改称は出ない・変わる店も無い', show(r.counts) === '{}' && /変わる銀行・店はありません/.test(r.message), r);
  L = await lastLog(pg);
  ok('C2 連携ログ: preview・置き換えた行 5・置いた行・CSV の大きさ・かかった時間', L.meta.status === 'preview' && L.meta.overridden_rows === 5 && Number(L.meta.staged) === N
    && L.meta.rows === N && L.meta.bytes > 0 && L.duration_ms !== null && L.meta.file_name === 'bank_data-20261102.csv', L);
  H = await bankHealth(pg);
  ok('C2 見張り: 反映を待っている（画面の帯・Teams に出る）', H.ok === false && /^新しい一覧を置きました（bank_data-20261102\.csv・基準日 2026-11-02・自動の反映はまだオフ）/.test(H.detail), H);
  ({ r, calls } = await run('bank_data-20261102.csv', '2026-11-02', baseRows()));
  ok('C2 次の週も同じ一覧 → pending（置き直さない・CSV を取らない）', r.status === 'pending' && r.run_id === run2 && calls.csv === 0 && await stagedOf(pg, run2) === N, r);
  ok('C2 見張りは待ったまま', (await bankHealth(pg)).ok === false);
  const a2 = await one(pg, 'select bank_master_weekly_apply($1) as j', [run2]);
  ok('C2 管理者が反映 → 変わった店なし・基準日が進む', a2.j['置いた行'] === N && a2.j['変更なし'] === N && (await one(pg, `select bank_master_state()->>'as_of' d`)).d === '2026-11-02', a2.j);
  L = await lastLog(pg);
  ok('C2 連携ログ: applied（手動・SQL Editor）', L.meta.status === 'applied' && L.trigger === '手動（SQL）' && L.actor === 'SQL Editor' && /管理者が反映しました/.test(L.message), L);
  ok('C2 見張り: ok に戻る・変わった店が無いのでお知らせは無い', (await bankHealth(pg)).ok === true && (await one(pg, `select count(*)::int n from integration_alert where alert_key like 'info:%'`)).n === 0);
  ok('C2 銀行名は正式名のまま', show(await all(pg, `select bank_code, name from bank where bank_code in ('0401', '0484', '2004') order by 1`))
    === show(Object.entries(OFFICIAL).sort().map(([k, v]) => ({ bank_code: k, name: v }))));

  // C3 自動の反映をオンにして、小さな変わり（新設 1・改称 2・廃止 1）→ 反映・お知らせ
  await setting(pg, 'auto_apply = true');
  const r3 = baseRows();
  r3.push({ bc: '0001', br: '011', bank: 'テスト第一銀行', bankKana: 'ﾃｽﾄﾀﾞｲｲﾁ', name: '新しい支店', kana: 'ｱﾀﾗｼｲｼﾃﾝ' });
  r3.find((x) => x.bc === '0001' && x.br === '003').name = '名前を変えた支店';
  r3.find((x) => x.bc === '0005' && x.br === '001').kana = 'ｶﾅｦｶｴﾀ';
  const gone = r3.findIndex((x) => x.bc === '1234' && x.br === '004');   // 有効な会社 90002 の口座がある店
  r3.splice(gone, 1);
  ({ r } = await run('bank_data-20261103.csv', '2026-11-03', r3));
  ok('C3 自動で反映 → applied・店の新設 1・改称 2・廃止 1', r.status === 'applied' && r.counts['店:新設'] === 1 && r.counts['店:改称'] === 2 && r.counts['店:廃止'] === 1 && !r.counts['銀行:改称'], r);
  L = await lastLog(pg);
  ok('C3 廃止の店になった有効な会社の口座 1 件（停止した会社は数えない）', L.meta.accounts_on_abolished_active === 1 && /廃止の店になった有効な会社の口座 1 件/.test(L.message), L);
  const info = await all(pg, `select alert_key, title, detail from integration_alert where alert_key like 'info:%'`);
  ok('C3 お知らせ 1 行（Teams の RSS へ）: 変わった数・口座・tera への取込は経理で', info.length === 1 && info[0].alert_key === 'info:bank_master_weekly:' + r.run_id
    && /店の新設 1・店の改称 2・店の廃止 1/.test(info[0].detail) && /口座が 1 件/.test(info[0].detail) && /tera への取込は経理で/.test(info[0].detail), info);
  const nb = await one(pg, `select name, kana, postal_code, address from bank_branch where bank_code = '0001' and branch_code = '011'`);
  const keep = await one(pg, `select name, postal_code, address from bank_branch where bank_code = '0001' and branch_code = '003'`);
  ok('C3 新しい店は所在地などが空・名前を変えた店は所在地などがそのまま', nb.name === '新しい支店' && nb.postal_code === null && nb.address === null
    && keep.name === '名前を変えた支店' && keep.postal_code === '100-0001' && keep.address === '東京都千代田区（試験）', { nb, keep });
  const chk = await all(pg, `select company_id, reason from v_bank_account_check order by 1`);
  ok('C3 口座の点検に、廃止の店の口座（有効な会社 90002）が並ぶ', chk.some((x) => x.company_id === '90002' && x.reason === '廃止の店'), chk);
  ok('C3 見張り: ok・銀行名は正式名のまま', (await bankHealth(pg)).ok === true && (await one(pg, `select name from bank where bank_code = '2004'`)).name === OFFICIAL['2004']);

  // C4 変わる店が多い → 止める → 次の週は pending → 見送る → もう見ない
  await setting(pg, 'max_branch_changes = 2');
  const r4 = [...r3, ...['012', '013', '014'].map((br) => ({ bc: '0001', br, bank: 'テスト第一銀行', bankKana: 'ﾃｽﾄﾀﾞｲｲﾁ', name: '新設' + br, kana: 'ｼﾝｾﾂ' + br }))];
  ({ r } = await run('bank_data-20261104.csv', '2026-11-04', r4));
  const run4 = r.run_id;
  ok('C4 変わる店が 3（2 を超える）→ stopped・置いた一覧は残る', r.status === 'stopped' && r.reasons.some((m) => /変わる店が 3 あります（2 を超えると止める）/.test(m)) && await stagedOf(pg, run4) === r4.length, r);
  ok('C4 知らせの「反映するなら」＝DB の決まりでは止めていないので apply だけ', r.message.includes(`／反映するなら select bank_master_weekly_apply(${run4});／`) && !r.message.includes('このままでは'), r.message);
  H = await bankHealth(pg);
  ok('C4 見張り: 止めた理由と、見る・反映する・見送る SQL', H.ok === false && /^止めました（bank_data-20261104\.csv/.test(H.detail) && /bank_master_weekly_dismiss\(/.test(H.detail), H);
  const rec = await one(pg, 'select integration_health_record() as n');
  const al = await all(pg, `select alert_key, title from integration_alert where alert_key = 'bank_master_weekly'`);
  ok('C4 1 時間おきの点検が Teams の警報を 1 行積む', rec.n >= 1 && al.length === 1 && /銀行マスタの毎週の更新/.test(al[0].title), al);
  await pg.exec(`set test.role = 'accounting'`);
  const band = await all(pg, `select alert_key from integration_health() where not ok`);
  await pg.exec(`set test.role = 'viewer'`);
  const band2 = await all(pg, `select alert_key from integration_health()`);
  await pg.exec(`reset test.role`);
  ok('C4 画面の帯: 経理に出る・ほかの役割には出ない', band.some((x) => x.alert_key === 'bank_master_weekly') && band2.length === 0, { band, band2 });
  ({ r, calls } = await run('bank_data-20261104.csv', '2026-11-04', r4));
  ok('C4 次の週も同じ一覧 → pending（CSV を取らない）', r.status === 'pending' && calls.csv === 0, r);
  const d4 = await one(pg, `select bank_master_weekly_dismiss($1, '試験で見送る') as n`, [run4]);
  L = await lastLog(pg);
  ok('C4 管理者が見送る → 置き場が空・記録 dismissed', Number(d4.n) === r4.length && await stagedOf(pg, run4) === 0 && L.meta.status === 'dismissed' && /試験で見送る/.test(L.message), L);
  ok('C4 見張り: ok に戻る', (await bankHealth(pg)).ok === true);
  ({ r, calls } = await run('bank_data-20261104.csv', '2026-11-04', r4));
  ok('C4 見送った一覧は、次の週から見ない（dismissed・CSV を取らない）', r.status === 'dismissed' && calls.csv === 0, r);
  await setting(pg, 'max_branch_changes = 100');

  // C5 銀行の新設 → 止める → 次の週に新しい一覧が出たら、前の一覧は見送って新しい一覧を見る → 管理者が反映
  const r5 = [...r3, { bc: '7777', br: '001', bank: 'テスト新銀行', bankKana: 'ﾃｽﾄｼﾝ', name: '本店', kana: 'ﾎﾝﾃﾝ' }];
  ({ r } = await run('bank_data-20261105.csv', '2026-11-05', r5));
  const run5 = r.run_id;
  ok('C5 銀行の新設 → stopped（どの銀行かを書く）', r.status === 'stopped' && r.reasons.some((m) => /銀行の新設・改称・廃止・復活があります（7777 テスト新銀行の新設）/.test(m)), r);
  ok('C5 知らせの「反映するなら」＝apply だけ（銀行の変わりは中身を見れば反映できる）', r.message.includes(`／反映するなら select bank_master_weekly_apply(${run5});／`), r.message);
  ({ r } = await run('bank_data-20261106.csv', '2026-11-06', r5));
  const run6 = r.run_id;
  const sup = await one(pg, `select message, meta from integration_log where system = 'bank_master' and meta->>'status' = 'dismissed' and meta->>'run_id' = $1`, [String(run5)]);
  ok('C5 新しい一覧が出た → 前に止めた一覧は見送り（置き場は空）・新しい一覧も止める', r.status === 'stopped' && run6 !== run5 && await stagedOf(pg, run5) === 0
    && sup && sup.meta.superseded_by === 'bank_data-20261106.csv' && /前に止めた一覧（bank_data-20261105\.csv/.test(sup.message), { r, sup });
  ok('C5 見張りは新しい一覧のほうを出す', /bank_data-20261106\.csv/.test((await bankHealth(pg)).detail));
  const a6 = await one(pg, 'select bank_master_weekly_apply($1) as j', [run6]);
  ok('C5 管理者が反映 → 銀行の新設 1・店の新設 1・お知らせ', a6.j['銀行:新設'] === 1 && a6.j['店:新設'] === 1
    && (await one(pg, `select count(*)::int n from integration_alert where alert_key = $1`, ['info:bank_master_weekly:' + run6])).n === 1, a6.j);

  // C6 基準日が古い一覧（DB の止め）→ 止める・見送る
  ({ r } = await run('bank_data-20261020.csv', '2026-10-20', r5));
  ok('C6 今の基準日より古い一覧 → stopped（DB の理由）', r.status === 'stopped' && r.reasons.some((m) => /より古いので反映しません/.test(m)), r);
  ok('C6 知らせ: 「このままでは反映できません」・apply を勧めない（見送るだけ）', r.message.includes('／このままでは反映できません／見送るなら select bank_master_weekly_dismiss(') && !r.message.includes('bank_master_weekly_apply('), r.message);
  await pg.query(`select bank_master_weekly_dismiss($1)`, [r.run_id]);

  // C7 5% を超える廃止 → 止める → 一覧が欠けていないと確かめて通す
  const r7 = r5.filter((x) => !(x.bc === '0001' && ['008', '009'].includes(x.br)));
  ({ r } = await run('bank_data-20261107.csv', '2026-11-07', r7));
  ok('C7 5% を超える廃止 → stopped', r.status === 'stopped' && r.reasons.some((m) => /5% を超える/.test(m)), r);
  ok('C7 知らせの「反映するなら」＝一覧が欠けていないことを確かめて apply(n, true)', r.message.includes(`／一覧が欠けていないことを確かめて、反映するなら select bank_master_weekly_apply(${r.run_id}, true);／`)
    && !r.message.includes(`bank_master_weekly_apply(${r.run_id});`), r.message);
  const e7 = await errOf(pg, 'select bank_master_weekly_apply($1)', [r.run_id]);
  const a7 = await one(pg, 'select bank_master_weekly_apply($1, true) as j', [r.run_id]);
  ok('C7 そのままでは反映できない・確かめて true で通す', /5% を超える/.test(e7 || '') && a7.j['店:廃止'] === 2, { e7, a7: a7.j });

  // C8 形が違う CSV → 止める（取込の行は作らない）
  const runsBefore = (await one(pg, 'select count(*)::int n from bank_master_run')).n;
  ({ r, calls } = await run('bank_data-20261108.csv', '2026-11-08', r7, { }));
  // ↑ 中身は同じ＝変わりなしで反映（自動）。次に見出しの違う CSV を出す
  ok('C8 前の週: 変わりなしで反映（applied・お知らせなし）', r.status === 'applied' && /変わった銀行・店はありません/.test(r.message), r);
  const bad = sourceOf(pg, 'bank_data-20261109.csv', '2026-11-09', toCsv(r7, [...HEADER.slice(0, 7), '記号']));
  r = await runWeekly(bad.deps);
  L = await lastLog(pg);
  ok('C8 見出しが違う CSV → stopped・取込の行は作らない', r.status === 'stopped' && (await one(pg, 'select count(*)::int n from bank_master_run')).n === runsBefore + 1
    && L.meta.status === 'stopped' && L.meta.file_name === 'bank_data-20261109.csv' && /形が違うので止めました/.test(L.message), { r, L });
  H = await bankHealth(pg);
  ok('C8 見張り: 形が違うので止めた', H.ok === false && /形が違うので止めました/.test(H.detail), H);
  const pageBad = { fetchText: async () => '<html>作りが変わったページ</html>', fetchBytes: async () => { throw new Error('取らないはず'); }, rpc: rpcOf(pg) };
  r = await runWeekly(pageBad);
  ok('C8 ページの形が違う → stopped（CSV は取らない）', r.status === 'stopped' && /ページの形が変わった/.test(r.message), r);
  ({ r } = await run('bank_data-20261109.csv', '2026-11-09', r7));
  ok('C8 直った CSV が出れば、同じファイル名でも見る（止めた記録は一覧に取込の行が無い）', r.status === 'applied', r);
  ok('C8 見張り: ok に戻る', (await bankHealth(pg)).ok === true);

  // C9 取得元に届かない → error → 次の週に直る
  ({ r } = await run('bank_data-20261110.csv', '2026-11-10', r7, { failCsv: true }));
  L = await lastLog(pg);
  H = await bankHealth(pg);
  ok('C9 CSV を取れない → error・連携ログ error・見張り', r.status === 'error' && L.kind === 'error' && /届きませんでした/.test(L.message)
    && H.ok === false && /^毎週の確かめでエラーが出ました/.test(H.detail), { r, L, H });
  ok('C9 動いている印は外れている（次の週に動ける）', (await one(pg, 'select busy_since is null as f from bank_master_weekly_setting')).f === true);
  ({ r } = await run('bank_data-20261110.csv', '2026-11-10', r7));
  ok('C9 次の週 → 見る', r.status === 'applied' && (await bankHealth(pg)).ok === true, r);

  // C10 同時に 2 本 → 後の 1 本は見送る（見張りには数えない）
  await pg.query(`update bank_master_weekly_setting set busy_since = now() where id = 1`);
  ({ r, calls } = await run('bank_data-20261111.csv', '2026-11-11', r7));
  L = await lastLog(pg);
  ok('C10 別の 1 本が動いている → busy・kind skip・CSV を取らない・見張りは ok のまま', r.status === 'busy' && L.kind === 'skip' && calls.csv === 0 && (await bankHealth(pg)).ok === true, { r, L });
  await pg.query(`update bank_master_weekly_setting set busy_since = now() - interval '20 minutes' where id = 1`);
  ({ r } = await run('bank_data-20261111.csv', '2026-11-11', r7));
  ok('C10 印が 15 分より古ければ（前の 1 本が落ちた）動ける', r.status === 'applied', r);

  // C11 動いていない・取得元が更新していない
  await pg.query(`update integration_log set at = at - interval '9 days' where system = 'bank_master'`);
  H = await bankHealth(pg);
  ok('C11 9 日動いていない → 見張り', H.ok === false && /^9 日、毎週の確かめが動いていません/.test(H.detail), H);
  const d = await today(pg);
  const old = new Date(Date.parse(d + 'T00:00:00Z') - 61 * 86400000).toISOString().slice(0, 10);
  await setting(pg, 'stale_days = 60');
  ({ r } = await run('bank_data-20261111.csv', old, r7));
  H = await bankHealth(pg);
  ok('C11 取得元の CSV最終更新日が 61 日前 → 見張り', r.status === 'same' && H.ok === false && new RegExp(`^取得元の一覧が 61 日更新されていません（CSV最終更新日 ${old}）`).test(H.detail), H);
  await setting(pg, 'stale_days = 36500');

  // C12 休む
  await setting(pg, 'enabled = false');
  ({ r, calls } = await run('bank_data-20261112.csv', '2026-11-12', r7));
  ok('C12 設定で休む → off・何も記録しない・見張りの行も出ない', r.status === 'off' && calls.csv === 0 && (await bankHealth(pg)) === undefined, r);
  await setting(pg, 'enabled = true');

  // C13 置いた行の数が合わない・毎週の更新でない取込には置けない
  const e13 = await errOf(pg, `select bank_master_weekly_stage(1, '[]'::jsonb)`);
  ok('C13 毎週の更新でない取込（前に反映した一覧）には置けない・反映もできない', /毎週の更新の取込ではありません/.test(e13 || '')
    && /毎週の更新の取込ではありません/.test(await errOf(pg, 'select bank_master_weekly_apply(1)') || ''));
}

section('D. 止めた知らせの「反映するなら」＝カナが空の新しい店（12/7 と同じ止まり方）→ 置き場を補ってから反映');
{
  const { pg } = await newDb(seedFake);
  await setting(pg, 'min_rows = 10, stale_days = 36500');
  const rows = baseRows();
  rows.push({ bc: '0001', br: '011', bank: 'テスト第一銀行', bankKana: 'ﾃｽﾄﾀﾞｲｲﾁ', name: '新しい支店', kana: '' });
  const s = sourceOf(pg, 'bank_data-20261102.csv', '2026-11-02', toCsv(rows));
  const r = await runWeekly(s.deps, { chunk: 7 });
  ok('D1 カナが空の新しい店 → stopped（DB の理由）', r.status === 'stopped' && r.reasons.some((m) => m === '新しい銀行・店に、名前かカナがありません（0001-011）'), r);
  ok('D1 知らせ: 先に置き場の名前・カナを補ってから apply・apply だけは勧めない',
    r.message.includes(`／このままでは反映できません＝反映するなら、先に置き場（bank_master_stage・取込の番号 ${r.run_id}）の名前・カナを補ってから select bank_master_weekly_apply(${r.run_id});／`)
    && !r.message.includes(`／反映するなら select bank_master_weekly_apply(${r.run_id});`), r.message);
  const H = await bankHealth(pg);
  ok('D1 見張り（画面の帯・Teams）にも同じ知らせ', H.ok === false && H.detail === r.message, H);
  const e = await errOf(pg, 'select bank_master_weekly_apply($1)', [r.run_id]);
  ok('D2 補う前に apply だけを流すとエラー（反映されない）', /名前かカナがありません（0001-011）/.test(e || '')
    && (await one(pg, 'select applied_at is null as a from bank_master_run where run_id = $1', [r.run_id])).a === true, e);
  await pg.query(`update bank_master_stage set branch_kana = 'ｱﾀﾗｼｲｼﾃﾝ' where run_id = $1 and bank_code = '0001' and branch_code = '011'`, [r.run_id]);
  const a = await one(pg, 'select bank_master_weekly_apply($1) as j', [r.run_id]);
  const nb = await one(pg, `select name, kana from bank_branch where bank_code = '0001' and branch_code = '011'`);
  ok('D2 補ってから apply → 店の新設 1・名前とカナが入る・見張りは ok', a.j['店:新設'] === 1 && nb.name === '新しい支店' && nb.kana === 'ｱﾀﾗｼｲｼﾃﾝ' && (await bankHealth(pg)).ok === true, { j: a.j, nb });
}

// ======================================================================
if (TERA_CSV && BATCH9_SQL && SOURCE_CSV) {
  section('R. 本物の一覧で（本番と同じ姿 → 取得元の 11/18 の CSV）');
  const Csv = new Function(fs.readFileSync(path.join(HERE, '..', '..', 'js', 'views', 'torihikisaki_bank_csv.js'), 'utf8') + '\nreturn TorihikisakiBankCsv;')();
  const STAGE_COLS = ['bank_code', 'branch_code', 'bank_name', 'bank_kana', 'branch_name', 'branch_kana', 'postal_code', 'address', 'phone', 'clearing_no'];
  const tera = Csv.parse(fs.readFileSync(TERA_CSV));
  const batch9 = fs.readFileSync(BATCH9_SQL, 'utf8');
  const srcBytes = fs.readFileSync(SOURCE_CSV);
  async function seedReal(pg) {
    const run = (await one(pg, `insert into bank_master_run(source, file_name, as_of, mode, actor) values ('csv', 'tera取込用.csv', date '2026-11-24', 'upsert', '試験') returning run_id::int`)).run_id;
    for (let i = 0; i < tera.rows.length; i += 1000) {
      const params = [];
      const tuples = tera.rows.slice(i, i + 1000).map((x) => {
        params.push(run); const ph = ['$' + params.length];
        STAGE_COLS.forEach((c) => { params.push(x[c] === undefined || x[c] === '' ? null : x[c]); ph.push('$' + params.length); });
        return '(' + ph.join(',') + ')';
      });
      await pg.query(`insert into bank_master_stage(run_id, ${STAGE_COLS.join(',')}) values ${tuples.join(',')}`, params);
    }
    await pg.query('select bank_master_apply($1)', [run]);
    await pg.exec(batch9);
  }
  const t0 = Date.now();
  const { pg, result } = await newDb(seedReal);
  const src = parseSourceCsv(srcBytes, 25000);
  ok(`本物の CSV を読む: ${src.count} 行・${src.banks} 銀行・形の違い 0・支店カナが空 ${src.emptyBranchKana}`, src.reasons.length === 0 && src.count === 28928, src.reasons);
  const names = await all(pg, `select bank_code, name from bank where bank_code in ('2004', '0401', '0484') order by 1`);
  const srcNames = Object.fromEntries(src.rows.filter((x) => ['2004', '0401', '0484'].includes(x[0])).map((x) => [x[0], x[3]]));
  ok('正式名の表＝batch9 で直した 3 つの正式名（取得元の名前とは違う）', Number(result.overrides) === 3
    && result.override_names === names.map((x) => `${x.bank_code} ${x.name}`).join('・') && names.every((x) => srcNames[x.bank_code] && srcNames[x.bank_code] !== x.name), { result, srcNames });
  const exportBefore = show((await one(pg, 'select bank_master_export() as j')).j);
  const d = await today(pg);
  const fileToday = `bank_data-${d.replace(/-/g, '')}.csv`;
  const real = (fileName, pageDate) => { const s = sourceOf(pg, fileName, pageDate, srcBytes); return runWeekly(s.deps); };

  let r = await real('bank_data-20261118.csv', '2026-11-18');
  ok('R1 今のページ（11/18 の CSV）→ same（batch9 で反映済み）', r.status === 'same', r);
  r = await real(fileToday, d);
  ok(`R2 同じ中身を新しい一覧（${fileToday}）として置く → preview・変わる銀行・店は 0（正式名は戻らない・支店カナの空 6 件は今のまま）`,
    r.status === 'preview' && show(r.counts) === '{}' && r.rows === 28928, r);
  const L = await lastLog(pg);
  ok('R2 置き換えた行＝3 銀行の店の数', L.meta.overridden_rows === src.rows.filter((x) => ['2004', '0401', '0484'].includes(x[0])).length, L.meta);
  const a = await one(pg, 'select bank_master_weekly_apply($1) as j', [r.run_id]);
  ok('R3 反映 → 置いた 28,928 行は全部「変更なし」', a.j['置いた行'] === 28928 && a.j['変更なし'] === 28928 && Object.keys(a.j).length === 2, a.j);
  ok('R3 tera への書き出しが 1 バイトも変わらない（廃止の印・正式名・所在地もそのまま）', show((await one(pg, 'select bank_master_export() as j')).j) === exportBefore);
  const st = (await one(pg, 'select bank_master_state() as j')).j;
  ok('R3 廃止の店 4,421 のまま・基準日は今日', st.abolished_branches === 4421 && st.as_of === d, st);
  console.log(`     本物の一覧の試験にかかった時間 ${Math.round((Date.now() - t0) / 1000)} 秒`);
}

console.log(fails === 0 ? '\nALL OK' : `\n${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);

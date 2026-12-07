// torihikisaki-enrich（Edge Function）の「法人番号を社名で探す」（search_kokuzei・2026-12-07）を、本物の index.ts のまま手元で動かす。
// 国税庁の法人番号Web-API は見立て（fetch を差し替え）で、どこにも接続しない。会社名・法人番号・住所はすべて架空。
// 使い方（npm install は要らない・Node 24 の型の除去だけ）:
//   cd C:\Users\sakamoto\besterra-allocation\supabase\tests
//   node torihikisaki_hojin_search.test.mjs      → 最後に ALL OK
// 確かめること: 社名の直し（法人格を除く・全角へ）／既定の条件（部分一致・旧商号も・閉鎖も）／所在地の指定／
//   法人番号でまとめて今の商号を引き直す／閉鎖は下・旧商号だけで当たった会社は後ろ／政令市の絞り込み／
//   多すぎる（180）・止められた（403）・ID 無効（404）の受け止め／13 桁で引く／引き直しの上限／probe_kokuzei が今の形で動く
import { stripTypeScriptTypes } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'functions', 'torihikisaki-enrich', 'index.ts'), 'utf8');

let fails = 0;
const ok = (label, cond, info) => { console.log((cond ? 'OK   ' : 'FAIL ') + label + (info !== undefined && !cond ? '  ' + JSON.stringify(info) : '')); if (!cond) fails++; };
const same = (label, a, b) => ok(label, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

const ENV = { SUPABASE_URL: 'http://hub.invalid', SUPABASE_SERVICE_ROLE_KEY: 'x', NTA_APP_ID: 'TESTID' };

// ---------------- 見立ての国税庁 ----------------
let calls = [];          // { path, q }
let nta = () => { throw new Error('見立てが未設定'); };
const TAGS = ['sequenceNumber', 'corporateNumber', 'process', 'correct', 'updateDate', 'changeDate', 'name', 'kind', 'prefectureName', 'cityName',
  'streetNumber', 'prefectureCode', 'cityCode', 'postCode', 'addressOutside', 'closeDate', 'closeCause', 'successorCorporateNumber', 'changeCause',
  'assignmentDate', 'latest', 'enName', 'furigana', 'hihyoji'];
function xml(rows, head = {}) {
  const body = rows.map((r) => '<corporation>' + TAGS.map((t) => `<${t}>${r[t] ?? ''}</${t}>`).join('') + '</corporation>').join('');
  return `<?xml version="1.0" encoding="UTF-8"?><corporations><lastUpdateDate>${head.lastUpdateDate || '2026-12-04'}</lastUpdateDate>` +
    `<count>${head.count ?? rows.length}</count><divideNumber>${head.divideNumber || 1}</divideNumber><divideSize>${head.divideSize || 1}</divideSize>${body}</corporations>`;
}
let seq = 0;
const row = (o) => ({ sequenceNumber: String(++seq), process: '01', correct: '0', updateDate: '2026-01-01', changeDate: '2015-10-05', kind: '301',
  prefectureName: '東京都', cityName: '江東区', streetNumber: '見本１丁目２番３号', prefectureCode: '13', cityCode: '108', postCode: '1350000',
  assignmentDate: '2015-10-05', latest: '1', hihyoji: '0', ...o });
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  if (u.hostname !== 'api.houjin-bangou.nta.go.jp') throw new Error('見立ての外へ出ようとした: ' + u.hostname);
  const q = Object.fromEntries(u.searchParams);
  const p = u.pathname.replace('/4/', '');
  calls.push({ path: p, q });
  const r = nta(p, q);
  return new Response(r.text, { status: r.status || 200 });
};

// ---------------- 本物の index.ts を読む（認証は見立て） ----------------
const hub = {
  auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: 'accounting' } }) }) }) }),
};
globalThis.__hub = hub;
const js = stripTypeScriptTypes(SOURCE).replace(/^import \{ createClient \}.*$/m, 'const createClient = () => globalThis.__hub;');
const file = path.join(os.tmpdir(), `torihikisaki_enrich_${process.pid}.mjs`);
fs.writeFileSync(file, js);
let handler;
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handler = h; } };
await import(pathToFileURL(file).href);
fs.unlinkSync(file);

async function call(action, params) {
  const res = await handler(new Request('http://local/fn', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ action, params }) }));
  return res.json();
}
const search = (params) => call('search_kokuzei', params);

// ---------------- 1) 版 ----------------
{
  const st = await call('status', {});
  same('版は 2026-12-07.1', st.version, '2026-12-07.1');
  ok('search_kokuzei が使える', (st.actions || []).includes('search_kokuzei'));
}

// ---------------- 2) 社名の直しと既定の条件 ----------------
{
  nta = () => ({ text: xml([]) });
  const cases = [
    ['株式会社　ﾐﾎﾝ建設', 'ミホン建設'],
    ['(株)見本ABC', '見本ＡＢＣ'],
    ['見本建設㈱', '見本建設'],
    ['見本建設（有）', '見本建設'],
    ['合同会社 見本 テック', '見本\u3000テック'],
    ['医療法人社団見本会', '見本会'],
    ['一般社団法人見本協会', '見本協会'],
  ];
  for (const [input, want] of cases) {
    calls = [];
    const r = await search({ name: input });
    same(`社名の直し「${input}」→「${want}」`, calls[0] && calls[0].q.name, want);
    ok(`  応答は ok（${input}）`, r.ok === true, r);
  }
  calls = [];
  await search({ name: '見本建設' });
  const q = calls[0].q;
  same('既定＝部分一致・旧商号も・閉鎖も・検索用の商号・XML', [q.mode, q.change, q.close, q.target, q.type], ['2', '1', '1', '1', '12']);
  ok('所在地を指定しなければ address を送らない', !('address' in q));
  calls = [];
  await search({ name: '見本建設', mode: '1', change: '0', close: '0', pref: '13' });
  same('前方一致・旧商号なし・閉鎖なし・都道府県 13', [calls[0].q.mode, calls[0].q.change, calls[0].q.close, calls[0].q.address], ['1', '0', '0', '13']);
  calls = [];
  await search({ name: '見本建設', pref: '13', city: '13108' });
  same('市区町村 5 桁が都道府県より優先', calls[0].q.address, '13108');
  const onlyForm = await search({ name: '株式会社' });
  same('法人格だけ → 探さずに案内', [onlyForm.ok, onlyForm.reason], [false, 'params']);
  const short = await search({ name: '見' });
  same('1 文字 → 探さずに案内', [short.ok, short.reason], [false, 'params']);
  const badAddr = await search({ name: '見本建設', address: '1310' });
  same('所在地の桁が違う → 案内', [badAddr.ok, badAddr.reason], [false, 'params']);
}

// ---------------- 3) まとめる・今の商号の引き直し・並べ方 ----------------
{
  seq = 0;
  const A0 = row({ corporateNumber: '1000000000001', name: '見本建設株式会社', latest: '0', cityName: '中央区', cityCode: '102' });
  const A1 = row({ corporateNumber: '1000000000001', name: '見本建設株式会社', latest: '1', changeDate: '2020-04-01' });
  const B0 = row({ corporateNumber: '2000000000002', name: '見本建設工業株式会社', latest: '0' });
  const C1 = row({ corporateNumber: '3000000000003', name: '見本建設有限会社', kind: '302', closeDate: '2019-04-02', closeCause: '11', successorCorporateNumber: '1000000000001' });
  const D1 = row({ corporateNumber: '4000000000004', name: '見本建設サービス株式会社' });
  const Bnow = row({ corporateNumber: '2000000000002', name: '株式会社見本テック', changeDate: '2021-04-01' });
  nta = (p, q) => {
    if (p === 'name') return { text: xml([C1, A0, B0, A1, D1], { count: 5 }) };
    if (p === 'num') return { text: xml(q.number.split(',').includes('2000000000002') ? [Bnow] : []) };
    return { status: 400, text: '999,想定外' };
  };
  calls = [];
  const r = await search({ name: '見本建設', pref: '13' });
  same('5 行 → 4 社', [r.count, r.companyCount], [5, 4]);
  same('今の行が無い会社だけ /4/num で引く（1 回・B だけ）', calls.filter((c) => c.path === 'num').map((c) => c.q.number), ['2000000000002']);
  same('並び：存続して今の商号が当たる A → D → 旧商号だけの B → 閉鎖の C', r.companies.map((c) => c.corporateNumber),
    ['1000000000001', '4000000000004', '2000000000002', '3000000000003']);
  const B = r.companies.find((c) => c.corporateNumber === '2000000000002');
  same('B は今の商号と旧商号', [B.name, B.oldNames, B.nameHit, B.currentKnown], ['株式会社見本テック', ['見本建設工業株式会社'], false, true]);
  const A = r.companies.find((c) => c.corporateNumber === '1000000000001');
  same('A は今の行（江東区）で出て、同じ商号の昔の行は旧商号にしない', [A.address, A.oldNames], ['東京都江東区見本１丁目２番３号', []]);
  const C = r.companies.find((c) => c.corporateNumber === '3000000000003');
  same('C は閉鎖の日付・事由・承継先', [C.closeDate, C.closeCauseLabel, C.successorCorporateNumber], ['2019-04-02', '合併による解散等', '1000000000001']);
  const D = r.companies.find((c) => c.corporateNumber === '4000000000004');
  ok('D は今の商号が当たる', D.nameHit === true, D);
  same('郵便番号・区分・最終更新日', [A.postCode, A.kind, r.lastUpdateDate], ['1350000', '株式会社', '2026-12-04']);
  // ひらがなで探して、カタカナの商号が「今の商号が当たる」になる（国税庁の検索用の商号と同じく、かなの違いを見ない）
  seq = 0;
  nta = () => ({ text: xml([row({ corporateNumber: '4100000000041', name: 'ミホンサンギョウ株式会社' })]) });
  const k = await search({ name: 'みほんさんぎょう' });
  ok('ひらがなで探してもカタカナの商号を「当たる」と見る', k.companies[0] && k.companies[0].nameHit === true, k.companies[0]);
}

// ---------------- 4) 政令市は都道府県で引いて市の名前で絞る ----------------
{
  seq = 0;
  const Y = row({ corporateNumber: '5000000000005', name: '見本産業株式会社', prefectureName: '神奈川県', cityName: '横浜市西区', prefectureCode: '14', cityCode: '103' });
  const K = row({ corporateNumber: '6000000000006', name: '見本産業有限会社', prefectureName: '神奈川県', cityName: '川崎市中原区', prefectureCode: '14', cityCode: '133' });
  nta = () => ({ text: xml([Y, K]) });
  calls = [];
  const r = await search({ name: '見本産業', pref: '14', cityPrefix: '横浜市' });
  same('国税庁へは都道府県（14）で問い合わせる', calls[0].q.address, '14');
  same('横浜市の会社だけ残る', r.companies.map((c) => c.corporateNumber), ['5000000000005']);
  same('問い合わせの条件を返す', r.query.cityPrefix, '横浜市');
}

// ---------------- 5) 国税庁のエラーの受け止め ----------------
{
  nta = () => ({ status: 400, text: '180,検索結果件数が多いため結果をお返しできません。' });
  const r1 = await search({ name: '見本' });
  same('180 → 多すぎる（落ちずに案内）', [r1.ok, r1.reason, r1.code], [false, 'too_many', '180']);
  nta = () => ({ status: 403, text: '' });
  same('403 → 止められている', (await search({ name: '見本' })).reason, 'rate_limited');
  nta = () => ({ status: 404, text: '' });
  same('404 → ID が無効', (await search({ name: '見本' })).reason, 'auth');
  nta = () => ({ status: 500, text: '' });
  same('500 → 国税庁の障害', (await search({ name: '見本' })).reason, 'nta_down');
}

// ---------------- 6) 法人番号 13 桁で引く（承継先をたどる） ----------------
{
  seq = 0;
  const A1 = row({ corporateNumber: '1000000000001', name: '見本建設株式会社' });
  nta = (p) => (p === 'num' ? { text: xml([A1]) } : { status: 400, text: '999,想定外' });
  calls = [];
  const r = await search({ name: '1000000000001' });
  same('13 桁は /4/num で引く', [calls[0].path, calls[0].q.number], ['num', '1000000000001']);
  same('同じ形（companies）で返す', [r.ok, r.companies.length, r.companies[0].name], [true, 1, '見本建設株式会社']);
  calls = [];
  await search({ name: '１０００－００００－００００１' });
  same('全角・ハイフン入りの 13 桁も番号として扱う', calls[0] && calls[0].path, 'num');
}

// ---------------- 7) 引き直しの上限（30 社＝3 回）・非表示の法人 ----------------
{
  seq = 0;
  const olds = Array.from({ length: 35 }, (_, i) => row({ corporateNumber: String(7000000000000 + i), name: `見本旧商号${i}株式会社`, latest: '0' }));
  const hid = row({ corporateNumber: '8000000000008', name: '', hihyoji: '1', prefectureName: '', cityName: '', streetNumber: '', postCode: '' });
  nta = (p, q) => (p === 'name' ? { text: xml([...olds, hid]) }
    : { text: xml(q.number.split(',').map((n) => row({ corporateNumber: n, name: `見本新商号${n.slice(-2)}株式会社` }))) });
  calls = [];
  const r = await search({ name: '見本旧商号' });
  same('/4/num は 3 回（10 件ずつ・30 社まで）', calls.filter((c) => c.path === 'num').map((c) => c.q.number.split(',').length), [10, 10, 10]);
  same('引き直せなかった 5 社を数える', r.currentMissing, 5);
  const h = r.companies.find((c) => c.corporateNumber === '8000000000008');
  ok('非表示の法人に印', h && h.hihyoji === true, h);
}

// ---------------- 8) 上限 200 社 ----------------
{
  seq = 0;
  const many = Array.from({ length: 230 }, (_, i) => row({ corporateNumber: String(9000000000000 + i), name: `見本大量${i}株式会社` }));
  nta = () => ({ text: xml(many) });
  const r = await search({ name: '見本大量' });
  same('230 社 → 200 社だけ返して truncated', [r.companyCount, r.companies.length, r.truncated], [230, 200, true]);
}

// ---------------- 9) probe_kokuzei が今の形で動く ----------------
{
  seq = 0;
  const A1 = row({ corporateNumber: '1000000000001', name: '見本建設株式会社' });
  nta = (p) => ({ text: xml([A1]) });
  calls = [];
  const r = await call('probe_kokuzei', { corporateNumber: '1000000000001' });
  ok('probe_kokuzei は ok', r.ok === true, r);
  same('商号検索は法人格を外した前方一致・旧商号なし・閉鎖なし', (() => { const c = calls.find((x) => x.path === 'name'); return c && [c.q.name, c.q.mode, c.q.change, c.q.close]; })(), ['見本建設', '1', '0', '0']);
  same('商号検索の結果（1 社・先頭の商号）', [r.search.companies, r.search.first], [1, '見本建設株式会社']);
}

console.log(fails ? `\n${fails} FAIL` : '\nALL OK');
process.exit(fails ? 1 : 0);

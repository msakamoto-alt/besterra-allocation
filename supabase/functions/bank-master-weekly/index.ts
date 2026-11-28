// 銀行マスタの毎週の更新 Edge Function（bank-master-weekly）— 2026-11-29
//
// 役割：取得元のページ（快適生活IT力「最新の銀行コード」）を週に 1 回読み、CSV が新しくなっていれば取って銀行マスタの置き場に置く。
//       止めるか・下見だけにするか・反映するかは DB の bank_master_weekly_finish が決める（値は bank_master_weekly_setting）。
//       決まりの全体＝supabase/bank_master_weekly.sql の頭。手順書＝supabase/PHASE_BANK_MASTER_WEEKLY_SETUP.md
//       2026-11-28 坂本さんの決定＝取得元の CSV を Supabase の定時実行で毎週見る・新しければ自動で反映・変わりが大きいときだけ止めて知らせる。
//
// 呼び方：POST（pg_cron ＋ pg_net・毎週月曜 6:00 JST＝supabase/bank_master_weekly_cron.sql）。
//         x-import-secret ヘッダが IMPORT_SECRET と一致すること（sf-export と同じ）。Verify JWT はオンのまま（Authorization に anon キー）。
// 取得元へ：ページを 1 回・CSV は新しいときだけ 1 回。名乗り（User-Agent）は一般的な名前（社名・メールは入れない）。
//           取りに行く先は取得元のサイトだけ（ページにある別のサイトの CSV や、別のサイトへの転送は取らない）。
// DB へ：PostgREST の rpc を service_role で呼ぶ（supabase-js は使わない＝外の部品を読まないので、手元の Node でこのファイルをそのまま試験できる）。
//
// 必要な Secrets：IMPORT_SECRET（sf-import・sf-export と共通）。SUPABASE_URL・SUPABASE_SERVICE_ROLE_KEY は Supabase が入れる。
// 手元の試験：supabase/tests/bank_master_weekly.test.mjs がこのファイルを読み、取得元と DB を差し替えて runWeekly を通す。

export const VERSION = '2026-11-29.1';
export const PAGE_URL = 'https://senrinomitiwohitoaside.com/bankdata/';
const SOURCE_ORIGIN = 'https://senrinomitiwohitoaside.com';
const CSV_URL_RE = /https:\/\/senrinomitiwohitoaside\.com\/wp-content\/uploads\/\d{4}\/\d{2}\/(bank_data-(\d{4})(\d{2})(\d{2})\.csv)/;
const PAGE_DATE_RE = /CSV最終更新日\s*[：:]\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/;
export const USER_AGENT = 'bank-master-weekly/1.0';
export const HEADER = ['正式銀行名', '銀行名', '銀行名（半角カナ）', '支店名', '支店名（半角カナ）', '銀行コード', '支店コード', 'ゆうちょ記号'];
// tera の桁（字の数・js/views/torihikisaki_bank_csv.js と同じ）
const MAX = { bank_name: 46, bank_kana: 30, branch_name: 30, branch_kana: 20 };
const PAGE_MAX_BYTES = 5_000_000;
const CSV_MAX_BYTES = 20_000_000;
const STAGE_CHUNK = 2000;   // 1 回に置く行（約 0.2 MB）
const MAX_REASONS = 10;

type Rpc = (fn: string, params: Record<string, unknown>) => Promise<any>;
export type Deps = {
  fetchText: (url: string) => Promise<string>;
  fetchBytes: (url: string) => Promise<Uint8Array>;
  rpc: Rpc;
  now?: () => number;
};

// 取得元のページや CSV の形が違う（止めて知らせる。エラーとは分ける）
export class FormatError extends Error {
  reasons: string[];
  constructor(reasons: string[]) {
    super(reasons.join('／'));
    this.reasons = reasons;
  }
}

const pad2 = (s: string) => s.padStart(2, '0');
const isDate = (y: string, m: string, d: string) => {
  const t = new Date(Date.UTC(+y, +m - 1, +d));
  return t.getUTCFullYear() === +y && t.getUTCMonth() === +m - 1 && t.getUTCDate() === +d;
};

// ページから「CSV最終更新日」と CSV の直リンクを読む
export function parsePage(html: string): { pageDate: string; csvUrl: string; fileName: string; fileDate: string } {
  const reasons: string[] = [];
  const dm = PAGE_DATE_RE.exec(html);
  const lm = CSV_URL_RE.exec(html);
  if (!dm) reasons.push('ページに「CSV最終更新日：YYYY年M月D日」が見つかりません');
  if (!lm) reasons.push('ページに取得元のサイトの CSV（bank_data-YYYYMMDD.csv）へのリンクが見つかりません');
  if (dm && !isDate(dm[1], dm[2], dm[3])) reasons.push(`CSV最終更新日が日付になっていません（${dm[0]}）`);
  if (lm && !isDate(lm[2], lm[3], lm[4])) reasons.push(`CSV のファイル名の日付が日付になっていません（${lm[1]}）`);
  if (reasons.length) throw new FormatError(reasons);
  return {
    pageDate: `${dm![1]}-${pad2(dm![2])}-${pad2(dm![3])}`,
    csvUrl: lm![0],
    fileName: lm![1],
    fileDate: `${lm![2]}-${lm![3]}-${lm![4]}`,
  };
}

// Shift_JIS で書ける字の集まり（tera の取込ファイルは Shift_JIS）。作れない環境なら null（確かめを省く）
let sjisCache: Set<string> | null | undefined;
export function sjisSet(): Set<string> | null {
  if (sjisCache !== undefined) return sjisCache;
  try {
    const dec = new TextDecoder('shift_jis');
    const set = new Set<string>();
    const put = (s: string) => { if (s.length === 1 && s !== '�') set.add(s); };
    for (let b = 0x20; b <= 0x7e; b++) put(String.fromCharCode(b));
    for (let b = 0xa1; b <= 0xdf; b++) put(dec.decode(Uint8Array.of(b)));
    for (let l = 0x81; l <= 0xfc; l++) {
      if (l >= 0xa0 && l <= 0xdf) continue;
      for (let t = 0x40; t <= 0xfc; t++) if (t !== 0x7f) put(dec.decode(Uint8Array.of(l, t)));
    }
    sjisCache = set;
  } catch (_e) {
    sjisCache = null;
  }
  return sjisCache;
}

export type Parsed = {
  rows: string[][];       // 置く行＝tera の形式の先頭 10 項目（bank_master_stage_rows と同じ並び）
  count: number;
  banks: number;
  emptyBranchKana: number;
  reasons: string[];      // 形が違うところ（先頭の MAX_REASONS 件）
  errorCount: number;
};

// 取得元の CSV（UTF-8・BOM 付き・見出し行・8 列・引用符なし）を読んで確かめる
export function parseSourceCsv(bytes: Uint8Array, minRows: number, sjis: Set<string> | null = sjisSet()): Parsed {
  const out: Parsed = { rows: [], count: 0, banks: 0, emptyBranchKana: 0, reasons: [], errorCount: 0 };
  const ng = (m: string) => { out.errorCount++; if (out.reasons.length < MAX_REASONS) out.reasons.push(m); };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_e) {
    ng('CSV が UTF-8 ではありません');
    return out;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split(/\r\n|\n|\r/);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const head = (lines.shift() || '').split(',');
  if (head.length !== HEADER.length || head.some((h, i) => h.trim() !== HEADER[i])) {
    ng(`見出しの行が前と違います（${head.join(',').slice(0, 200)}）`);
    return out;
  }
  const oneByte = /^[\x20-\x7E｡-ﾟ]*$/;
  const seen = new Set<string>();
  const bankOf = new Map<string, string>();
  lines.forEach((line, idx) => {
    const no = idx + 2;   // ファイルの行の番号（見出しが 1 行目）
    if (line.includes('"')) { ng(`${no} 行目に引用符があります（CSV の作りが変わった）`); return; }
    const f = line.split(',');
    if (f.length !== HEADER.length) { ng(`${no} 行目の列の数が ${f.length}（${HEADER.length} のはず）`); return; }
    const [bankName, , bankKana, branchName, branchKana, bankCode, branchCode] = f.map((v) => v.trim());
    let bad = false;
    const bng = (m: string) => { bad = true; ng(`${no} 行目：${m}`); };
    if (!/^\d{4}$/.test(bankCode)) bng(`銀行コード「${bankCode}」が 4 桁の数字ではありません`);
    if (!/^\d{3}$/.test(branchCode)) bng(`支店コード「${branchCode}」が 3 桁の数字ではありません`);
    if (bankName === '') bng('正式銀行名が空です');
    if (bankKana === '') bng('銀行名（半角カナ）が空です');
    if (branchName === '') bng('支店名が空です');
    const cols: [string, string, number][] = [
      ['正式銀行名', bankName, MAX.bank_name], ['銀行名（半角カナ）', bankKana, MAX.bank_kana],
      ['支店名', branchName, MAX.branch_name], ['支店名（半角カナ）', branchKana, MAX.branch_kana],
    ];
    for (const [label, v, max] of cols) {
      if (Array.from(v).length > max) bng(`${label}「${v}」が tera の ${max} 桁を超えています`);
      if (sjis) { for (const ch of v) { if (!sjis.has(ch)) { bng(`${label}「${v}」に Shift_JIS に無い字（${ch}）があります`); break; } } }
    }
    if (!oneByte.test(bankKana)) bng(`銀行名（半角カナ）「${bankKana}」に半角でない字があります`);
    if (!oneByte.test(branchKana)) bng(`支店名（半角カナ）「${branchKana}」に半角でない字があります`);
    if (bad) return;
    const key = bankCode + '-' + branchCode;
    if (seen.has(key)) { ng(`${no} 行目：${key} が 2 行あります`); return; }
    seen.add(key);
    const nm = bankName + '\t' + bankKana;
    if (bankOf.has(bankCode) && bankOf.get(bankCode) !== nm) { ng(`${no} 行目：銀行コード ${bankCode} の銀行名かカナが、前の行と違います`); return; }
    bankOf.set(bankCode, nm);
    if (branchKana === '') out.emptyBranchKana++;   // 空のカナは置かない（今ある店は今のカナのまま・新しい店なら DB が止める）
    out.rows.push([bankCode, branchCode, bankKana, bankName, branchKana, branchName, '', '', '', '']);
  });
  out.count = out.rows.length;
  out.banks = bankOf.size;
  if (out.errorCount === 0 && out.count < minRows) ng(`一覧の行が ${out.count} しかありません（${minRows} より少ない＝欠けた一覧とみて止める）`);
  return out;
}

export type Result = {
  status: string;          // same・applied・preview・stopped・pending・dismissed・busy・off・error
  version: string;
  run_id?: number | null;
  file_name?: string;
  page_date?: string;
  rows?: number;
  counts?: unknown;
  reasons?: string[];
  message?: string;
  error?: string;
};

// 毎週の 1 回ぶん。取得元と DB は deps で受け取る（本番は下の Deno.serve・手元の試験は差し替え）
export async function runWeekly(deps: Deps, opts: { chunk?: number } = {}): Promise<Result> {
  const now = deps.now || (() => Date.now());
  const t0 = now();
  const ms = () => Math.max(0, Math.round(now() - t0));
  const chunk = opts.chunk || STAGE_CHUNK;
  const meta: Record<string, unknown> = { version: VERSION };
  let runId: number | null = null;
  const stop = async (reasons: string[], head: string): Promise<Result> => {
    const message = `${head}：${reasons.slice(0, 3).join('／')}${reasons.length > 3 ? ` ほか` : ''}`;
    await deps.rpc('bank_master_weekly_log', { p_kind: 'run', p_status: 'stopped', p_meta: { ...meta, reasons, duration_ms: ms() }, p_message: message });
    return { status: 'stopped', version: VERSION, run_id: null, file_name: meta.file_name as string | undefined, reasons, message };
  };
  try {
    // ① ページ（週に 1 回）
    const html = await deps.fetchText(PAGE_URL);
    let page: ReturnType<typeof parsePage>;
    try {
      page = parsePage(html);
    } catch (e) {
      if (e instanceof FormatError) return await stop(e.reasons, '取得元のページの形が変わったので止めました');
      throw e;
    }
    Object.assign(meta, { page_date: page.pageDate, file_name: page.fileName, csv_url: page.csvUrl });

    // ② 見るかどうか（前と同じ一覧・止めたまま・見送った一覧は見ない）
    const b = await deps.rpc('bank_master_weekly_begin', { p_file_name: page.fileName, p_page_date: page.pageDate, p_meta: meta });
    if (!b || b.action !== 'new') {
      return { status: String(b?.action || 'off'), version: VERSION, run_id: b?.run_id ?? null, file_name: page.fileName, page_date: page.pageDate };
    }

    // ③ CSV（新しいときだけ 1 回）を取って確かめる
    const bytes = await deps.fetchBytes(page.csvUrl);
    const parsed = parseSourceCsv(bytes, Number(b.min_rows) || 25000);
    Object.assign(meta, { bytes: bytes.length, rows: parsed.count, banks: parsed.banks, empty_branch_kana: parsed.emptyBranchKana });
    if (parsed.reasons.length) {
      const reasons = parsed.errorCount > parsed.reasons.length ? [...parsed.reasons, `（形が違うところは全部で ${parsed.errorCount}）`] : parsed.reasons;
      return await stop(reasons, `取得元の一覧（${page.fileName}）の形が違うので止めました`);
    }

    // ④ 取込の行を作って置く → ⑤ 決める（止める・下見だけ・反映）と記録は DB で
    runId = Number(await deps.rpc('bank_master_weekly_open', { p_file_name: page.fileName }));
    let staged = 0;
    for (let i = 0; i < parsed.rows.length; i += chunk) {
      staged += Number(await deps.rpc('bank_master_weekly_stage', { p_run: runId, p_rows: parsed.rows.slice(i, i + chunk) }));
    }
    if (staged !== parsed.count) throw new Error(`置いた行が ${staged}（一覧は ${parsed.count} 行）`);
    const fin = await deps.rpc('bank_master_weekly_finish', { p_run: runId, p_meta: { ...meta, duration_ms: ms() } });
    return {
      status: String(fin?.status), version: VERSION, run_id: runId, file_name: page.fileName, page_date: page.pageDate, rows: parsed.count,
      counts: fin?.counts, reasons: fin?.reasons, message: fin?.message,
    };
  } catch (e) {
    const error = String((e as Error)?.message || e).slice(0, 500);
    try {
      await deps.rpc('bank_master_weekly_log', { p_kind: 'error', p_status: 'error', p_meta: { ...meta, run_id: runId, duration_ms: ms() }, p_message: error });
    } catch (_e2) { /* 記録できなくても応答は返す */ }
    return { status: 'error', version: VERSION, run_id: runId, file_name: meta.file_name as string | undefined, error };
  }
}

// ---------------- ここから下は本番（Deno）だけ ----------------
// 取得元のサイトから取る（大きさと時間に上限・転送の先が別のサイトなら取らない）
async function fetchLimited(url: string, maxBytes: number, timeoutMs: number): Promise<Uint8Array> {
  if (!url.startsWith(SOURCE_ORIGIN + '/')) throw new Error(`取得元のサイトではない URL は取りません（${url}）`);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: '*/*' }, redirect: 'follow', signal: ac.signal });
    if (res.url && !res.url.startsWith(SOURCE_ORIGIN + '/')) throw new Error(`取得元が別のサイトへ転送しました（${res.url}）`);
    if (!res.ok) throw new Error(`取得元（${url}）が ${res.status} を返しました`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) throw new Error(`取得元の ${url} が大きすぎます（${len} バイト）`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`取得元の ${url} が大きすぎます（${buf.length} バイト）`);
    return buf;
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw new Error(`取得元（${url}）が ${timeoutMs / 1000} 秒で応えませんでした`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// PostgREST の rpc（service_role）
function makeRpc(baseUrl: string, key: string): Rpc {
  return async (fn, params) => {
    const res = await fetch(`${baseUrl}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(params),
    });
    const text = await res.text();
    if (!res.ok) {
      let m = text;
      try { const j = JSON.parse(text); m = [j.message, j.details, j.hint].filter(Boolean).join(' / '); } catch (_e) { /* 本文のまま */ }
      throw new Error(`${fn}: ${m}`.slice(0, 500));
    }
    return text ? JSON.parse(text) : null;
  };
}

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}

const D = (globalThis as any).Deno;
if (D && typeof D.serve === 'function') {
  D.serve(async (req: Request) => {
    if (req.method !== 'POST') return json({ error: 'POST だけです' }, 405);
    const secret = D.env.get('IMPORT_SECRET');
    if (!(secret && req.headers.get('x-import-secret') === secret)) return json({ error: '未認証です' }, 401);
    const rpc = makeRpc(D.env.get('SUPABASE_URL'), D.env.get('SUPABASE_SERVICE_ROLE_KEY'));
    const result = await runWeekly({
      fetchText: async (u: string) => new TextDecoder('utf-8').decode(await fetchLimited(u, PAGE_MAX_BYTES, 30000)),
      fetchBytes: (u: string) => fetchLimited(u, CSV_MAX_BYTES, 60000),
      rpc,
    });
    return json(result, result.status === 'error' ? 500 : 200);
  });
}

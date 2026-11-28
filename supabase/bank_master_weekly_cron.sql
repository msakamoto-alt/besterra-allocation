-- 銀行マスタの毎週の更新（pg_cron + pg_net）— 雛形・2026-11-29
-- 実物（キー記入済み）は git の外（自動化\銀行マスタ\bank_master_weekly_cron_filled.sql）に作り、
-- Supabase SQL Editor に貼り付けて実行する（同名ジョブは上書き）。先に supabase/bank_master_weekly.sql と Edge Function bank-master-weekly を入れる。
-- <ANON_KEY>      = js/config.js の SUPABASE_ANON_KEY（公開前提の鍵）
-- <IMPORT_SECRET> = Edge Functions Secrets の IMPORT_SECRET（sf-import・sf-export と共通）
--
-- 毎週月曜 6:00 JST＝日曜 21:00 UTC。取得元は毎週日曜の 23:30 に元データ（zengin-code）の更新を確かめている。夜間の SF 配信（5:30）のあと。
-- 関数は 1 回で終わる（ページを読む → 新しければ CSV を取って置く → 止める・下見だけ・反映を DB が決める）。結果は連携ログ（system 'bank_master'）。

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'bank-master-weekly',
  '0 21 * * 0',
  $$
  select net.http_post(
    url := 'https://pajmsowweswaxowrbiwr.supabase.co/functions/v1/bank-master-weekly',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer <ANON_KEY>',
      'x-import-secret', '<IMPORT_SECRET>'
    ),
    body := '{"source":"cron"}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- 【すぐ 1 回動かす】 上の select net.http_post( … ); の 1 文だけを SQL Editor で実行 → 1 分ほど待って【結果】
-- 【結果】 select at, kind, meta->>'status' as status, left(message, 200) as message from public.integration_log where system = 'bank_master' order by id desc limit 5;
-- 【確認】 select jobid, jobname, schedule, active from cron.job where jobname = 'bank-master-weekly';
-- 【履歴】 select * from cron.job_run_details where jobname = 'bank-master-weekly' order by start_time desc limit 5;
--          select id, status_code, left(content::text, 300) from net._http_response order by id desc limit 5;
-- 【止める】 select cron.unschedule('bank-master-weekly');

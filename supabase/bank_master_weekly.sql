-- bank_master_weekly.sql（2026-11-29）: 銀行マスタの毎週の更新（取得元の一覧 → 銀行マスタ）
-- なぜ: 2026-11-28 坂本さんの決定（設計の md §9-1）＝取得元の CSV（快適生活IT力「最新の銀行コード」）を Supabase の定時実行で毎週見る。
--       新しい一覧は自動で反映し、変わりが大きいときだけ止めて知らせる。BankcodeJP は使わない。
--       作りの案＝設計の md §9-3。止める数などの値は ClaudeCode の案（記録 2026-11-28 §8）＝設定の表の値を 1 行の UPDATE で変えられる。
-- 中身:
--   ① 設定 bank_master_weekly_setting（1 行）。最初は auto_apply = false（新しい一覧を置いて下見するだけ。本番で 1 回確かめてから true にする）
--   ② 正式名の表 bank_name_override＝取得元の一覧の名前と違う正式名。毎週の取込で、置いた一覧の銀行名をこの名前で置き換える（正式名を戻さない）
--        最初の 3 行＝2026-11-27 に正式名へ直した 2004・0401・0484（名前は今の銀行マスタから写す＝ここには書かない）
--   ③ Edge Function bank-master-weekly が呼ぶ口（service_role だけ）:
--        begin（今週の一覧を見るか決める）→ open（取込の行を作る）→ stage（行を置く）→ finish（正式名で置き換え → 下見 → 止める条件 → 反映 → 記録）
--        log（取得元のページや CSV を読めなかった・形が違ったときの記録）
--   ④ 管理者が SQL Editor で使う口: bank_master_weekly_apply（止めた一覧を、中身を見たうえで反映する）・bank_master_weekly_dismiss（見送る）
--   ⑤ 連携の見張り integration_health_core に「銀行マスタの毎週の更新」を足す（画面の帯＝管理者と経理・Teams＝今の宛先）
--        異常＝止めた／下見だけで反映を待っている／エラー／8 日以上動いていない／取得元が 60 日以上更新していない
--      反映して銀行・店が変わった回は、お知らせを integration_alert に 1 行（alert_key 'info:bank_master_weekly:<取込の番号>'）
--   記録＝連携ログ integration_log（system 'bank_master'・action 'weekly'・meta.status）
--        same＝前と同じ一覧 ／ applied＝反映した ／ preview＝置いて下見だけ（自動の反映がオフ）／ stopped＝止めた ／
--        pending＝前に止めた一覧が待ったまま ／ dismissed＝見送った ／ busy＝同時に来た 1 本を見送った（kind skip）／ error
-- 前提: bank_master.sql・integration_log.sql・integration_health.sql が入っていること（無ければ何もせずに止まる）。
--       連携の見張りの本体（integration_health_core）は、この SQL で置き換える。本番の本体がリポジトリの形（10/29）と違えば、何もせずに止まる。
-- 使い方: SQL Editor に貼って実行（本番ハブ）。何度流しても同じ。Edge Function と定時実行より先に流す。手順書＝supabase/PHASE_BANK_MASTER_WEEKLY_SETUP.md
-- 結果の 1 行: tables_2 2 ／ functions_10 10 ／ overrides 3 ／ override_names（3 つの正式名）／ auto_apply false ／ health_core_new true ／ bank_health（見張りの行）
-- 戻し方: ファイルの末尾。

-- ===== 0. 前提を確かめる（違えば何もせずに止まる）=====
do $g$
declare
  v text;
begin
  if to_regclass('public.bank') is null or to_regclass('public.bank_master_run') is null or to_regclass('public.bank_master_stage') is null then
    raise exception '銀行マスタ（bank_master.sql）が入っていません。止めました';
  end if;
  if to_regclass('public.integration_log') is null or to_regclass('public.integration_alert') is null then
    raise exception '連携ログ・連携の見張り（integration_log.sql・integration_health.sql）が入っていません。止めました';
  end if;
  select md5(replace(p.prosrc, chr(13), '')) into v
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'integration_health_core';
  if v is null or v not in ('475158107d068fa4dd2ab545fcbc16c3', 'fabf590304e43016e7ba7a17ae54e271') then
    raise exception '連携の見張りの本体（integration_health_core）が、リポジトリの integration_health.sql の形と違います（md5 %）。止めました＝本番の中身を読んでから足します', coalesce(v, '無し');
  end if;
end $g$;

-- ===== 1. 設定（1 行）=====
create table if not exists public.bank_master_weekly_setting (
  id                  int primary key default 1,
  enabled             boolean not null default true,    -- false＝毎週の確かめを休む（関数は呼ばれても何もしない・見張りも見ない）
  auto_apply          boolean not null default false,   -- false＝新しい一覧を置いて下見するだけ（反映は管理者が bank_master_weekly_apply で）
  max_branch_changes  int not null default 100,         -- 店の新設・改称・廃止・復活の合計がこれを超えたら止める
  stop_on_bank_change boolean not null default true,    -- 銀行の新設・改称・廃止・復活があれば止める
  min_rows            int not null default 25000,       -- 一覧の行がこれより少なければ止める（欠けた一覧）
  silent_days         int not null default 8,           -- 毎週の確かめがこの日数動いていなければ知らせる
  stale_days          int not null default 60,          -- 取得元の CSV最終更新日がこの日数より古ければ知らせる
  busy_since          timestamptz,                      -- 動いている印（同時に 2 本来たら後の 1 本を見送る）。関数が付けて、記録のときに外す
  created_at          timestamptz not null default now(),
  constraint bank_master_weekly_setting_one check (id = 1),
  constraint bank_master_weekly_setting_num check (max_branch_changes >= 0 and min_rows >= 0 and silent_days >= 1 and stale_days >= 1)
);
comment on table public.bank_master_weekly_setting is '銀行マスタの毎週の更新の設定（1 行）。値は SQL の UPDATE で変える（2026-11-29）';
insert into public.bank_master_weekly_setting (id) values (1) on conflict (id) do nothing;
alter table public.bank_master_weekly_setting enable row level security;
revoke all on public.bank_master_weekly_setting from anon, authenticated;

-- ===== 2. 正式名の表 =====
create table if not exists public.bank_name_override (
  bank_code  varchar(4) primary key references public.bank(bank_code),
  name       varchar(46) not null,                     -- 正式名（tera の金融機関名称の形）
  reason     text,
  created_by text,
  created_at timestamptz not null default now(),       -- 登録した日時（DB が付ける）
  constraint bank_name_override_name_chk check (name <> '')
);
comment on table public.bank_name_override is '正式名に直した銀行。毎週の取込で、取得元の一覧の銀行名をこの名前で置き換える（2026-11-29）';
create or replace function public.bank_name_override_guard() returns trigger language plpgsql set search_path = public as $fn$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
  else
    new.bank_code := old.bank_code;
    new.created_at := old.created_at;
  end if;
  return new;
end $fn$;
create or replace trigger trg_bank_name_override_guard before insert or update on public.bank_name_override
  for each row execute function public.bank_name_override_guard();
alter table public.bank_name_override enable row level security;
drop policy if exists bno_sel on public.bank_name_override;
create policy bno_sel on public.bank_name_override for select to authenticated using ((select app_role()) in ('admin', 'accounting'));
revoke all on public.bank_name_override from anon, authenticated;
grant select on public.bank_name_override to authenticated;
insert into public.bank_name_override (bank_code, name, reason, created_by)
  select b.bank_code, b.name, '正式名（2026-11-27 の廃止の印と一緒に直した。取得元の一覧の名前とは違う）', 'bank_master_weekly.sql'
    from public.bank b
   where b.bank_code in ('2004', '0401', '0484')
  on conflict (bank_code) do nothing;

-- ===== 3. 毎週の更新の口 =====
-- 変わった数を人が読む形に（例: 店の新設 3・店の廃止 10）。何も無ければ空
create or replace function public.bank_master_weekly_counts_text(p_counts jsonb) returns text
language sql immutable set search_path = public as $fn$
  select coalesce(string_agg(k.label || ' ' || (p_counts->>k.key), '・' order by k.ord), '')
    from (values (1, '銀行:新設', '銀行の新設'), (2, '銀行:改称', '銀行の改称'), (3, '銀行:廃止', '銀行の廃止'), (4, '銀行:復活', '銀行の復活'),
                 (5, '店:新設', '店の新設'), (6, '店:改称', '店の改称'), (7, '店:変更', '店の変更'), (8, '店:廃止', '店の廃止'), (9, '店:復活', '店の復活')) k(ord, key, label)
   where coalesce((p_counts->>k.key)::bigint, 0) > 0
$fn$;

-- 連携ログに 1 行。動いている印も外す（同時に来た 1 本を見送ったときは外さない）
create or replace function public.bank_master_weekly_log(p_kind text, p_status text, p_meta jsonb default '{}'::jsonb, p_message text default null,
                                                         p_trigger text default '自動（毎週）') returns bigint
language plpgsql security definer set search_path = public as $fn$
declare
  v_id bigint;
begin
  if p_kind not in ('run', 'error', 'skip') then
    raise exception '記録の種類 % は使えません', p_kind;
  end if;
  insert into integration_log (system, target, kind, action, trigger, actor, counts, message, meta, duration_ms)
  values ('bank_master', '取得元の一覧（快適生活IT力 bank_data）', p_kind, 'weekly', p_trigger,
          case when p_trigger = '自動（毎週）' then 'bank-master-weekly' else 'SQL Editor' end,
          coalesce(p_meta, '{}'::jsonb)->'counts', left(p_message, 2000),
          (coalesce(p_meta, '{}'::jsonb) - 'counts' - 'duration_ms') || jsonb_build_object('status', p_status),
          case when coalesce(p_meta, '{}'::jsonb)->>'duration_ms' ~ '^[0-9]{1,9}$' then (p_meta->>'duration_ms')::int end)
  returning id into v_id;
  if p_status <> 'busy' then
    update bank_master_weekly_setting set busy_since = null where id = 1;
  end if;
  return v_id;
end $fn$;

-- 反映して銀行・店が変わった回のお知らせ（Teams の RSS に載る。画面の帯には出ない）
create or replace function public.bank_master_weekly_notice(p_run bigint, p_counts jsonb, p_accounts int) returns void
language sql security definer set search_path = public as $fn$
  insert into integration_alert (alert_key, day, title, detail)
  select 'info:bank_master_weekly:' || r.run_id, (now() at time zone 'Asia/Tokyo')::date, '銀行マスタの毎週の更新',
         format('取得元の新しい一覧を反映しました（%s・基準日 %s）：%s。', r.file_name, r.as_of, bank_master_weekly_counts_text(p_counts))
         || case when coalesce(p_accounts, 0) > 0
                 then format('廃止の店になった有効な会社の口座が %s 件あります（銀行マスタの画面の「口座の点検」）。', p_accounts) else '' end
         || 'tera への取込は経理で（銀行マスタの画面から tera の形式で書き出す）。'
    from bank_master_run r
   where r.run_id = p_run
  on conflict (alert_key, day) do nothing
$fn$;

-- 今週の一覧を見るか決める。action:
--   off＝設定で休んでいる ／ busy＝別の 1 本が動いている ／ same＝前に反映した一覧と同じ ／ pending＝前に止めた一覧が待ったまま ／
--   dismissed＝見送った一覧 ／ new＝新しい一覧（このあと CSV を取って open → stage → finish）
create or replace function public.bank_master_weekly_begin(p_file_name text, p_page_date date default null, p_meta jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $fn$
declare
  s        record;
  v_run    record;
  v_status text;
  v_action text;
  v_meta   jsonb := coalesce(p_meta, '{}'::jsonb) || jsonb_build_object('file_name', p_file_name, 'page_date', p_page_date);
begin
  select * into s from bank_master_weekly_setting where id = 1;
  if s.id is null or not s.enabled then
    return jsonb_build_object('action', 'off');
  end if;
  if p_file_name is null or p_file_name !~ '^bank_data-[0-9]{8}\.csv$' then
    raise exception '一覧のファイル名の形が違います（%）', p_file_name;
  end if;
  update bank_master_weekly_setting set busy_since = now()
   where id = 1 and (busy_since is null or busy_since < now() - interval '15 minutes');
  if not found then
    perform bank_master_weekly_log('skip', 'busy', v_meta, '別の毎週の確かめが動いているので見送りました');
    return jsonb_build_object('action', 'busy');
  end if;

  select r.run_id, r.applied_at into v_run
    from bank_master_run r where r.mode = 'latest' and r.file_name = p_file_name order by r.run_id desc limit 1;
  if v_run.run_id is not null then
    if v_run.applied_at is not null then
      v_action := 'same';
    else
      select l.meta->>'status' into v_status
        from integration_log l
       where l.system = 'bank_master' and l.meta->>'run_id' = v_run.run_id::text and l.meta->>'status' in ('stopped', 'preview', 'dismissed')
       order by l.id desc limit 1;
      if v_status = 'dismissed' then
        v_action := 'dismissed';
      elsif v_status in ('stopped', 'preview') and exists (select 1 from bank_master_stage st where st.run_id = v_run.run_id) then
        v_action := 'pending';
      end if;
    end if;
  end if;
  if v_action is null then
    return jsonb_build_object('action', 'new', 'min_rows', s.min_rows);   -- 記録は finish（または止めた・エラーのときの log）で残す
  end if;
  perform bank_master_weekly_log('run', v_action, v_meta || jsonb_build_object('run_id', v_run.run_id),
    case v_action
      when 'same' then format('取得元の一覧は前と同じでした（%s・CSV最終更新日 %s）', p_file_name, coalesce(p_page_date::text, '?'))
      when 'pending' then format('前に止めた一覧（%s・取込の番号 %s）が、まだ反映も見送りもされていません', p_file_name, v_run.run_id)
      else format('見送った一覧（%s・取込の番号 %s）なので、見ませんでした', p_file_name, v_run.run_id) end);
  return jsonb_build_object('action', v_action, 'run_id', v_run.run_id);
end $fn$;

-- 取込の行（latest）を作る。基準日＝ファイル名の日付。
--   前に止めたまま待っている別の一覧は、新しい一覧が出たので見送る（置き場を空にして記録）。同じ一覧で途中で止まった置き場も片付ける
create or replace function public.bank_master_weekly_open(p_file_name text) returns bigint
language plpgsql security definer set search_path = public as $fn$
declare
  v_as_of date;
  v_run   bigint;
  o       record;
begin
  if p_file_name is null or p_file_name !~ '^bank_data-[0-9]{8}\.csv$' then
    raise exception '一覧のファイル名の形が違います（%）', p_file_name;
  end if;
  v_as_of := to_date(substring(p_file_name from '([0-9]{8})'), 'YYYYMMDD');
  for o in
    select r.run_id, r.file_name from bank_master_run r
     where r.mode = 'latest' and r.actor = '毎週の更新（自動）' and r.applied_at is null and r.file_name <> p_file_name
       and exists (select 1 from bank_master_stage st where st.run_id = r.run_id)
     order by r.run_id
  loop
    perform bank_master_cancel(o.run_id);
    perform bank_master_weekly_log('run', 'dismissed', jsonb_build_object('run_id', o.run_id, 'file_name', o.file_name, 'superseded_by', p_file_name),
      format('新しい一覧（%s）が出たので、前に止めた一覧（%s・取込の番号 %s）は見送りました', p_file_name, o.file_name, o.run_id));
  end loop;
  delete from bank_master_stage st using bank_master_run r
   where r.run_id = st.run_id and r.mode = 'latest' and r.file_name = p_file_name and r.applied_at is null;
  insert into bank_master_run (source, file_name, as_of, mode, actor)
  values ('bank_data（快適生活IT力）', p_file_name, v_as_of, 'latest', '毎週の更新（自動）')
  returning run_id into v_run;
  update bank_master_weekly_setting set busy_since = now() where id = 1;   -- 見送りの記録で外れた印を付け直す
  return v_run;
end $fn$;

-- 行を置く（毎週の更新の取込にだけ）。行＝tera の形式の先頭 10 項目の配列（bank_master_stage_rows と同じ）
create or replace function public.bank_master_weekly_stage(p_run bigint, p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $fn$
begin
  if not exists (select 1 from bank_master_run r where r.run_id = p_run and r.mode = 'latest' and r.actor = '毎週の更新（自動）' and r.applied_at is null) then
    raise exception '取込の番号 % は、反映前の毎週の更新の取込ではありません', p_run;
  end if;
  return bank_master_stage_rows(p_run, p_rows);
end $fn$;

-- 置いた一覧を見て、止めるか・下見だけにするか・反映するかを決めて記録する
create or replace function public.bank_master_weekly_finish(p_run bigint, p_meta jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $fn$
declare
  s         record;
  v_run     record;
  v_fixed   int;
  v_prev    jsonb;
  v_counts  jsonb;
  v_problem text;
  v_reasons text[] := array[]::text[];
  v_branch  bigint;
  v_bank    bigint;
  v_banks   text;
  v_acc     int;
  v_status  text;
  v_applied jsonb;
  v_text    text;
  v_msg     text;
  v_how     text;
begin
  select * into s from bank_master_weekly_setting where id = 1;
  if s.id is null then
    raise exception '毎週の更新の設定（bank_master_weekly_setting）がありません';   -- 設定が無いまま反映へ進まない
  end if;
  select * into v_run from bank_master_run where run_id = p_run;
  if v_run.run_id is null or v_run.mode <> 'latest' or v_run.actor is distinct from '毎週の更新（自動）' or v_run.applied_at is not null then
    raise exception '取込の番号 % は、反映前の毎週の更新の取込ではありません', p_run;
  end if;

  -- ① 正式名で置き換える（取得元の一覧の名前に戻さない）
  update bank_master_stage st set bank_name = o.name
    from bank_name_override o
   where st.run_id = p_run and st.bank_code = o.bank_code and st.bank_name is distinct from o.name;
  get diagnostics v_fixed = row_count;

  -- ② 下見と止める条件
  v_prev := bank_master_preview(p_run);
  v_counts := coalesce(v_prev->'counts', '{}'::jsonb);
  v_problem := v_prev->>'problem';
  if v_problem is not null then
    v_reasons := v_reasons || v_problem;
  end if;
  select coalesce(sum(e.value::bigint) filter (where e.key like '店:%'), 0), coalesce(sum(e.value::bigint) filter (where e.key like '銀行:%'), 0)
    into v_branch, v_bank
    from jsonb_each_text(v_counts) e;
  if v_branch > s.max_branch_changes then
    v_reasons := v_reasons || format('変わる店が %s あります（%s を超えると止める）', v_branch, s.max_branch_changes);
  end if;
  if s.stop_on_bank_change and v_bank > 0 then
    select string_agg(x.t, '・' order by x.b) into v_banks
      from (select d.d_bank as b, d.d_bank || ' ' || coalesce(d.d_after->>'name', d.d_before->>'name', '') || 'の' || d.d_kind as t
              from bank_master_diff(p_run) d where d.d_target = '銀行' order by d.d_bank limit 10) x;
    v_reasons := v_reasons || format('銀行の新設・改称・廃止・復活があります（%s%s）', v_banks,
                                     case when v_bank > 10 then format(' ほか・全部で %s', v_bank) else '' end);
  end if;
  -- 廃止の店になる有効な会社の口座（数だけ）
  with ab as materialized (
    select d.d_target as tg, d.d_bank as bk, d.d_branch as br from bank_master_diff(p_run) d where d.d_kind = '廃止'
  )
  select count(*)::int into v_acc
    from bank_account a join company c on c.company_id = a.company_id
   where not coalesce(c.is_suspended, false)
     and exists (select 1 from ab where ab.bk = btrim(coalesce(a.bank_code, '')) and (ab.tg = '銀行' or ab.br = btrim(coalesce(a.branch_code, ''))));

  -- ③ 決める
  if cardinality(v_reasons) > 0 then
    v_status := 'stopped';
  elsif not s.auto_apply then
    v_status := 'preview';
  else
    v_applied := bank_master_apply(p_run);
    v_status := 'applied';
  end if;
  v_text := bank_master_weekly_counts_text(coalesce(v_applied, v_counts));
  -- 止めた知らせの「反映するなら」：DB の決まり（bank_master_problem）で止めたときは apply だけでは反映できない（エラーになる）ので、先にすることを書く（2026-12-07）
  v_how := case
    when v_problem is null then format('反映するなら select bank_master_weekly_apply(%s);', p_run)
    when bank_master_problem(p_run, true) is null then format('一覧が欠けていないことを確かめて、反映するなら select bank_master_weekly_apply(%s, true);', p_run)
    when v_problem like '新しい銀行・店に、名前かカナがありません%' then
      format('このままでは反映できません＝反映するなら、先に置き場（bank_master_stage・取込の番号 %s）の名前・カナを補ってから select bank_master_weekly_apply(%s);', p_run, p_run)
    else 'このままでは反映できません'
  end;
  v_msg := case v_status
    when 'applied' then format('反映しました（%s・基準日 %s）：%s', v_run.file_name, v_run.as_of,
        case when v_text = '' then '変わった銀行・店はありません' else v_text || format('。廃止の店になった有効な会社の口座 %s 件', v_acc) end)
    when 'preview' then format('新しい一覧を置きました（%s・基準日 %s・自動の反映はまだオフ）：%s。反映するなら select bank_master_weekly_apply(%s);',
        v_run.file_name, v_run.as_of,
        case when v_text = '' then '変わる銀行・店はありません' else v_text || format('。廃止の店になる有効な会社の口座 %s 件', v_acc) end, p_run)
    else format('止めました（%s・基準日 %s）：%s。下見＝%s。中身は select bank_master_preview(%s);／%s／見送るなら select bank_master_weekly_dismiss(%s, ''理由'');',
        v_run.file_name, v_run.as_of, array_to_string(v_reasons, '／'), coalesce(nullif(v_text, ''), '変わる銀行・店はありません'), p_run, v_how, p_run)
  end;

  -- ④ 記録（動いている印もここで外れる）とお知らせ
  perform bank_master_weekly_log('run', v_status,
    coalesce(p_meta, '{}'::jsonb) || jsonb_build_object('run_id', p_run, 'file_name', v_run.file_name, 'as_of', v_run.as_of,
      'counts', coalesce(v_applied, v_counts), 'reasons', to_jsonb(v_reasons), 'overridden_rows', v_fixed,
      'accounts_on_abolished_active', v_acc, 'staged', v_prev->'staged',
      'samples', (select coalesce(jsonb_agg(x.e), '[]'::jsonb) from (select e from jsonb_array_elements(coalesce(v_prev->'samples', '[]'::jsonb)) e limit 20) x)),
    v_msg);
  if v_status = 'applied' and v_text <> '' then
    perform bank_master_weekly_notice(p_run, v_applied, v_acc);
  end if;
  return jsonb_build_object('status', v_status, 'run_id', p_run, 'counts', coalesce(v_applied, v_counts), 'reasons', to_jsonb(v_reasons),
    'accounts_on_abolished_active', v_acc, 'overridden_rows', v_fixed, 'message', v_msg);
end $fn$;

-- 管理者が SQL Editor で: 止めた（または下見だけの）一覧を、中身を見たうえで反映する。
--   5% を超える廃止で止まった一覧は、一覧が欠けていないことを確かめてから p_allow_big_drop = true で
create or replace function public.bank_master_weekly_apply(p_run bigint, p_allow_big_drop boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $fn$
declare
  v_run    record;
  v_acc    int;
  v_counts jsonb;
  v_text   text;
begin
  select * into v_run from bank_master_run where run_id = p_run;
  if v_run.run_id is null or v_run.mode <> 'latest' or v_run.actor is distinct from '毎週の更新（自動）' or v_run.applied_at is not null then
    raise exception '取込の番号 % は、反映前の毎週の更新の取込ではありません', p_run;
  end if;
  update bank_master_stage st set bank_name = o.name
    from bank_name_override o
   where st.run_id = p_run and st.bank_code = o.bank_code and st.bank_name is distinct from o.name;
  with ab as materialized (
    select d.d_target as tg, d.d_bank as bk, d.d_branch as br from bank_master_diff(p_run) d where d.d_kind = '廃止'
  )
  select count(*)::int into v_acc
    from bank_account a join company c on c.company_id = a.company_id
   where not coalesce(c.is_suspended, false)
     and exists (select 1 from ab where ab.bk = btrim(coalesce(a.bank_code, '')) and (ab.tg = '銀行' or ab.br = btrim(coalesce(a.branch_code, ''))));
  v_counts := bank_master_apply(p_run, p_allow_big_drop);
  v_text := bank_master_weekly_counts_text(v_counts);
  perform bank_master_weekly_log('run', 'applied',
    jsonb_build_object('run_id', p_run, 'file_name', v_run.file_name, 'as_of', v_run.as_of, 'counts', v_counts,
      'accounts_on_abolished_active', v_acc, 'allow_big_drop', p_allow_big_drop),
    format('管理者が反映しました（%s・基準日 %s・取込の番号 %s）：%s', v_run.file_name, v_run.as_of, p_run,
      case when v_text = '' then '変わった銀行・店はありません' else v_text || format('。廃止の店になった有効な会社の口座 %s 件', v_acc) end),
    '手動（SQL）');
  if v_text <> '' then
    perform bank_master_weekly_notice(p_run, v_counts, v_acc);
  end if;
  return v_counts;
end $fn$;

-- 管理者が SQL Editor で: 止めた一覧を見送る（置き場を空にする。同じ一覧は、次の週からもう見ない）
create or replace function public.bank_master_weekly_dismiss(p_run bigint, p_note text default null) returns int
language plpgsql security definer set search_path = public as $fn$
declare
  v_run record;
  v_n   int;
begin
  select * into v_run from bank_master_run where run_id = p_run;
  if v_run.run_id is null or v_run.mode <> 'latest' or v_run.actor is distinct from '毎週の更新（自動）' or v_run.applied_at is not null then
    raise exception '取込の番号 % は、反映前の毎週の更新の取込ではありません', p_run;
  end if;
  v_n := bank_master_cancel(p_run);
  perform bank_master_weekly_log('run', 'dismissed', jsonb_build_object('run_id', p_run, 'file_name', v_run.file_name, 'note', p_note),
    format('管理者が見送りました（%s・取込の番号 %s）%s', v_run.file_name, p_run, coalesce('：' || nullif(btrim(p_note), ''), '')),
    '手動（SQL）');
  return v_n;
end $fn$;

revoke all on function public.bank_master_weekly_counts_text(jsonb), public.bank_master_weekly_log(text, text, jsonb, text, text),
  public.bank_master_weekly_notice(bigint, jsonb, int), public.bank_master_weekly_begin(text, date, jsonb), public.bank_master_weekly_open(text),
  public.bank_master_weekly_stage(bigint, jsonb), public.bank_master_weekly_finish(bigint, jsonb), public.bank_master_weekly_apply(bigint, boolean),
  public.bank_master_weekly_dismiss(bigint, text)
  from public, anon, authenticated;
grant execute on function public.bank_master_weekly_log(text, text, jsonb, text, text), public.bank_master_weekly_begin(text, date, jsonb),
  public.bank_master_weekly_open(text), public.bank_master_weekly_stage(bigint, jsonb), public.bank_master_weekly_finish(bigint, jsonb)
  to service_role;

-- ===== 4. 連携の見張りの本体に「銀行マスタの毎週の更新」を足す（配置の取込・取引先の配信の 2 つは integration_health.sql のまま）=====
-- @@CORE_BEGIN@@
create or replace function public.integration_health_core()
returns table (alert_key text, label text, ok boolean, detail text, last_success timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_last   record;
  v_ok     record;
  v_prev_n int;
  v_n      int;
  r        record;
  v_run    record;
  v_err    record;
  v_bm     record;
  v_wk     record;
  v_pend   record;
  v_page   date;
  v_since  timestamptz;
begin
  -- --- 配置の取込 ---
  select a.at, a.op, a.changes into v_last
    from audit_logs a where a.table_name = 'salesforce_imports' and a.op in ('IMPORT', 'ERROR')
    order by a.id desc limit 1;
  select a.at, a.changes into v_ok
    from audit_logs a where a.table_name = 'salesforce_imports' and a.op = 'IMPORT'
    order by a.id desc limit 1;
  select nullif(a.changes->'imported'->>'new', '')::int into v_prev_n
    from audit_logs a where a.table_name = 'salesforce_imports' and a.op = 'IMPORT'
    order by a.id desc offset 1 limit 1;

  alert_key    := 'sf_import';
  label        := '配置の取込（SF 本番 → 現場人員配置）';
  last_success := v_ok.at;
  v_n          := nullif(v_ok.changes->'imported'->>'new', '')::int;
  if v_last.at is null then
    ok := false; detail := '取込の記録がありません';
  elsif v_last.op = 'ERROR' then
    ok := false; detail := '取込に失敗しています：' || coalesce(v_last.changes->'error'->>'new', '（理由の記録なし）');
  elsif v_ok.at < now() - interval '26 hours' then
    ok := false; detail := floor(extract(epoch from now() - v_ok.at) / 3600)::int || ' 時間、取込が動いていません';
  elsif v_prev_n > 0 and v_n is not null and v_n * 2 < v_prev_n then
    ok := false; detail := '取込の行数が前回の半分未満に減りました（' || v_prev_n || ' → ' || v_n || ' 行）';
  else
    ok := true; detail := coalesce(v_n::text, '?') || ' 行';
  end if;
  return next;

  -- --- 取引先の配信（送り先の org ごと） ---
  for r in
    select coalesce(substring(l.target from '00D[A-Za-z0-9]{12}'), '(接続先不明)') as org
      from integration_log l
     where l.system = 'salesforce'
       and ((l.trigger = '自動（夜間・全件）' and l.kind = 'run' and l.at > now() - interval '7 days')
         or (l.kind = 'error' and l.at > now() - interval '24 hours'))
     group by 1
  loop
    select l.at, l.target, l.counts into v_run
      from integration_log l
     where l.system = 'salesforce' and l.trigger = '自動（夜間・全件）' and l.kind = 'run'
       and coalesce(substring(l.target from '00D[A-Za-z0-9]{12}'), '(接続先不明)') = r.org
     order by l.id desc limit 1;
    select l.at, l.target, l.message into v_err
      from integration_log l
     where l.system = 'salesforce' and l.kind = 'error' and l.at > now() - interval '24 hours'
       and coalesce(substring(l.target from '00D[A-Za-z0-9]{12}'), '(接続先不明)') = r.org
     order by l.id desc limit 1;

    alert_key    := 'sf_export:' || r.org;
    label        := '取引先の配信（統合管理ツール → ' || coalesce(v_run.target, v_err.target, r.org) || '）';
    last_success := v_run.at;
    if v_err.at is not null then
      ok := false; detail := '配信でエラーが出ました：' || left(coalesce(v_err.message, '（本文なし）'), 300);
    elsif v_run.at is null or v_run.at < now() - interval '26 hours' then
      ok := false; detail := '夜間の全件配信が 26 時間以上来ていません';
    elsif coalesce(nullif(v_run.counts->>'failed', '')::int, 0) > 0 then
      ok := false; detail := '夜間の全件配信で ' || (v_run.counts->>'failed') || ' 件失敗しました';
    else
      ok := true; detail := coalesce(v_run.counts->>'sent', '?') || ' 件配信';
    end if;
    return next;
  end loop;

  -- --- 銀行マスタの毎週の更新（bank_master_weekly.sql・2026-11-29） ---
  --   ①止めた・下見だけで反映を待っている一覧 ②最後の確かめがエラー ③最後の確かめで止めた（形が違う一覧など）
  --   ④silent_days 日以上、毎週の確かめが動いていない ⑤取得元の CSV最終更新日が stale_days 日より古い
  if to_regclass('public.bank_master_weekly_setting') is not null then
    select * into v_bm from bank_master_weekly_setting s where s.id = 1;
    if v_bm.id is not null and v_bm.enabled then
      select l.at, l.kind, l.message, l.meta into v_wk
        from integration_log l
       where l.system = 'bank_master' and l.kind in ('run', 'error')
       order by l.id desc limit 1;
      select l.message into v_pend
        from integration_log l
        join bank_master_run x on x.run_id = case when l.meta->>'run_id' ~ '^[0-9]{1,18}$' then (l.meta->>'run_id')::bigint end
       where l.system = 'bank_master' and l.kind = 'run' and l.meta->>'status' in ('stopped', 'preview')
         and x.applied_at is null and exists (select 1 from bank_master_stage st where st.run_id = x.run_id)
       order by l.id desc limit 1;
      select case when l.meta->>'page_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (l.meta->>'page_date')::date end into v_page
        from integration_log l
       where l.system = 'bank_master' and l.meta->>'page_date' is not null
       order by l.id desc limit 1;                                     -- いちばん最後に読めたページの日付
      v_since := coalesce(v_wk.at, v_bm.created_at);

      alert_key    := 'bank_master_weekly';
      label        := '銀行マスタの毎週の更新（取得元の一覧 → 銀行マスタ）';
      last_success := (select max(l.at) from integration_log l where l.system = 'bank_master' and l.kind = 'run');
      if v_pend.message is not null then
        ok := false; detail := left(v_pend.message, 500);
      elsif v_wk.kind = 'error' then
        ok := false; detail := '毎週の確かめでエラーが出ました：' || left(coalesce(v_wk.message, '（本文なし）'), 300);
      elsif v_wk.meta->>'status' = 'stopped' then
        ok := false; detail := left(coalesce(v_wk.message, '止めました'), 500);
      elsif v_since < now() - make_interval(days => v_bm.silent_days) then
        ok := false; detail := floor(extract(epoch from now() - v_since) / 86400)::int || ' 日、毎週の確かめが動いていません';
      elsif v_page is not null and v_page < (now() at time zone 'Asia/Tokyo')::date - v_bm.stale_days then
        ok := false; detail := '取得元の一覧が ' || ((now() at time zone 'Asia/Tokyo')::date - v_page) || ' 日更新されていません（CSV最終更新日 '
                               || v_page || '）。取得元のページを確かめてください';
      else
        ok := true; detail := '最後に見た日 ' || coalesce(to_char(v_wk.at at time zone 'Asia/Tokyo', 'YYYY-MM-DD'), 'まだ無し')
                              || '・取得元の CSV最終更新日 ' || coalesce(v_page::text, 'まだ読んでいない');
      end if;
      return next;
    end if;
  end if;
end;
$$;
-- @@CORE_END@@
revoke all on function public.integration_health_core() from public, anon, authenticated;

do $r$ begin perform pg_notify('pgrst', 'reload schema'); end $r$;

-- ===== 結果の 1 行 =====
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('bank_master_weekly_setting', 'bank_name_override')) as tables_2,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
    and p.proname in ('bank_name_override_guard', 'bank_master_weekly_counts_text', 'bank_master_weekly_log', 'bank_master_weekly_notice', 'bank_master_weekly_begin',
      'bank_master_weekly_open', 'bank_master_weekly_stage', 'bank_master_weekly_finish', 'bank_master_weekly_apply', 'bank_master_weekly_dismiss')) as functions_10,
  (select count(*) from public.bank_name_override) as overrides,
  (select string_agg(o.bank_code || ' ' || o.name, '・' order by o.bank_code) from public.bank_name_override o) as override_names,
  (select s.auto_apply from public.bank_master_weekly_setting s where s.id = 1) as auto_apply,
  (select md5(replace(p.prosrc, chr(13), '')) = 'fabf590304e43016e7ba7a17ae54e271' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'integration_health_core') as health_core_new,
  (select h.ok::text || '｜' || h.detail from public.integration_health_core() h where h.alert_key = 'bank_master_weekly') as bank_health
limit 100;

-- 戻し方（毎週の更新をやめる。銀行マスタの中身・取込の記録はそのまま）:
-- 1) 定時実行を止める: select cron.unschedule('bank-master-weekly');
-- 2) 見張りを元に戻す: supabase/integration_health.sql の「2. 点検の本体」だけを貼って実行（銀行マスタの行が消える）
-- 3) drop function if exists public.bank_master_weekly_dismiss(bigint, text), public.bank_master_weekly_apply(bigint, boolean), public.bank_master_weekly_finish(bigint, jsonb),
--      public.bank_master_weekly_stage(bigint, jsonb), public.bank_master_weekly_open(text), public.bank_master_weekly_begin(text, date, jsonb),
--      public.bank_master_weekly_notice(bigint, jsonb, int), public.bank_master_weekly_log(text, text, jsonb, text, text), public.bank_master_weekly_counts_text(jsonb);
--    drop table if exists public.bank_name_override, public.bank_master_weekly_setting;
--    drop function if exists public.bank_name_override_guard();

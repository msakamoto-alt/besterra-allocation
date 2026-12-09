/* tera の取引先コード（4 桁）を自動で振る */
/* 2026-12-09。経理の依頼 */
/*
  なぜ: 統合管理ツールは取引先番号（5 桁）を
  自動で振るが、tera の取引先コード（4 桁）は
  人が Excel を見て決めていた。Excel をやめると
  新しい会社を登録できない。
  決まり（経理の依頼のとおり）:
  1) 番号に意味を持たせない。販管費・工事の
     区別なく、空いている番号を小さい順に振る
  2) 一度使った番号は二度と使わない
  3) 統合で使わなくなった会社の番号も
     空き番にしない
  仕組み:
  ・tera_code_used = 使ったことのある番号の台帳
    （1〜9999）。行は足すだけ。
    画面からは足せない・直せない・消せない
  ・今のコード（tera・勘定奉行オンプレ）と
    旧コードに数字の番号が入るたびに、
    DB が台帳に足す。コードを直しても消しても、
    前の番号は台帳に残る
  ・assign_tera_code = 会社に番号を振る関数。
    台帳・今のコード・旧コードのどれにも無い
    一番小さい番号を選び、今のコード（tera）と
    変更履歴に書く。もう番号がある会社には
    何もしない（その番号を返す）
  ・数字だけのコードは先頭の 0 を外してそろえる
    （0859 → 859）。前からある行と同じ形。
    同じ番号を 0859 と 859 で二重に持てなくなる
  tera にあって統合管理ツールに無い番号は、
  この SQL では台帳に入らない。別に足す
  （下の「番号を足すとき」）。
  足す前に画面を出すと、その番号を振ってしまう。
  先に入っていること:
    company_old_code.sql（旧コード）
    phaseE1a_roles.sql（app_role）
  使い方: Supabase の SQL Editor に貼って Run。
  何度流しても同じ結果になる。
  画面（main への push）より先に流す。
  結果の 1 行は、ファイルの最後の select。
  戻し方は、ファイルの末尾。
  説明は全部この形のコメントで書く（行が
  つながっても、後ろの SQL を飲み込まない）。
  1 行は 60 桁まで。
  手元の試験: supabase/tests/tera_code_auto.test.mjs
*/

begin;

/* ===== 1) 番号の読み方 ===== */
/*
  数字だけ（全角も可・前後の空白は見ない）で
  0〜9999 のコードを数にする。ほかは null。
  0859 も 859 も 859。X0001 と 12345 は null。
*/
create or replace function public.tera_code_no(p text)
returns int
language sql immutable
as $fn$
  select case
    when translate(btrim(p, ' 　'),
           '０１２３４５６７８９', '0123456789')
         ~ '^0*[0-9]{1,4}$'
    then translate(btrim(p, ' 　'),
           '０１２３４５６７８９', '0123456789')::int
  end
$fn$;
revoke all on function public.tera_code_no(text)
  from public, anon;
grant execute on function public.tera_code_no(text)
  to authenticated, service_role;

/* ===== 2) 先に確かめる ===== */
/*
  旧コードの表と app_role があること。
  数として同じ番号を 2 つの行が持っていないこと
  （あれば、形をそろえるときにぶつかる）。
*/
do $do$
declare
  v_dup text;
begin
  if to_regclass('public.company_old_code') is null then
    raise exception
      '先に company_old_code.sql を流してください';
  end if;
  if to_regprocedure('public.app_role()') is null then
    raise exception
      '先に phaseE1a_roles.sql を流してください';
  end if;
  select string_agg(x.txt, ' / ' order by x.txt)
    into v_dup
    from (
      select s.system || ' '
             || string_agg(s.code, '=' order by s.code)
             as txt
        from public.system_code s
       where s.system in ('tera', 'obc_onpre')
         and public.tera_code_no(s.code) is not null
       group by s.system, public.tera_code_no(s.code)
      having count(*) > 1
    ) x;
  if v_dup is not null then
    raise exception
      '数として同じコードが 2 つあります: %', v_dup;
  end if;
end $do$;

/* ===== 3) 使ったことのある番号の台帳 ===== */
create table if not exists public.tera_code_used (
  code_no    int primary key,
  source     varchar(20) not null,
  note       varchar(200),
  created_at timestamptz not null default now(),
  created_by varchar(80),
  constraint tera_code_used_no_chk
    check (code_no between 1 and 9999)
);
comment on table public.tera_code_used is
  'tera の取引先コードで使ったことのある番号';
comment on column public.tera_code_used.source is
  'system_code / old_code / auto / seed';
alter table public.tera_code_used
  enable row level security;
revoke all on public.tera_code_used
  from public, anon, authenticated;
grant select on public.tera_code_used
  to authenticated;
drop policy if exists tcu_sel
  on public.tera_code_used;
create policy tcu_sel
  on public.tera_code_used
  for select to authenticated
  using ((select public.app_role())
         in ('admin', 'accounting'));

/* ===== 4) コードの形をそろえる ===== */
/*
  今のコード（tera・勘定奉行オンプレ）と旧コードで、
  数字だけのコードは先頭の 0 を外す。
  トリガの名前を aa_ で始めるのは、同じ表の
  ほかの before トリガ（今のコードと旧コードの
  重なりを止める guard）より先に動かすため。
  PostgreSQL は名前の順に動かす。
*/
create or replace function public.tera_code_norm_sc()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_no int;
begin
  if new.system in ('tera', 'obc_onpre') then
    v_no := tera_code_no(new.code);
    if v_no is not null then
      new.code := v_no::text;
    end if;
  end if;
  return new;
end $fn$;

create or replace function public.tera_code_norm_old()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_no int;
begin
  /* 前後に空白のあるコードは、表の決まり
     （company_old_code_code_chk）が断る */
  if new.code = btrim(new.code) then
    v_no := tera_code_no(new.code);
    if v_no is not null then
      new.code := v_no::text;
    end if;
  end if;
  return new;
end $fn$;

drop trigger if exists aa_tera_code_norm
  on public.system_code;
create trigger aa_tera_code_norm
  before insert or update on public.system_code
  for each row
  execute function public.tera_code_norm_sc();

drop trigger if exists aa_tera_code_norm
  on public.company_old_code;
create trigger aa_tera_code_norm
  before insert or update on public.company_old_code
  for each row
  execute function public.tera_code_norm_old();

/* ===== 5) 番号が入るたびに台帳に足す ===== */
create or replace function public.tera_code_used_sc()
returns trigger
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_no int;
begin
  if new.system in ('tera', 'obc_onpre') then
    v_no := tera_code_no(new.code);
    if v_no between 1 and 9999 then
      insert into tera_code_used
        (code_no, source, note)
      values
        (v_no, 'system_code', new.company_id)
      on conflict (code_no) do nothing;
    end if;
  end if;
  return null;
end $fn$;

create or replace function public.tera_code_used_old()
returns trigger
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_no int;
begin
  v_no := tera_code_no(new.code);
  if v_no between 1 and 9999 then
    insert into tera_code_used
      (code_no, source, note)
    values
      (v_no, 'old_code', new.company_id)
    on conflict (code_no) do nothing;
  end if;
  return null;
end $fn$;

drop trigger if exists trg_tera_code_used
  on public.system_code;
create trigger trg_tera_code_used
  after insert or update on public.system_code
  for each row
  execute function public.tera_code_used_sc();

drop trigger if exists trg_tera_code_used
  on public.company_old_code;
create trigger trg_tera_code_used
  after insert or update on public.company_old_code
  for each row
  execute function public.tera_code_used_old();

/* トリガの関数は、人や画面から直接は呼ばない */
revoke all on function public.tera_code_norm_sc()
  from public, anon;
revoke all on function public.tera_code_norm_old()
  from public, anon;
revoke all on function public.tera_code_used_sc()
  from public, anon, authenticated;
revoke all on function public.tera_code_used_old()
  from public, anon, authenticated;

/* ===== 6) 前からある行 ===== */
/*
  6-1) 形がそろっていない今のコードをそろえる
       （変更履歴に 1 行ずつ残す）。
       2026-12-09 の本番は 1 行（0859 → 859）。
  6-2) 今のコードと旧コードの番号を台帳に入れる。
*/
do $do$
declare
  r record;
begin
  for r in
    select s.company_id, s.system, s.code,
           public.tera_code_no(s.code)::text as fixed
      from public.system_code s
     where s.system in ('tera', 'obc_onpre')
       and public.tera_code_no(s.code) is not null
       and s.code <> public.tera_code_no(s.code)::text
     order by s.company_id, s.system
  loop
    insert into public.company_history
      (company_id, table_name, column_name,
       old_value, new_value, changed_by)
    values
      (r.company_id, 'system_code',
       r.system || '.code', r.code, r.fixed,
       'SQL(コードの形をそろえる・一括)');
    update public.system_code
       set code = r.fixed
     where company_id = r.company_id
       and system = r.system;
  end loop;
end $do$;

insert into public.tera_code_used
  (code_no, source, note)
select distinct on (public.tera_code_no(s.code))
       public.tera_code_no(s.code),
       'system_code', s.company_id
  from public.system_code s
 where s.system in ('tera', 'obc_onpre')
   and public.tera_code_no(s.code) between 1 and 9999
 order by public.tera_code_no(s.code), s.company_id
on conflict (code_no) do nothing;

insert into public.tera_code_used
  (code_no, source, note)
select distinct on (public.tera_code_no(o.code))
       public.tera_code_no(o.code),
       'old_code', o.company_id
  from public.company_old_code o
 where public.tera_code_no(o.code) between 1 and 9999
 order by public.tera_code_no(o.code), o.company_id
on conflict (code_no) do nothing;

/* ===== 7) 空いている一番小さい番号 ===== */
/*
  台帳・今のコード・旧コードのどれにも無い番号。
  今のコードと旧コードも見るのは、台帳に
  入っていない行があっても同じ番号を選ばないため。
  採番の関数と SQL Editor からだけ呼ぶ。
*/
create or replace function public.tera_code_next_free()
returns int
language sql stable
set search_path = public
as $fn$
  select min(t.n) from (
    select generate_series(1, 9999) as n
    except
    select code_no from tera_code_used
    except
    select tera_code_no(code) from system_code
     where system in ('tera', 'obc_onpre')
    except
    select tera_code_no(code) from company_old_code
  ) t
$fn$;
revoke all on function public.tera_code_next_free()
  from public, anon, authenticated;

/* ===== 8) 会社に番号を振る ===== */
/*
  画面（ログインした人）からは、経理と管理者だけ。
  service_role（Edge Function）と SQL Editor は通す。
  ログインなし（anon）は実行できない。
  試験の会社・停止中の会社には振らない。
  もう tera のコードがある会社には何もしない。
  返す値: code＝番号、assigned＝今振ったか。
*/
create or replace function public.assign_tera_code(
  p_company_id text,
  p_actor text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_claims text := nullif(current_setting(
    'request.jwt.claims', true), '');
  v_role text;
  v_mail text;
  v_who text;
  v_co record;
  v_code text;
  v_no int;
begin
  if v_claims is not null then
    v_role := v_claims::jsonb ->> 'role';
    v_mail := v_claims::jsonb ->> 'email';
  end if;
  v_role := coalesce(v_role, nullif(current_setting(
    'request.jwt.claim.role', true), ''), '');
  if v_role not in ('', 'service_role')
     and coalesce(app_role(), '')
         not in ('admin', 'accounting') then
    raise exception
      '取引先コードを振れるのは、経理と管理者だけです';
  end if;

  select c.company_id, c.is_test, c.is_suspended
    into v_co
    from company c
   where c.company_id = p_company_id;
  if not found then
    raise exception
      '取引先 % が見つかりません', p_company_id;
  end if;
  if v_co.is_test then
    raise exception
      '試験の会社には取引先コードを振りません';
  end if;
  if v_co.is_suspended then
    raise exception
      '停止中の会社には取引先コードを振りません';
  end if;

  /* 同時に 2 人が押しても、同じ番号を選ばない */
  perform pg_advisory_xact_lock(20261209, 60);

  select s.code into v_code
    from system_code s
   where s.company_id = p_company_id
     and s.system = 'tera';
  if v_code is not null then
    return jsonb_build_object(
      'code', v_code, 'assigned', false);
  end if;

  v_no := tera_code_next_free();
  if v_no is null then
    raise exception
      '取引先コード（1〜9999）を使い切りました';
  end if;

  v_who := left(coalesce(
    nullif(btrim(p_actor), ''), v_mail, 'system'),
    34) || '(自動採番)';
  insert into tera_code_used
    (code_no, source, note, created_by)
  values
    (v_no, 'auto', p_company_id, v_who);
  insert into system_code
    (company_id, system, code)
  values
    (p_company_id, 'tera', v_no::text);
  insert into company_history
    (company_id, table_name, column_name,
     old_value, new_value, changed_by)
  values
    (p_company_id, 'system_code', 'tera.code',
     null, v_no::text, v_who);
  return jsonb_build_object(
    'code', v_no::text, 'assigned', true);
end $fn$;
revoke all on function
  public.assign_tera_code(text, text)
  from public, anon;
grant execute on function
  public.assign_tera_code(text, text)
  to authenticated, service_role;

select pg_notify('pgrst', 'reload schema');

commit;

/* ===== 結果の 1 行 ===== */
/*
  used_numbers       台帳の番号の数
  next_free          次に振る番号
  triggers_4         4
  policies_1         1
  anon_can_run       false
  not_normalized     0
  2026-12-09 の本番の見込み（tera の番号を足す前）:
    used_numbers 2665 ・ next_free 800
  tera の番号を足したあとの見込み:
    used_numbers 2691 ・ next_free 860
*/
select
  (select count(*) from public.tera_code_used)
    as used_numbers,
  public.tera_code_next_free() as next_free,
  (select count(*) from pg_trigger
    where not tgisinternal
      and tgname in ('aa_tera_code_norm',
                     'trg_tera_code_used'))
    as triggers_4,
  (select count(*) from pg_policies
    where schemaname = 'public'
      and tablename = 'tera_code_used')
    as policies_1,
  has_function_privilege('anon',
    'public.assign_tera_code(text, text)',
    'execute') as anon_can_run,
  (select count(*) from public.system_code
    where system in ('tera', 'obc_onpre')
      and public.tera_code_no(code) is not null
      and code <> public.tera_code_no(code)::text)
    as not_normalized;

/* ===== 番号を足すとき ===== */
/*
  tera で使っていて統合管理ツールに無い番号は、
  SQL Editor で台帳に足す（何度流しても同じ）。
  番号の一覧は git に入れない（Box に置く）。
    insert into public.tera_code_used
      (code_no, source, note)
    values (1234, 'seed', 'tera の CSV 2026-12-09')
    on conflict (code_no) do nothing;
*/

/* ===== 戻し方 ===== */
/*
  画面を先に戻す。台帳の中身も消える。
  振った番号（今のコード）は残る。
    drop function if exists
      public.assign_tera_code(text, text);
    drop function if exists
      public.tera_code_next_free();
    drop trigger if exists trg_tera_code_used
      on public.system_code;
    drop trigger if exists trg_tera_code_used
      on public.company_old_code;
    drop trigger if exists aa_tera_code_norm
      on public.system_code;
    drop trigger if exists aa_tera_code_norm
      on public.company_old_code;
    drop function if exists
      public.tera_code_used_sc();
    drop function if exists
      public.tera_code_used_old();
    drop function if exists
      public.tera_code_norm_sc();
    drop function if exists
      public.tera_code_norm_old();
    drop table if exists public.tera_code_used;
    drop function if exists
      public.tera_code_no(text);
*/

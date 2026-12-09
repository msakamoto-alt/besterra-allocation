/* ログインしていない人（anon）から届く物を閉じる */
/* 2026-12-09。1) と 2) は本番に反映済み */
/*
  見つかったこと（公開の anon キーだけで確かめた）:
  1) employee_absences（不在予定）が、ログインなしで読めた。
     read_absences の宛先が anon, authenticated だった。
  2) next_parent_code（取引先番号の採番）が、
     ログインなしで実行できた。
     revoke ... from public だけでは anon は外れない
     （Supabase は public の関数の実行を、
       anon にも直接与える）。
  元の定義も同じ形に直した（流し直しても戻らない）:
     add_employee_absences.sql
     parent_code_01_migrate.sql
     parent_code_04_test_seq.sql
  画面はどれもログインのあとに読む。採番を呼ぶのも、
  ログイン後の画面と Edge Function だけ。動きは変わらない。
  使い方: Supabase の SQL Editor に貼って Run。
  何度流しても同じ結果になる。
  説明は全部この形のコメントで書く（行がつながっても、
  後ろの SQL を飲み込まない）。1 行は 60 桁まで。
  手元の試験: supabase/tests/close_anon_access.test.mjs
*/

/* ===== 1) 不在予定: 読むのはログインした人だけ ===== */
begin;
drop policy if exists read_absences
  on public.employee_absences;
create policy read_absences
  on public.employee_absences
  for select to authenticated
  using (true);
commit;

/* ===== 2) 採番: ログインなしの実行を外す ===== */
revoke execute on function
  public.next_parent_code(text) from anon;

/* ===== 確かめ その 1: anon あての決まりと関数 ===== */
/*
  anon か public にあてた policy と、
  anon が実行できる definer の関数を並べる。
  2026-12-09 の本番の結果は 1 行だけ:
    definer function / app_role
*/
select 'policy' as kind,
       tablename as name,
       policyname || ' / ' || cmd as detail
  from pg_policies
 where schemaname in ('public', 'storage')
   and roles && array['anon', 'public']::name[]
union all
select 'definer function',
       p.proname,
       pg_get_function_identity_arguments(p.oid)
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.prosecdef
   and p.prorettype <> 'trigger'::regtype
   and has_function_privilege('anon', p.oid, 'execute')
 order by 1, 2;

/* ===== 確かめ その 2: 表・ビュー・バケツ ===== */
/*
  RLS の無い表で anon に権限がある物、
  anon が読めるビュー、公開のバケツを並べる。
  新しい表は RLS が切れた形で作られるので、
  表を足したあとに流すと、閉め忘れが分かる。
  ビューの detail が空のときは、元の表の RLS を
  通らずに読める形なので、ログインなしで行を数える。
  2026-12-09 の本番の結果は 2 行だけ:
    view / v_compliance_status
    view / v_compliance_status_all
  どちらも security_invoker=true。
  ログインなしで数えると、どちらも 0 行。
*/
select 'table without rls' as kind,
       c.relname::text as name,
       concat_ws(',',
         case when has_table_privilege(
           'anon', c.oid, 'select')
           then 'select' end,
         case when has_table_privilege(
           'anon', c.oid, 'insert')
           then 'insert' end,
         case when has_table_privilege(
           'anon', c.oid, 'update')
           then 'update' end,
         case when has_table_privilege(
           'anon', c.oid, 'delete')
           then 'delete' end) as detail
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'p')
   and not c.relrowsecurity
   and has_table_privilege('anon', c.oid,
         'select,insert,update,delete')
union all
select 'view',
       c.relname::text,
       coalesce(
         array_to_string(c.reloptions, ','), '')
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('v', 'm')
   and has_table_privilege('anon', c.oid, 'select')
union all
select 'public bucket',
       b.id::text,
       ''
  from storage.buckets b
 where b.public
 order by 1, 2;

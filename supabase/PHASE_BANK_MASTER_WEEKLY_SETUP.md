# 銀行マスタの毎週の更新 設定手順 — 2026-11-29

## 何をするものか

毎週月曜 6:00 に、取得元のページ（快適生活＠IT力「最新の銀行コード」）を読みます。「CSV最終更新日」が新しくなっていれば、CSV を 1 回だけ取って銀行マスタに置きます。

- 変わりが小さければ自動で反映し、変わった数を Teams に知らせます（自動の反映をオンにしてから）。
- 変わりが大きいとき・銀行の新設／改称／廃止があるとき・CSV の形が違うときは、反映せずに止めて知らせます（画面の帯＝管理者と経理・Teams）。
- 取得元の一覧の銀行名が正式名と違う 3 銀行（2004・0401・0484）は、正式名の表で置き換えます（毎週の取込で正式名を戻さない）。
- 所在地・郵便番号・電話・手形交換所番号は取得元の一覧に無いので、今ある店はそのまま、新しい店は空になります。
- tera への取込は今までどおり経理です（銀行マスタの画面から tera の形式で書き出す）。

決まり＝2026-11-28 坂本さん（設計の md §9-1）。止める数などの値は ClaudeCode の案で、下の表の値を 1 行の UPDATE で変えられます。

```
pg_cron（毎週月曜 6:00 JST）
  → Edge Function bank-master-weekly → 取得元のページ（週 1 回）・CSV（新しいときだけ 1 回）
      → DB: begin → open → stage（2,000 行ずつ）→ finish（正式名で置き換え → 下見 → 止める条件 → 反映 → 連携ログ）
  → 連携の見張り integration_health_core → 画面の帯（管理者・経理）
                                          → 1 時間おきの点検 → integration_alert → RSS → Power Automate → Teams（今の宛先）
  反映して銀行・店が変わった回 → integration_alert に「お知らせ」1 行 → Teams
```

### 止める条件と知らせ（設定 `bank_master_weekly_setting`）

| 設定 | 最初の値 | 意味 |
|---|---|---|
| `auto_apply` | **false** | false の間は、新しい一覧を置いて下見するだけ（反映は管理者が SQL で）。本番で確かめてから true にする |
| `max_branch_changes` | 100 | 店の新設・改称・廃止・復活の合計がこれを超えたら止める（11/18 の更新は 34 行ほど） |
| `stop_on_bank_change` | true | 銀行の新設・改称・廃止・復活があれば止める（統合などは経理の確かめが要る） |
| `min_rows` | 25000 | 一覧の行がこれより少なければ止める（欠けた一覧。今は 28,928 行） |
| `silent_days` | 8 | 毎週の確かめがこの日数動いていなければ知らせる |
| `stale_days` | 60 | 取得元の CSV最終更新日がこの日数より古ければ知らせる（元データの zengin-code は 2026-08-24 から止まっていて、今は運営者の手直し） |
| `enabled` | true | false で休む |

ほかに DB の決まり（`bank_master_problem`）でも止まります＝今の基準日より古い一覧・今ある店の 5% を超える廃止・新しい店に名前かカナが無い・同じ銀行に名前が 2 通り。

## 1. SQL（SQL Editor・1 回）

`supabase/bank_master_weekly.sql` を貼って実行。結果の 1 行（見込み）:

| 列 | 見込み |
|---|---|
| tables_2 | 2 |
| functions_10 | 10 |
| overrides | 3 |
| override_names | 0401・0484・2004 の正式名（11/27 に直した名前） |
| auto_apply | false |
| health_core_new | true |
| bank_health | `true｜最後に見た日 まだ無し・取得元の CSV最終更新日 まだ読んでいない` |

「連携の見張りの本体（integration_health_core）が、リポジトリの integration_health.sql の形と違います」で止まったら、何も変わっていません。貼らずに ClaudeCode に知らせてください（本番の中身を読んでから足します）。

## 2. 関数を作る・貼り直す（エディタから）

| 関数 | 中身 | Verify JWT |
|---|---|---|
| `bank-master-weekly`（新規） | `supabase/functions/bank-master-weekly/index.ts` | **オン**（定時実行が anon キーを付ける） |
| `integration-health-feed`（貼り直し） | `supabase/functions/integration-health-feed/index.ts`（2026-11-29.1＝お知らせの見出し） | オフのまま |

Secrets は増えません（`IMPORT_SECRET` は前からある）。

## 3. 最初の 1 回（手で動かす）

`bank_master_weekly_cron_filled.sql`（git の外）の `select net.http_post( … );` の 1 文だけを実行し、1 分ほど待って結果を見ます。

```sql
select at, kind, meta->>'status' as status, left(message, 200) as message
  from public.integration_log where system = 'bank_master' order by id desc limit 5;
```

見込み＝`run｜same｜取得元の一覧は前と同じでした（bank_data-20261118.csv・CSV最終更新日 2026-11-18）`（11/18 の一覧は 11/27 に反映済み）。

## 4. 定時実行（SQL Editor・1 回）

`bank_master_weekly_cron_filled.sql` を全部貼って実行（ジョブ `bank-master-weekly`・毎週日曜 21:00 UTC＝月曜 6:00 JST）。

## 5. 新しい一覧が来たとき（`auto_apply = false` の間）

画面の帯と Teams に「新しい一覧を置きました（bank_data-YYYYMMDD.csv・基準日 …）…」が出ます。

```sql
select bank_master_preview(<取込の番号>);          -- 中身（何がいくつ変わるか・先頭 60 件）
select bank_master_weekly_apply(<取込の番号>);     -- 反映（変わった数のお知らせが Teams に届く）
```

何回か問題がなければ、自動の反映をオンにします。

```sql
update public.bank_master_weekly_setting set auto_apply = true where id = 1;
```

## 6. 止まったとき

| 帯・Teams の文 | すること |
|---|---|
| 止めました（bank_data-… ）：理由… | `select bank_master_preview(n);` で中身を見る → 文の「反映するなら」のとおりにする（止まり方で書き分けている・2026-12-07）／ 見送るなら `select bank_master_weekly_dismiss(n, '理由');`（同じ一覧は次の週から見ない） |
| 　…反映するなら select bank_master_weekly_apply(n); | 変わる店が多い・銀行の新設／改称／廃止／復活で止めたとき。中身を見て、そのまま反映できる |
| 　…一覧が欠けていないことを確かめて、反映するなら select bank_master_weekly_apply(n, true); | 5% を超える廃止で止めたとき。取得元の一覧が欠けていないことを確かめてから |
| 　…このままでは反映できません＝反映するなら、先に置き場（bank_master_stage・取込の番号 n）の名前・カナを補ってから select bank_master_weekly_apply(n); | 新しい店・銀行の名前かカナが一覧に無いとき。`apply` だけを流すとエラーになる（何も変わらない）。置き場の行に名前・カナを入れてから反映する（例＝2026-12-07 の 2351-051・054＝Box の `自動化\銀行マスタ\weekly_run3_apply_2026-12-07.sql`） |
| 　…このままでは反映できません | 今より古い一覧など。見送る |
| 取得元の一覧（…）の形が違うので止めました／ページの形が変わったので止めました | 取得元のページを見る。取得元が直れば次の週に自動で読む。作りが変わったままなら ClaudeCode へ（関数の直しが要る） |
| 毎週の確かめでエラーが出ました | 取得元に届かないなど。次の週にもう一度動く。続くなら ClaudeCode へ |
| n 日、毎週の確かめが動いていません | `select * from cron.job where jobname = 'bank-master-weekly';`・関数のログを見る |
| 取得元の一覧が n 日更新されていません | 取得元のページを見る（運営者の更新が止まっていないか） |

新しい一覧が出ると、前に止めたまま待っている一覧は自動で見送りになります（新しい一覧に前の変わりも入っているため）。

## 7. 値を変える・休む

```sql
update public.bank_master_weekly_setting set max_branch_changes = 200 where id = 1;
update public.bank_master_weekly_setting set enabled = false where id = 1;   -- 休む（見張りも見ない）
```

正式名を足すとき（取得元の名前と違う正式名で持つ銀行が増えたとき）:

```sql
insert into public.bank_name_override (bank_code, name, reason, created_by) values ('<銀行コード>', '<正式名>', '<理由>', '<名前>');
```

## 8. 止める・戻す

`supabase/bank_master_weekly.sql` の末尾。定時実行を止めるだけなら `select cron.unschedule('bank-master-weekly');`。

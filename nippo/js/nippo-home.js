/**
 * nippo-home.js - ホーム（見本 4-1）：書くものを選ぶ・自分の報告と返事・今日の記録
 */
const NpHome = {
  async show() {
    const my = NpApp.seq;
    NpUi.mount(NpUi.header('日報') + NpUi.loading());
    let h;
    try { h = await NpApi.home(); } catch (e) {
      if (NpApp.live(my)) NpUi.mount(NpUi.header('日報') + NpUi.failBox(e.message));
      return;
    }
    if (!NpApp.live(my)) return;
    const U = NpUtil;
    const recs = h.records.map((r) => '<div class="p-li"><span class="tm">' + U.hm(r.at) + '</span><span class="t"><b>'
      + (r.kind === 'nippo' ? '工事日報' : 'ヒヤリハット') + '</b><small>' + U.esc(r.siteName) + '</small></span>' + NpUi.pill(r.status) + '</div>').join('');
    NpUi.mount(NpUi.header('日報')
      + '<div class="p-bd">'
      + '<div class="p-date">' + U.jpDate(h.today) + '</div>'
      + '<div class="p-h1">書くものを選ぶ</div>'
      + '<button type="button" class="p-ent" data-a="go" data-to="#/nippo"><span class="p-ic">' + NpUi.icon('nippo') + '</span>'
      + '<span class="t"><b>工事日報</b><small>人工・作業内容・機械・明日の予定</small></span><span class="p-chev">›</span></button>'
      + '<div class="p-h2">ヒヤリハット</div>'
      + '<button type="button" class="p-ent" data-a="go" data-to="#/hiyari"><span class="p-ic red">' + NpUi.icon('torii') + '</span>'
      + '<span class="t"><b>ヒヤリハット神社</b><small>10秒報告。気づきを奉納する</small></span><span class="p-chev">›</span></button>'
      + '<button type="button" class="p-more" data-a="go" data-to="#/hiyari/jibun"><span>自分の報告と返事</span><span class="sp"></span>'
      + (h.newReplies > 0 ? NpUi.pill('返事 ' + h.newReplies, 'hot') : '') + '<span class="p-chev">›</span></button>'
      + '<div class="p-h2">今日の記録</div>'
      + '<div class="p-list">' + (recs || '<div class="p-li none">今日の記録は、まだありません。</div>') + '</div>'
      + '</div>');
  },
};

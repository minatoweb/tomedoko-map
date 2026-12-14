// データの読み書きをここに閉じ込める。
// 今はこの端末の中(localStorage)だけに保存する。みんなで共有するには、
// この Store の中身をサーバー(Supabase / Firebase など)の呼び出しに差し替える。
// 画面側(app.js)は Store の関数しか使わないので、差し替えても画面は変えなくてよい。
(function () {
  const K = { posts: 'tm.posts.v1', votes: 'tm.votes.v1', reports: 'tm.reports.v1', favs: 'tm.favs.v1' };

  function load(key, def) {
    try { const v = JSON.parse(localStorage.getItem(key)); return v ?? def; } catch { return def; }
  }
  function save(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; }
  }
  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // 投稿・サンプル・OSM のどれでも、確認数は spot.check {ok, ng, last} にまとめる
  function withVotes(spot, votes) {
    const v = votes[spot.id];
    const base = spot.check || { ok: 0, ng: 0, last: null };
    if (!v) return { ...spot, check: { ...base } };
    const last = [base.last, v.last].filter(Boolean).sort().pop() || null;
    return { ...spot, check: { ok: base.ok + v.ok, ng: base.ng + v.ng, last }, myVote: v.myDate === today() ? v.my : null };
  }

  window.Store = {
    async listSpots() {
      const votes = load(K.votes, {});
      const posts = load(K.posts, []);
      return [...(window.SAMPLE_SPOTS || []), ...posts].map(s => withVotes(s, votes));
    },

    decorate(spot) { return withVotes(spot, load(K.votes, {})); },

    async addSpot(spot) {
      const posts = load(K.posts, []);
      const s = { ...spot, id: 'u' + Date.now().toString(36), source: 'user', createdAt: today(), check: { ok: 0, ng: 0, last: null } };
      posts.push(s);
      if (!save(K.posts, posts)) {
        // 写真が大きすぎて入らないときは写真なしで保存
        delete s.photo; posts[posts.length - 1] = s;
        if (!save(K.posts, posts)) throw new Error('保存できませんでした(端末の保存容量)');
      }
      return withVotes(s, load(K.votes, {}));
    },

    // kind: 'ok'(正しい) / 'ng'(違っていた・閉鎖)。1つの場所につき1日1回まで。
    async vote(id, kind) {
      const votes = load(K.votes, {});
      const v = votes[id] || { ok: 0, ng: 0, last: null };
      if (v.myDate === today()) return { ok: false, msg: '今日はもう確認済みです' };
      v[kind] += 1; v.my = kind; v.myDate = today();
      if (kind === 'ok') v.last = today();
      votes[id] = v; save(K.votes, votes);
      return { ok: true };
    },

    async report(id, reason) {
      const r = load(K.reports, []);
      r.push({ id, reason, at: new Date().toISOString() });
      save(K.reports, r);
      return { ok: true };
    },

    // お気に入り。OSMの場所は毎回読み込み直すので、名前・位置・料金の控えも一緒に保存する。
    favorites() { return load(K.favs, []); },
    toggleFav(spot) {
      const f = load(K.favs, []);
      const i = f.findIndex(x => x.id === spot.id);
      if (i >= 0) { f.splice(i, 1); save(K.favs, f); return false; }
      const { myVote, check, photo, ...snap } = spot;
      f.push({ id: spot.id, at: today(), snap });
      save(K.favs, f);
      return true;
    },

    today,
  };
})();

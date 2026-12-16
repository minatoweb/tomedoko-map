(function () {
  const C = window.APP_CONFIG;
  const VEH = C.vehicles.filter(v => C.enableCar || v.key !== 'car');
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pref = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  // 選んでいる車種(veh)と停める時間(dur, 分)。料金の比較はこの2つで決まる。
  let veh = pref('tm.filter');
  if (!VEH.some(v => v.key === veh)) veh = VEH[0].key;
  let dur = Number(pref('tm.dur')) || C.defaultDuration;
  if (!C.durations.some(d => d.min === dur)) dur = C.defaultDuration;
  let spots = [], osmSpots = [], favIds = new Set(), selId = null, posting = null;
  let listMode = 'price', cardSort = pref('tm.cardSort') || 'price', me = null, hlId = null, skipCards = false;
  const mk = new Map();
  let cheapMin = null;

  // ---------- 地図 ----------
  const map = L.map('map', { zoomControl: false, maxZoom: 19, minZoom: 5 }).setView([C.start.lat, C.start.lng], C.start.zoom);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank">Leaflet</a>');
  addBaseMap();

  // Googleマップに近い白ベースの地図(ベクター地図)。描き終わるまでの数秒は、軽い地理院の淡色地図を上に重ねて見せておく。
  // ベクター地図が使えない・読み込めない端末では、地理院の淡色地図のまま使う。
  function addBaseMap() {
    const pale = L.tileLayer(C.fallbackTiles, { maxZoom: 18, maxNativeZoom: 18, zIndex: 10, attribution: C.fallbackAttribution }).addTo(map);
    const cv = document.createElement('canvas');
    const webgl = !!(cv.getContext('webgl2') || cv.getContext('webgl'));
    if (!webgl || !window.maplibregl || !L.maplibreGL) return;
    try {
      // 日本語の文字は端末のフォントで描く(文字データのダウンロードを省いて速くする)
      const gl = L.maplibreGL({ style: C.mapStyle, attribution: C.mapAttribution, localIdeographFontFamily: '"Hiragino Sans", "Noto Sans JP", sans-serif' }).addTo(map);
      const m = gl.getMaplibreMap();
      let ready = false;
      m.on('load', () => tuneStyle(m));
      m.once('idle', () => { ready = true; map.removeLayer(pale); });
      m.on('error', e => { if (!ready) console.warn('ベクター地図を読み込めませんでした', e && e.error); });
    } catch (e) { console.warn(e); }
  }
  // 地名を日本語にし、細かいお店のアイコンや道路番号を減らし、道路の色をGoogleマップ風に落ち着かせる
  const ROAD = [ // [レイヤー名に含まれる語, 道路の色, ふちの色]
    [/motorway/, '#f9d26b', '#e3ad45'],
    [/trunk_primary/, '#fdebb0', '#ecc66e'],
    [/secondary_tertiary|_link|street|minor|service/, '#ffffff', '#dadce0'],
  ];
  function tuneStyle(m) {
    for (const l of m.getStyle().layers) {
      try {
        if (l.type === 'line' && /^(road|bridge|tunnel)_/.test(l.id) && !/rail|path|pedestrian/.test(l.id)) {
          const r = ROAD.find(([re]) => re.test(l.id));
          if (r) m.setPaintProperty(l.id, 'line-color', /casing/.test(l.id) ? r[2] : r[1]);
          continue;
        }
        if (l.type !== 'symbol') continue;
        if (/shield/.test(l.id)) { m.setLayoutProperty(l.id, 'visibility', 'none'); continue; }
        const tf = m.getLayoutProperty(l.id, 'text-field');
        if (tf && JSON.stringify(tf).includes('name')) m.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:ja'], ['get', 'name']]);
        if (l['source-layer'] === 'poi' && !/transit|station|rail/.test(l.id)) m.setLayoutProperty(l.id, 'visibility', 'none');
      } catch {}
    }
  }

  // 近くのピンは1つの丸にまとめ、「何件・最安いくら〜」を出す
  const cluster = L.markerClusterGroup({
    showCoverageOnHover: false, maxClusterRadius: 46, disableClusteringAtZoom: 16, spiderfyOnMaxZoom: true,
    iconCreateFunction(c) {
      const ps = c.getAllChildMarkers().map(m => m.options.price).filter(p => p != null);
      const min = ps.length ? Math.min(...ps) : null;
      return L.divIcon({ className: 'clw', iconSize: [54, 54],
        html: `<div class="cl"><b>${c.getChildCount()}件</b>${min != null ? `<i>${esc(yen(min))}〜</i>` : ''}</div>` });
    },
  });
  map.addLayer(cluster);

  // ---------- 料金の計算 ----------
  function fmtMin(m) {
    if (m >= 1440 && m % 1440 === 0) return m === 1440 ? '1日' : `${m / 1440}日`;
    if (m >= 60 && m % 60 === 0) return `${m / 60}時間`;
    return `${m}分`;
  }
  const durLabel = d => (C.durations.find(x => x.min === d) || { label: fmtMin(d) }).label;
  const durPhrase = d => { const l = durLabel(d); return l.endsWith('以内') ? `${l}で停めると` : `${l}停めると`; };
  const yen = n => n === 0 ? '無料' : `¥${n.toLocaleString()}`;
  const isFree = p => p.yen === 0 && (p.max === 0 || p.max == null);

  // 料金ルール(最初の無料時間、何分ごとに何円、1日最大)から、d分停めたときの料金の目安を出す。
  // 1日を超える分は、2日目以降は無料時間なし・1日最大で頭打ちとして計算する。分からないときは null。
  function cost(p, d) {
    if (!p) return null;
    if (p.yen === 0 && (p.max === 0 || p.max == null)) return 0;
    if (p.yen == null || !p.unit) return null;
    if (p.unit >= 1440) return Math.ceil(d / p.unit) * p.yen;
    const cap = c => (p.max != null ? Math.min(c, p.max) : c);
    const first = Math.min(d, 1440), rest = d - first;
    let total = cap(Math.ceil(Math.max(0, first - (p.free || 0)) / p.unit) * p.yen);
    const fullDays = Math.floor(rest / 1440), rem = rest % 1440;
    total += fullDays * cap(Math.ceil(1440 / p.unit) * p.yen);
    if (rem) total += cap(Math.ceil(rem / p.unit) * p.yen);
    return total;
  }
  function priceRule(p) {
    if (!p || (p.yen == null && !isFree(p))) return '料金不明';
    if (isFree(p)) return '無料';
    const a = [];
    if (p.free > 0) a.push(`最初の${fmtMin(p.free)}無料`);
    if (p.unit === 1440) a.push(`1日 ${p.yen}円`);
    else if (p.unit) a.push(`${fmtMin(p.unit)}ごとに${p.yen}円`);
    else a.push(`${p.yen}円(時間の単位は不明)`);
    if (p.max != null && p.unit !== 1440) a.push(`1日最大 ${p.max}円`);
    return a.join(' / ');
  }

  // ---------- 状態 ----------
  function daysAgo(d) {
    if (!d) return null;
    const [y, m, dd] = d.split('-').map(Number);
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.round((t - new Date(y, m - 1, dd)) / 864e5);
  }
  // ok=確認済み / stale=確認が古い / ng=違う・閉鎖の報告が多い / new=未確認
  function status(s) {
    const c = s.check || {};
    if (c.ng > C.ngWarn && c.ng > c.ok) return 'ng';
    if (!c.ok) return 'new';
    return daysAgo(c.last) > C.staleDays ? 'stale' : 'ok';
  }
  const ST_LABEL = { ok: '確認済み', stale: '確認が古い', ng: '違う・閉鎖の報告あり', new: '未確認' };
  function agoText(s) {
    const a = daysAgo(s.check?.last);
    return a == null ? '' : a === 0 ? '今日確認' : `${a}日前に確認`;
  }

  const vehiclesOf = s => VEH.filter(v => s.vehicles && s.vehicles[v.key]);
  const visible = s => !!(s.vehicles && s.vehicles[veh]);

  function allSpots() {
    const list = [...spots, ...osmSpots.map(Store.decorate)];
    const ids = new Set(list.map(s => s.id));
    // お気に入りに入れたOSMの場所は、読み込み直さなくても出す
    for (const f of Store.favorites()) if (!ids.has(f.id)) list.push(Store.decorate(f.snap));
    return list;
  }
  const find = id => allSpots().find(s => s.id === id);
  // 距離は、現在地が分かれば現在地から、分からなければ地図の中心から測る
  const origin = () => me || map.getCenter();
  const dist = s => map.distance(origin(), [s.lat, s.lng]);
  const fmtDist = d => d < 1000 ? `${Math.round(d)}m` : `${(d / 1000).toFixed(1)}km`;
  const walk = d => `徒歩${Math.max(1, Math.round(d / 80))}分`;
  const away = d => me ? walk(d) : fmtDist(d);

  // ---------- 上の「条件」ボタン(車種と停める時間を1つにまとめる) ----------
  function renderBars() {
    $('#condV').textContent = VEH.find(v => v.key === veh).short;
    $('#condD').textContent = durLabel(dur);
  }
  function setVeh(k) { veh = k; setPref('tm.filter', k); }
  function setDur(d) { dur = d; setPref('tm.dur', String(d)); }

  // ---------- ピン ----------
  function inView(list) { const b = map.getBounds(); return list.filter(s => b.contains([s.lat, s.lng])); }
  function minOf(list) {
    const cs = list.filter(s => s._c != null && status(s) !== 'ng').map(s => s._c);
    return cs.length ? Math.min(...cs) : null;
  }
  function iconFor(s) {
    const st = status(s), fav = favIds.has(s.id) ? '<s>★</s>' : '';
    // 料金が分からない場所は小さな点にして、料金の分かるピンを目立たせる(選んだときだけ大きく出す)
    if (s._c == null && s.id !== selId && s.id !== hlId)
      return L.divIcon({ className: 'mkw', iconSize: [22, 22], iconAnchor: [11, 11], html: `<div class="pt st-${st}">${fav}</div>` });
    const cheap = s._c != null && s._c === cheapMin && st !== 'ng';
    const cls = ['mk', 'st-' + st, cheap && 'cheap', (s.id === selId || s.id === hlId) && 'sel'].filter(Boolean).join(' ');
    return L.divIcon({ className: 'mkw', iconSize: null, iconAnchor: [0, 0],
      html: `<div class="${cls}">${cheap ? '<u>最安</u>' : ''}${fav}<i></i><b>${esc(s._c == null ? '¥?' : yen(s._c))}</b></div>` });
  }
  function render() {
    favIds = new Set(Store.favorites().map(f => f.id));
    cluster.clearLayers(); mk.clear();
    const list = allSpots().filter(visible);
    for (const s of list) s._c = cost(s.vehicles[veh], dur);
    cheapMin = minOf(inView(list));
    const ms = list.map(s => {
      const m = L.marker([s.lat, s.lng], { icon: iconFor(s), title: s.name, price: s._c, zIndexOffset: s.id === selId ? 1000 : 0 });
      m.on('click', () => openDetail(s.id));
      m._spot = s; mk.set(s.id, m); return m;
    });
    cluster.addLayers(ms);
    renderCards();
  }
  // 地図を動かしたら「この範囲で最安」と下のカードを付け直す
  map.on('moveend', () => {
    const list = [...mk.values()].map(m => m._spot);
    const nm = minOf(inView(list));
    if (nm !== cheapMin) { cheapMin = nm; for (const m of mk.values()) m.setIcon(iconFor(m._spot)); }
    if (skipCards) { skipCards = false; return; } // カードを横にめくって地図が動いたときは、カードを作り直さない
    renderCards();
  });
  function reIcon(id) { const m = mk.get(id); if (m) { m.setIcon(iconFor(m._spot)); m.setZIndexOffset(id === selId || id === hlId ? 1000 : 0); } }

  // ---------- 下のカード(近くて安い順にすぐ比べられる) ----------
  function ranked(list, mode) {
    const items = list.map(s => ({ s, d: dist(s), c: s._c, ng: status(s) === 'ng' }));
    if (mode === 'price') items.sort((a, b) => (a.ng - b.ng) || ((a.c == null) - (b.c == null)) || (a.c - b.c) || (a.d - b.d));
    else items.sort((a, b) => a.d - b.d);
    return items;
  }
  function renderCards() {
    if (hlId) { const o = hlId; hlId = null; reIcon(o); }
    const all = [...mk.values()].map(m => m._spot);
    let pool = inView(all), where = 'この範囲';
    // 現在地が分かっていて近く(徒歩15分以内)にあれば、そこに絞る
    if (me) { const near = pool.filter(s => dist(s) <= 1200); if (near.length) { pool = near; where = '徒歩15分以内'; } }
    const items = ranked(pool, cardSort).slice(0, 12);
    const vl = VEH.find(v => v.key === veh).short;
    $('#cTitle').innerHTML = items.length
      ? `${esc(where)} ${pool.length}件 <span class="sorts"><button class="${cardSort === 'price' ? 'on' : ''}" data-s="price">安い順</button><button class="${cardSort === 'near' ? 'on' : ''}" data-s="near">近い順</button></span>`
      : `${esc(vl)}の駐輪場がこの範囲にありません`;
    $('#cTrack').innerHTML = items.map(({ s, d, c }, i) => {
      const p = s.vehicles[veh], st = status(s);
      return `<button class="card${s.id === selId ? ' sel' : ''}" data-id="${esc(s.id)}">
        <span class="ctop"><b class="cpr${c === 0 ? ' free' : ''}">${c == null ? '¥?' : esc(yen(c))}</b>${cardSort === 'price' && i === 0 && c != null ? '<em>最安</em>' : ''}<span class="cdist">${esc(away(d))}</span></span>
        <span class="cnm">${favIds.has(s.id) ? '<s>★</s>' : ''}${esc(s.name)}</span>
        <span class="cmeta"><i class="dot st-${st}"></i>${ST_LABEL[st]} ・ ${p.cap != null ? esc(p.cap) + '台' : '台数?'}</span>
      </button>`;
    }).join('') || `<p class="cempty">地図を動かすか、縮小してください</p>`;
    // 先頭のカードとそのピンを青で結びつけて見せる
    const first = $('#cTrack .card');
    if (first) { first.classList.add('sel'); hlId = first.dataset.id; reIcon(hlId); }
    $('#cTrack').scrollLeft = 0;
  }
  $('#cTitle').onclick = e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    cardSort = b.dataset.s; setPref('tm.cardSort', cardSort); renderCards();
  };
  // カードを横にめくると、そのカードの駐輪場のピンを青く光らせる(見えていなければ地図を寄せる)
  let swipeT = null;
  $('#cTrack').addEventListener('scroll', () => {
    clearTimeout(swipeT);
    swipeT = setTimeout(() => {
      const tr = $('#cTrack'), cards = [...tr.querySelectorAll('.card')];
      if (!cards.length) return;
      const x = tr.scrollLeft + 12;
      const c = cards.reduce((a, b) => Math.abs(b.offsetLeft - x) < Math.abs(a.offsetLeft - x) ? b : a);
      cards.forEach(k => k.classList.toggle('sel', k === c));
      const id = c.dataset.id; if (id === hlId) return;
      const old = hlId; hlId = id; if (old) reIcon(old); reIcon(id);
      const s = mk.get(id)?._spot;
      if (s && !map.getBounds().pad(-0.15).contains([s.lat, s.lng])) { skipCards = true; map.panTo([s.lat, s.lng]); }
    }, 120);
  }, { passive: true });
  $('#cTrack').onclick = e => {
    const b = e.target.closest('.card'); if (!b) return;
    const s = find(b.dataset.id); if (!s) return;
    map.setView([s.lat, s.lng], Math.max(map.getZoom(), 16)); openDetail(s.id);
  };

  // ---------- 下から出るシート ----------
  function openSheet(html, kind) {
    $('#sheetBody').innerHTML = html; $('#sheet').hidden = false; $('#sheet').scrollTop = 0;
    $('#sheet').dataset.kind = kind || '';
    document.body.classList.add('sheet-open');
  }
  function closeSheet() {
    if ($('#sheet').hidden) return;
    $('#sheet').hidden = true; $('#sheetBody').innerHTML = ''; document.body.classList.remove('sheet-open');
    const old = selId; selId = null; if (old) reIcon(old);
    renderCards();
  }
  $('#sheetClose').onclick = closeSheet;
  // 地図をタップしたら下の画面を閉じる(最初の条件選びの画面だけは閉じない)
  map.on('click', () => { if (!['setup', 'form'].includes($('#sheet').dataset.kind)) closeSheet(); });

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2600);
  }

  // ---------- 詳細(大事なことだけ。細かい情報は「くわしく」の中) ----------
  function openDetail(id) {
    const s = find(id); if (!s) return;
    if (hlId && hlId !== id) { const o = hlId; hlId = null; reIcon(o); } // カードで光らせていたピンは消す
    const old = selId; selId = id; if (old && old !== id) reIcon(old); reIcon(id);
    const st = status(s), c = s.check, fav = favIds.has(s.id);
    const tag = s.source === 'osm' ? '<span class="tag">OSM</span>' : s.sample ? '<span class="tag smp">サンプル(架空)</span>' : s.source === 'user' ? '<span class="tag">あなたの投稿</span>' : '';
    const p = s.vehicles[veh], vl = VEH.find(v => v.key === veh).short, my = cost(p, dur), d = dist(s);
    const others = vehiclesOf(s).filter(v => v.key !== veh).map(v => {
      const q = s.vehicles[v.key], cc = cost(q, dur);
      return `<tr><th>${esc(v.short)}</th><td class="num">${cc == null ? '?' : esc(yen(cc))}</td><td class="num">${q.cap != null ? esc(q.cap) + '台' : '—'}</td><td class="rule">${esc(priceRule(q))}</td></tr>`;
    }).join('');
    openSheet(`
      <div class="dh"><h2>${esc(s.name)}</h2><button class="staric${fav ? ' on' : ''}" data-act="fav" aria-pressed="${fav}" aria-label="お気に入り">${fav ? '★' : '☆'}</button></div>
      <p class="status"><i class="dot st-${st}"></i>${ST_LABEL[st]}${agoText(s) ? ' ・ ' + esc(agoText(s)) : ''} ${tag}</p>
      ${p ? `<div class="dprice"><b class="${my === 0 ? 'free' : ''}">${my == null ? '料金不明' : esc(yen(my))}</b><span>${esc(vl)}を${esc(durPhrase(dur))}</span></div>
      <p class="dmeta"><span>${p.cap != null ? esc(p.cap) + '台' : '台数不明'}</span><span>${esc(away(d))}${me ? `(${esc(fmtDist(d))})` : ''}</span>${s.hours ? `<span>${esc(s.hours)}</span>` : ''}</p>
      ${isFree(p) ? '' : `<p class="rule1">${esc(priceRule(p))}</p>`}` : `<p class="dprice none">${esc(vl)}は停められません</p>`}
      <a class="primary btn wide" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}&travelmode=walking">ここまでの道順</a>
      <div class="verify">
        <span class="q">情報は正しかった?</span>
        <button class="good" data-act="ok">正しい</button>
        <button class="bad" data-act="ng">違う</button>
      </div>
      ${s.myVote ? `<p class="hint">今日は「${s.myVote === 'ok' ? '正しい' : '違う'}」で確認しました。</p>` : ''}
      <div class="ngr" hidden>
        <p class="hint">何が違っていましたか?(複数可)</p>
        <div class="reasons">${['閉鎖していた', '料金が違う', '台数が違う', '場所がずれている', 'この車種は停められない'].map(r => `<label><input type="checkbox" value="${r}">${r}</label>`).join('')}</div>
        <button class="primary" data-act="ngsend">送る</button>
      </div>
      <details class="more2"><summary>くわしく</summary>
        ${others ? `<table class="vt"><caption>ほかの車種(${esc(durLabel(dur))})</caption><tbody>${others}</tbody></table>` : ''}
        ${s.note ? `<p><span class="k">メモ</span>${esc(s.note)}</p>` : ''}
        ${s.photo ? `<img class="photo" alt="料金看板の写真" src="${esc(s.photo)}">` : ''}
        <p class="hint">確認した人: 正しい ${esc(c.ok)}人 ・ 違う ${esc(c.ng)}人${c.last ? ` ・ 最終確認 ${esc(c.last)}` : ''}</p>
        <p class="minor">${s.osmUrl ? `<a target="_blank" rel="noopener" href="${esc(s.osmUrl)}">OpenStreetMapで見る</a>` : ''}<button class="linkbtn" data-act="report">不適切な投稿を通報</button></p>
        ${s.source === 'osm' ? '<p class="hint">データ: © OpenStreetMap contributors(ODbL)</p>' : ''}
      </details>`, 'detail');

    const body = $('#sheetBody');
    body.querySelector('[data-act=fav]').onclick = () => {
      const on = Store.toggleFav(s); favIds = new Set(Store.favorites().map(f => f.id));
      reIcon(s.id); toast(on ? 'お気に入りに入れました' : 'お気に入りから外しました'); openDetail(s.id);
    };
    body.querySelector('[data-act=ok]').onclick = () => doVote(s.id, 'ok');
    body.querySelector('[data-act=ng]').onclick = () => { body.querySelector('.ngr').hidden = false; };
    body.querySelector('[data-act=ngsend]').onclick = async () => {
      const reasons = [...body.querySelectorAll('.ngr input:checked')].map(i => i.value);
      if (reasons.length) await Store.report(s.id, 'ng:' + reasons.join(','));
      doVote(s.id, 'ng');
    };
    body.querySelector('[data-act=report]').onclick = async () => { await Store.report(s.id, 'abuse'); toast('通報しました。確認します'); };
  }

  async function doVote(id, kind) {
    const r = await Store.vote(id, kind);
    if (!r.ok) { toast(r.msg); return; }
    await reload();
    toast(kind === 'ok' ? 'ありがとうございます。確認済みにしました' : 'ありがとうございます。報告を受け付けました');
    openDetail(id);
  }

  // ---------- 一覧(安い順 / 近い順 / お気に入り) ----------
  function openList(mode = listMode) {
    listMode = mode;
    const vl = VEH.find(v => v.key === veh).short;
    let pool, note;
    if (mode === 'fav') {
      pool = Store.favorites().map(f => find(f.id) || Store.decorate(f.snap));
      for (const s of pool) s._c = cost(s.vehicles?.[veh], dur);
      note = pool.length ? `${pool.length}件 ・ ${vl}で${durLabel(dur)}` : '';
    } else {
      const vis = [...mk.values()].map(m => m._spot);
      pool = inView(vis);
      note = `表示中の範囲 ${pool.length}件 ・ ${vl}で${durLabel(dur)}`;
      if (!pool.length) { pool = vis.sort((a, b) => dist(a) - dist(b)).slice(0, 20); note = `近い${pool.length}件 ・ ${vl}で${durLabel(dur)}`; }
    }
    const items = ranked(pool, mode === 'price' ? 'price' : 'near');
    const tab = (m, t) => `<button class="tab${m === mode ? ' on' : ''}" data-m="${m}" aria-pressed="${m === mode}">${t}</button>`;
    const empty = mode === 'fav'
      ? '<li class="empty">まだお気に入りはありません。駐輪場の詳細で☆を押すと、ここに並びます。</li>'
      : '<li class="empty">この車種の駐輪場はまだありません。＋から投稿できます。</li>';
    openSheet(`
      <div class="tabs">${tab('price', '安い順')}${tab('near', '近い順')}${tab('fav', '★ お気に入り')}</div>
      <p class="hint">${esc(note)}</p>
      <ol class="list">${items.map(({ s, d, c }, i) => {
        const p = s.vehicles?.[veh];
        return `<li><button data-id="${esc(s.id)}">
          <span class="rk">${mode === 'price' && c != null ? i + 1 : ''}</span>
          <span class="nm">${favIds.has(s.id) ? '<s>★</s>' : ''}${esc(s.name)}</span>
          <b class="pr${c === 0 ? ' free' : ''}">${!p ? '—' : c == null ? '¥?' : esc(yen(c))}</b>
          <span class="meta"><i class="dot st-${status(s)}"></i>${esc(away(d))} ・ ${!p ? esc(vl) + 'は不可' : p.cap != null ? esc(p.cap) + '台' : '台数?'}</span></button></li>`;
      }).join('') || empty}</ol>
      <p class="legend"><i class="dot st-ok"></i>確認済み <i class="dot st-stale"></i>確認が古い <i class="dot st-new"></i>未確認</p>`, 'list');
    const body = $('#sheetBody');
    body.querySelectorAll('.tab').forEach(b => b.onclick = () => openList(b.dataset.m));
    body.querySelectorAll('[data-id]').forEach(b => b.onclick = () => {
      const s = find(b.dataset.id); map.setView([s.lat, s.lng], Math.max(map.getZoom(), 16)); openDetail(s.id);
    });
  }

  // ---------- 条件(車種と停める時間)を選ぶ画面。初回は自動で開く ----------
  // 押したらすぐ反映。時間を押したら地図に戻る(決定ボタンは無し)。
  function openCond(first) {
    openSheet(`
      <h2>${first ? '何で、どのくらい停めますか?' : '条件を変える'}</h2>
      <p class="hint">${first ? '時間を選ぶと、近くの駐輪場をその時間の料金で比べて表示します。' : '時間を選ぶと地図に戻ります。'}</p>
      <p class="k2">車種</p><div class="seg2" id="suV">${VEH.map(x => `<button class="sg${x.key === veh ? ' on' : ''}" data-k="${x.key}" aria-pressed="${x.key === veh}">${esc(x.short)}</button>`).join('')}</div>
      <p class="k2">停める時間</p><div class="durs" id="suD">${C.durations.map(x => `<button class="du${x.min === dur && !first ? ' on' : ''}" data-d="${x.min}" aria-pressed="${x.min === dur}">${esc(x.label)}</button>`).join('')}</div>`, first ? 'setup' : 'cond');
    $('#suV').onclick = e => {
      const b = e.target.closest('.sg'); if (!b) return;
      setVeh(b.dataset.k); renderBars(); render();
      $('#suV').querySelectorAll('.sg').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    };
    $('#suD').onclick = e => {
      const b = e.target.closest('.du'); if (!b) return;
      setDur(Number(b.dataset.d)); setPref('tm.seen', '1'); renderBars(); render();
      $('#sheet').dataset.kind = ''; closeSheet();
      if (first) locate(true);
    };
  }

  // 下の画面は、下に引っぱっても閉じられる
  (() => {
    const sh = $('#sheet'); let y0 = null;
    sh.addEventListener('touchstart', e => { y0 = sh.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
    sh.addEventListener('touchmove', e => {
      if (y0 == null) return;
      const dy = e.touches[0].clientY - y0;
      if (dy > 0) sh.style.transform = `translateY(${dy}px)`;
    }, { passive: true });
    sh.addEventListener('touchend', e => {
      if (y0 == null) return;
      const dy = e.changedTouches[0].clientY - y0; y0 = null; sh.style.transform = '';
      if (dy > 90 && !['setup', 'form'].includes(sh.dataset.kind)) closeSheet();
    });
  })();

  // ---------- 現在地 ----------
  let meDot = null, meRing = null;
  function locate(fly) {
    if (!navigator.geolocation) { if (fly) toast('この端末では現在地を使えません'); return; }
    navigator.geolocation.getCurrentPosition(p => {
      me = L.latLng(p.coords.latitude, p.coords.longitude);
      const acc = Math.min(p.coords.accuracy || 50, 300);
      if (!meDot) {
        meRing = L.circle(me, { radius: acc, stroke: false, fillColor: '#1a73e8', fillOpacity: .12, interactive: false }).addTo(map);
        meDot = L.circleMarker(me, { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(map);
      } else { meDot.setLatLng(me); meRing.setLatLng(me).setRadius(acc); }
      if (fly) map.setView(me, 16); else renderCards();
    }, () => { if (fly) toast('現在地を取得できませんでした。地図の中心からの距離で表示します'); },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  }

  // ---------- 投稿 ----------
  function startPost() { closeSheet(); $('#crosshair').hidden = false; document.body.classList.add('picking'); }
  function endPick() { $('#crosshair').hidden = true; document.body.classList.remove('picking'); }
  $('#btnCrossCancel').onclick = endPick;
  $('#btnCrossOk').onclick = () => { posting = map.getCenter(); endPick(); openForm(); };

  const UNITS = [[30, '30分'], [60, '1時間'], [120, '2時間'], [360, '6時間'], [720, '12時間'], [1440, '1日(1回)']];
  function openForm() {
    openSheet($('#tplForm').innerHTML, 'form');
    $('#formPos').textContent = `${posting.lat.toFixed(5)}, ${posting.lng.toFixed(5)}`;
    $('#vehRows').innerHTML = VEH.map(v => `
      <div class="vr" data-k="${v.key}">
        <label class="vcheck"><input type="checkbox" name="v_${v.key}"${v.key === veh ? ' checked' : ''}> ${esc(v.label)}</label>
        <div class="vf"${v.key === veh ? '' : ' hidden'}>
          <label>台数<input type="number" inputmode="numeric" min="0" name="cap_${v.key}" placeholder="約"></label>
          <label><input type="checkbox" name="free_${v.key}"> 無料</label>
          <label>最初の無料<input type="number" inputmode="numeric" min="0" name="fm_${v.key}" placeholder="分"></label>
          <label>単位<select name="unit_${v.key}">${UNITS.map(([m, t]) => `<option value="${m}"${m === 60 ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
          <label>ごとに<input type="number" inputmode="numeric" min="0" name="yen_${v.key}" placeholder="円"></label>
          <label>1日最大<input type="number" inputmode="numeric" min="0" name="max_${v.key}" placeholder="円"></label>
        </div>
      </div>`).join('');
    const f = $('#postForm');
    f.querySelectorAll('.vcheck input').forEach(cb => cb.onchange = () => { cb.closest('.vr').querySelector('.vf').hidden = !cb.checked; });
    $('#formCancel').onclick = closeSheet;
    f.onsubmit = async e => {
      e.preventDefault();
      const fd = new FormData(f), num = k => { const v = fd.get(k); return v === '' || v == null ? null : Number(v); };
      const vehicles = {};
      for (const v of VEH) {
        if (!fd.get('v_' + v.key)) continue;
        vehicles[v.key] = fd.get('free_' + v.key)
          ? { cap: num('cap_' + v.key), free: 0, unit: 1440, yen: 0, max: 0 }
          : { cap: num('cap_' + v.key), free: num('fm_' + v.key) || 0, unit: num('unit_' + v.key), yen: num('yen_' + v.key), max: num('max_' + v.key) };
      }
      if (!Object.keys(vehicles).length) { toast('停められる車種を1つ以上選んでください'); return; }
      const file = fd.get('photo');
      let photo = null;
      if (file && file.size) { try { photo = await shrink(file); } catch { toast('写真を読み込めませんでした。写真なしで投稿します'); } }
      try {
        const s = await Store.addSpot({ name: fd.get('name').trim(), lat: posting.lat, lng: posting.lng, hours: fd.get('hours').trim(), note: fd.get('note').trim(), vehicles, photo });
        await reload(); toast('投稿しました。誰かが確認するまで「未確認」と表示されます'); openDetail(s.id);
      } catch (err) { toast(err.message); }
    };
  }
  // 写真は長辺800pxのJPEGに縮めて保存する
  function shrink(file) {
    return new Promise((ok, ng) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const r = Math.min(1, 800 / Math.max(img.width, img.height));
        const cv = document.createElement('canvas'); cv.width = img.width * r; cv.height = img.height * r;
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
        ok(cv.toDataURL('image/jpeg', 0.7));
      };
      img.onerror = ng; img.src = url;
    });
  }

  // ---------- ボタン ----------
  $('#btnCond').onclick = () => openCond(false);
  $('#btnAdd').onclick = startPost;
  $('#btnList').onclick = () => openList(cardSort === 'near' ? 'near' : 'price');
  $('#btnLocate').onclick = () => locate(true);

  // ---------- OSMの自動読み込み ----------
  // ボタンを置かず、ある程度拡大したら表示範囲の分を自動で読み込む。一度読んだ範囲は読み直さない。
  const osmDone = []; let osmTimer = null, osmBusy = false, osmFailed = false;
  map.on('moveend', () => {
    clearTimeout(osmTimer);
    if (map.getZoom() < C.osmMinZoom || osmBusy) return;
    osmTimer = setTimeout(async () => {
      const b = map.getBounds();
      if (osmDone.some(d => d.contains(b))) return;
      const area = b.pad(0.4); osmBusy = true;
      try {
        const got = await OSM.load(area);
        osmDone.push(area);
        const ids = new Set(osmSpots.map(s => s.id));
        const add = got.filter(s => !ids.has(s.id));
        if (add.length) { osmSpots.push(...add); render(); if (selId) reIcon(selId); }
      } catch { if (!osmFailed) { osmFailed = true; toast('OpenStreetMapのデータを読み込めませんでした'); } }
      finally { osmBusy = false; }
    }, 700);
  });

  async function reload() { spots = await Store.listSpots(); render(); }
  renderBars();
  reload().then(async () => {
    if (!pref('tm.seen')) { openCond(true); return; }
    // 前に現在地を許可していれば、開いたときに現在地へ移動する
    try { const p = await navigator.permissions?.query({ name: 'geolocation' }); if (p && p.state === 'granted') locate(true); } catch {}
    map.fire('moveend');
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();

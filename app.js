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
  let spots = [], osmSpots = [], favIds = new Set(), selId = null, posting = null, listMode = 'price';
  const mk = new Map();
  let cheapMin = null;

  // ---------- 地図 ----------
  const map = L.map('map', { zoomControl: false }).setView([C.start.lat, C.start.lng], C.start.zoom);
  if (matchMedia('(min-width: 700px)').matches) L.control.zoom({ position: 'bottomleft' }).addTo(map);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, subdomains: 'abc',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  // 近くのピンは1つの丸にまとめ、「何件・最安いくら〜」を出す
  const cluster = L.markerClusterGroup({
    showCoverageOnHover: false, maxClusterRadius: 50, disableClusteringAtZoom: 16, spiderfyOnMaxZoom: true,
    iconCreateFunction(c) {
      const ps = c.getAllChildMarkers().map(m => m.options.price).filter(p => p != null);
      const min = ps.length ? Math.min(...ps) : null;
      return L.divIcon({ className: 'clw', iconSize: [62, 62],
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
  const durLabel = d => (C.durations.find(x => x.min === d) || { label: fmtMin(d) + '以内' }).label;
  const yen = n => n === 0 ? '無料' : `¥${n.toLocaleString()}`;
  const isFree = p => p.yen === 0 && (p.max === 0 || p.max == null);

  // 料金ルール(最初の無料時間、何分ごとに何円、1日最大)から、d分停めたときの料金の目安を出す。
  // 1日を超える分は、2日目以降は無料時間なし・1日最大で頭打ちとして計算する。分からないときは null。
  function cost(p, d) {
    if (!p) return null;
    if (p.yen === 0 && (p.max === 0 || p.max == null) && p.yen != null) return 0;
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
  const dist = s => map.distance(map.getCenter(), [s.lat, s.lng]);
  const fmtDist = d => d < 1000 ? `${Math.round(d)}m` : `${(d / 1000).toFixed(1)}km`;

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
    const p = s.vehicles[veh], st = status(s);
    const cheap = s._c != null && s._c === cheapMin && status(s) !== 'ng';
    // 料金が分からない場所は小さな点にして、料金の分かるピンを目立たせる(選んだときだけ大きく出す)
    if (s._c == null && s.id !== selId)
      return L.divIcon({ className: 'mkw', iconSize: [22, 22], iconAnchor: [11, 11], html: `<div class="pt st-${st}">${favIds.has(s.id) ? '<s>★</s>' : ''}</div>` });
    const cls = ['mk', 'st-' + st, cheap && 'cheap', s.id === selId && 'sel', s._c == null && 'unk'].filter(Boolean).join(' ');
    return L.divIcon({ className: 'mkw', iconSize: null, iconAnchor: [0, 0],
      html: `<div class="${cls}">${cheap ? '<u>最安</u>' : ''}${favIds.has(s.id) ? '<s>★</s>' : ''}<b>${esc(s._c == null ? '¥?' : yen(s._c))}</b><i>${p.cap != null ? esc(p.cap) + '台' : '台数?'}</i></div>` });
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
    summary();
  }
  // 地図を動かしたら「この範囲で最安」を付け直す
  map.on('moveend', () => {
    const list = [...mk.values()].map(m => m._spot);
    const nm = minOf(inView(list));
    if (nm !== cheapMin) { cheapMin = nm; for (const m of mk.values()) m.setIcon(iconFor(m._spot)); }
    summary();
  });
  function summary() {
    const list = inView([...mk.values()].map(m => m._spot));
    const vl = VEH.find(v => v.key === veh).short;
    $('#sumTop').textContent = list.length ? `この範囲 ${list.length}件 ・ ${vl} ・ ${durLabel(dur)}` : `${vl}で停められる場所`;
    $('#sumMin').textContent = cheapMin != null ? `最安 ${yen(cheapMin)}` : (list.length ? '料金不明' : 'この範囲にはありません');
  }
  function reIcon(id) { const m = mk.get(id); if (m) { m.setIcon(iconFor(m._spot)); m.setZIndexOffset(id === selId ? 1000 : 0); } }

  // ---------- 下から出るシート ----------
  function openSheet(html) {
    $('#sheetBody').innerHTML = html; $('#sheet').hidden = false; $('#sheet').scrollTop = 0;
    document.body.classList.add('sheet-open');
  }
  function closeSheet() {
    $('#sheet').hidden = true; $('#sheetBody').innerHTML = ''; document.body.classList.remove('sheet-open');
    const old = selId; selId = null; if (old) reIcon(old);
  }
  $('#sheetClose').onclick = closeSheet;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2600);
  }

  // ---------- 詳細 ----------
  function openDetail(id) {
    const s = find(id); if (!s) return;
    const old = selId; selId = id; if (old && old !== id) reIcon(old); reIcon(id);
    const st = status(s), c = s.check, ago = daysAgo(c.last), fav = favIds.has(s.id);
    const src = s.source === 'osm' ? '<span class="tag osm">OSMより</span>' : s.sample ? '<span class="tag smp">サンプル(架空)</span>' : s.source === 'user' ? '<span class="tag usr">あなたの投稿</span>' : '';
    const p = s.vehicles[veh], vl = VEH.find(v => v.key === veh).label, my = cost(p, dur);
    const pbox = p
      ? `<div class="pbox"><span>${esc(vl)}を${esc(durLabel(dur))}で停めると</span><b>${my == null ? '料金不明' : esc(yen(my))}</b><small>${esc(priceRule(p))}${my != null && my > 0 ? '(時間いっぱい停めた場合の目安)' : ''}</small></div>`
      : `<div class="pbox none"><span>${esc(vl)}は停められません</span></div>`;
    const rows = vehiclesOf(s).map(v => {
      const q = s.vehicles[v.key], cc = cost(q, dur);
      return `<tr${v.key === veh ? ' class="hl"' : ''}><th>${esc(v.short)}</th><td class="num">${q.cap != null ? esc(q.cap) + '台' : '—'}</td><td class="num"><b>${cc == null ? '?' : esc(yen(cc))}</b></td><td class="rule">${esc(priceRule(q))}</td></tr>`;
    }).join('');
    const checkLine = c.last ? `最終確認 ${esc(c.last)}(${ago === 0 ? '今日' : esc(ago) + '日前'})` : 'まだ誰も確認していません';
    const mine = s.myVote ? `<p class="hint">今日は「${s.myVote === 'ok' ? '正しかった' : '違っていた'}」で確認しました。</p>` : '';
    openSheet(`
      <div class="dh"><h2>${esc(s.name)}</h2><button class="star${fav ? ' on' : ''}" data-act="fav" aria-pressed="${fav}">${fav ? '★ お気に入り' : '☆ お気に入り'}</button></div>
      <p class="status st-${st}"><span class="dot"></span>${ST_LABEL[st]} ・ ${checkLine} ${src}</p>
      ${pbox}
      <table class="vt"><thead><tr><th>車種</th><th class="num">台数</th><th class="num">${esc(durLabel(dur))}</th><th>料金のきまり</th></tr></thead><tbody>${rows}</tbody></table>
      ${s.hours ? `<p><span class="k">営業時間</span>${esc(s.hours)}</p>` : ''}
      ${s.note ? `<p><span class="k">メモ</span>${esc(s.note)}</p>` : ''}
      ${s.photo ? `<img class="photo" alt="料金看板の写真" src="${esc(s.photo)}">` : ''}
      <div class="verify">
        <p class="q">この情報は正しかったですか?<small>正しい ${esc(c.ok)}人 ・ 違っていた ${esc(c.ng)}人</small></p>
        <div class="row">
          <button class="good" data-act="ok">正しかった</button>
          <button class="bad" data-act="ng">違っていた・閉鎖</button>
        </div>
        ${mine}
        <div class="ngr" hidden>
          <p class="hint">何が違っていましたか?(複数可)</p>
          <div class="reasons">${['閉鎖していた', '料金が違う', '台数が違う', '場所がずれている', 'この車種は停められない'].map(r => `<label><input type="checkbox" value="${r}">${r}</label>`).join('')}</div>
          <button class="primary" data-act="ngsend">送る</button>
        </div>
      </div>
      <div class="row links">
        <a class="ghost btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}">ここまでの道順</a>
        <details class="more"><summary class="ghost btn">その他</summary><div class="menu">
          ${s.osmUrl ? `<a target="_blank" rel="noopener" href="${esc(s.osmUrl)}">OpenStreetMapで見る</a>` : ''}
          <button data-act="report">不適切な投稿を通報</button>
        </div></details>
      </div>
      ${s.source === 'osm' ? '<p class="hint">データ: © OpenStreetMap contributors(ODbL)</p>' : ''}`);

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

  // ---------- 比較リスト(安い順 / 近い順 / お気に入り) ----------
  function openList(mode = listMode) {
    listMode = mode;
    const vl = VEH.find(v => v.key === veh).short;
    let pool, note;
    if (mode === 'fav') {
      pool = Store.favorites().map(f => find(f.id) || Store.decorate(f.snap));
      note = pool.length ? `${pool.length}件 ・ ${vl}で${durLabel(dur)}の料金` : '';
    } else {
      const vis = allSpots().filter(visible);
      pool = inView(vis);
      note = `表示中の範囲 ${pool.length}件 ・ ${vl}を${durLabel(dur)}で停めた場合`;
      if (!pool.length) { pool = vis.sort((a, b) => dist(a) - dist(b)).slice(0, 20); note = `表示範囲に無いので、近い${pool.length}件 ・ ${vl}で${durLabel(dur)}`; }
    }
    const items = pool.map(s => ({ s, d: dist(s), c: cost(s.vehicles?.[veh], dur), ng: status(s) === 'ng' }));
    if (mode === 'price') items.sort((a, b) => (a.ng - b.ng) || ((a.c == null) - (b.c == null)) || (a.c - b.c) || (a.d - b.d));
    else items.sort((a, b) => a.d - b.d);
    const tab = (m, t) => `<button class="tab${m === mode ? ' on' : ''}" data-m="${m}" aria-pressed="${m === mode}">${t}</button>`;
    const empty = mode === 'fav'
      ? '<li class="empty">まだお気に入りはありません。駐輪場の詳細で「☆ お気に入り」を押すと、ここに並びます。</li>'
      : '<li class="empty">この車種の駐輪場はまだありません。投稿してみませんか?</li>';
    openSheet(`
      <div class="tabs">${tab('price', '安い順')}${tab('near', '近い順')}${tab('fav', '★ お気に入り')}</div>
      <p class="hint">${esc(note)}</p>
      <ol class="list">${items.map(({ s, d, c }, i) => {
        const p = s.vehicles?.[veh];
        return `<li><button data-id="${esc(s.id)}">
          <span class="rk">${mode === 'price' && c != null ? i + 1 : ''}</span>
          <span class="nm">${favIds.has(s.id) ? '<s>★</s>' : ''}${esc(s.name)}</span>
          <b class="pr${c === 0 ? ' free' : ''}">${!p ? '—' : c == null ? '¥?' : esc(yen(c))}</b>
          <span class="meta"><span class="dot st-${status(s)}"></span>${ST_LABEL[status(s)]} ・ ${fmtDist(d)} ・ ${!p ? esc(vl) + 'は不可' : p.cap != null ? esc(p.cap) + '台' : '台数?'}</span></button></li>`;
      }).join('') || empty}</ol>
      <p class="legend"><span class="lg ok"></span>確認済み <span class="lg stale"></span>確認が古い <span class="lg new"></span>未確認 <span class="lg cheap"></span>この範囲で最安</p>`);
    const body = $('#sheetBody');
    body.querySelectorAll('.tab').forEach(b => b.onclick = () => openList(b.dataset.m));
    body.querySelectorAll('[data-id]').forEach(b => b.onclick = () => {
      const s = find(b.dataset.id); map.setView([s.lat, s.lng], Math.max(map.getZoom(), 16)); openDetail(s.id);
    });
  }

  // ---------- 条件(車種と停める時間)を選ぶ画面。初回は自動で開く ----------
  function openCond(first) {
    let v = veh, i = Math.max(0, C.durations.findIndex(x => x.min === dur));
    const D = C.durations, last = D.length - 1;
    openSheet(`
      <h2>${first ? '何で、どのくらい停めますか?' : '条件を変える'}</h2>
      ${first ? '<p class="hint">選んだ時間で、駐輪場ごとの料金を比べて表示します。あとで画面の上からいつでも変えられます。</p>' : ''}
      <p class="k2">車種</p><div class="seg2" id="suV">${VEH.map(x => `<button class="sg${x.key === v ? ' on' : ''}" data-k="${x.key}" aria-pressed="${x.key === v}">${esc(x.short)}</button>`).join('')}</div>
      <p class="k2">停める時間 <b class="durout" id="suOut">${esc(D[i].label)}</b></p>
      <input type="range" class="range" id="suR" min="0" max="${last}" step="1" value="${i}" aria-label="停める時間" aria-valuetext="${esc(D[i].label)}">
      <div class="ticks"><span>${esc(D[0].label.replace('以内', ''))}</span><span>${esc(D[last].label.replace('以内', ''))}</span></div>
      <button class="primary wide" id="suGo">この条件で見る</button>
      ${first ? '<p class="legend"><span class="lg ok"></span>確認済み <span class="lg stale"></span>確認が古い <span class="lg new"></span>未確認 <span class="lg cheap"></span>この範囲で最安 <span class="pt st-new lgpt"></span>料金不明</p>' : ''}`);
    $('#suV').onclick = e => {
      const b = e.target.closest('.sg'); if (!b) return; v = b.dataset.k;
      $('#suV').querySelectorAll('.sg').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    };
    $('#suR').oninput = e => { i = Number(e.target.value); $('#suOut').textContent = D[i].label; e.target.setAttribute('aria-valuetext', D[i].label); };
    $('#suGo').onclick = () => { setVeh(v); setDur(D[i].min); setPref('tm.seen', '1'); renderBars(); render(); closeSheet(); };
  }

  // ---------- 投稿 ----------
  function startPost() { closeSheet(); $('#crosshair').hidden = false; document.body.classList.add('picking'); }
  function endPick() { $('#crosshair').hidden = true; document.body.classList.remove('picking'); }
  $('#btnCrossCancel').onclick = endPick;
  $('#btnCrossOk').onclick = () => { posting = map.getCenter(); endPick(); openForm(); };

  const UNITS = [[30, '30分'], [60, '1時間'], [120, '2時間'], [360, '6時間'], [720, '12時間'], [1440, '1日(1回)']];
  function openForm() {
    openSheet($('#tplForm').innerHTML);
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
  $('#btnCompare').onclick = () => openList('price');
  $('#btnLocate').onclick = () => {
    if (!navigator.geolocation) { toast('この端末では現在地を使えません'); return; }
    navigator.geolocation.getCurrentPosition(
      p => map.setView([p.coords.latitude, p.coords.longitude], 16),
      () => toast('現在地を取得できませんでした'), { enableHighAccuracy: true, timeout: 8000 });
  };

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
        if (add.length) { osmSpots.push(...add); render(); }
      } catch { if (!osmFailed) { osmFailed = true; toast('OpenStreetMapのデータを読み込めませんでした'); } }
      finally { osmBusy = false; }
    }, 700);
  });

  async function reload() { spots = await Store.listSpots(); render(); }
  renderBars();
  reload().then(() => { if (!pref('tm.seen')) openCond(true); map.fire('moveend'); });

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();

(function () {
  const C = window.APP_CONFIG;
  const VEH = C.vehicles.filter(v => C.enableCar || v.key !== 'car');
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let spots = [], osmSpots = [], filter = 'all', markers = L.layerGroup(), posting = null;
  try { filter = localStorage.getItem('tm.filter') || 'all'; } catch {}
  if (filter !== 'all' && !VEH.some(v => v.key === filter)) filter = 'all';

  // ---------- 地図 ----------
  const map = L.map('map', { zoomControl: false }).setView([C.start.lat, C.start.lng], C.start.zoom);
  L.control.zoom({ position: 'bottomleft' }).addTo(map);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, subdomains: 'abc',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  markers.addTo(map);

  // ---------- 表示の部品 ----------
  function fmtMin(m) {
    if (m >= 1440 && m % 1440 === 0) return m === 1440 ? '1日' : `${m / 1440}日`;
    if (m >= 60 && m % 60 === 0) return `${m / 60}時間`;
    return `${m}分`;
  }
  function isFree(p) { return p.yen === 0 && (p.max === 0 || p.max == null); }
  function priceLong(p) {
    if (!p || p.yen == null) return '料金不明';
    if (isFree(p)) return '無料';
    const a = [];
    if (p.free > 0) a.push(`最初の${fmtMin(p.free)}無料`);
    if (p.unit === 1440) a.push(`1日 ${p.yen}円`);
    else if (p.unit) a.push(`${fmtMin(p.unit)}ごとに${p.yen}円`);
    else a.push(`${p.yen}円`);
    if (p.max != null && p.unit !== 1440) a.push(`1日最大 ${p.max}円`);
    return a.join(' / ');
  }
  function priceShort(p) {
    if (!p || p.yen == null) return '¥?';
    if (isFree(p)) return '無料';
    if (p.unit === 1440) return `¥${p.yen}/日`;
    return p.unit ? `¥${p.yen}/${fmtMin(p.unit)}` : `¥${p.yen}`;
  }
  function daysAgo(d) {
    if (!d) return null;
    const [y, m, dd] = d.split('-').map(Number);
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.round((t - new Date(y, m - 1, dd)) / 864e5);
  }
  // 状態: ok=確認済み / stale=古い / ng=違う報告が多い / new=未確認
  function status(s) {
    const c = s.check || {};
    if (c.ng > C.ngWarn && c.ng > c.ok) return 'ng';
    if (!c.ok) return 'new';
    return daysAgo(c.last) > C.staleDays ? 'stale' : 'ok';
  }
  const ST_LABEL = { ok: '確認済み', stale: '情報が古い', ng: '違う・閉鎖の報告あり', new: '未確認' };

  function vehiclesOf(s) { return VEH.filter(v => s.vehicles && s.vehicles[v.key]); }
  function visible(s) {
    if (!vehiclesOf(s).length) return false;
    return filter === 'all' || !!s.vehicles[filter];
  }
  function primary(s) { return filter !== 'all' ? s.vehicles[filter] : s.vehicles[vehiclesOf(s)[0].key]; }

  // ---------- 描画 ----------
  function renderChips() {
    const items = [{ key: 'all', short: 'すべて' }, ...VEH];
    $('#chips').innerHTML = items.map(v =>
      `<button class="chip${v.key === filter ? ' on' : ''}" data-k="${v.key}" aria-pressed="${v.key === filter}">${esc(v.short)}</button>`).join('');
  }
  function render() {
    markers.clearLayers();
    for (const s of allSpots()) {
      if (!visible(s)) continue;
      const p = primary(s), st = status(s);
      const cap = p.cap != null ? `${p.cap}台` : '台数?';
      const icon = L.divIcon({
        className: '', iconSize: null, iconAnchor: [0, 0],
        html: `<div class="mk st-${st}${s.source === 'osm' ? ' osm' : ''}"><b>${esc(priceShort(p))}</b><i>${esc(cap)}</i></div>`,
      });
      L.marker([s.lat, s.lng], { icon, title: s.name, keyboard: true }).on('click', () => openDetail(s.id)).addTo(markers);
    }
  }
  function allSpots() { return [...spots, ...osmSpots.map(Store.decorate)]; }
  function find(id) { return allSpots().find(s => s.id === id); }

  // ---------- 下から出るシート ----------
  function openSheet(html) {
    $('#sheetBody').innerHTML = html; $('#sheet').hidden = false; $('#sheet').scrollTop = 0;
  }
  function closeSheet() { $('#sheet').hidden = true; $('#sheetBody').innerHTML = ''; }
  $('#sheetClose').onclick = closeSheet;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2600);
  }

  function openDetail(id) {
    const s = find(id); if (!s) return;
    const st = status(s), c = s.check, ago = daysAgo(c.last);
    const src = s.source === 'osm' ? '<span class="tag osm">OSMより</span>' : s.sample ? '<span class="tag smp">サンプル(架空)</span>' : s.source === 'user' ? '<span class="tag usr">あなたの投稿</span>' : '';
    const rows = vehiclesOf(s).map(v => {
      const p = s.vehicles[v.key];
      return `<tr${v.key === filter ? ' class="hl"' : ''}><th>${esc(v.label)}</th><td class="num">${p.cap != null ? esc(p.cap) + '台' : '—'}</td><td>${esc(priceLong(p))}</td></tr>`;
    }).join('');
    const checkLine = c.last
      ? `最終確認 ${esc(c.last)}(${ago === 0 ? '今日' : esc(ago) + '日前'})`
      : 'まだ誰も確認していません';
    const mine = s.myVote ? `<p class="hint">今日は「${s.myVote === 'ok' ? '正しかった' : '違っていた'}」で確認しました。</p>` : '';
    openSheet(`
      <div class="dh"><h2>${esc(s.name)}</h2>${src}</div>
      <p class="status st-${st}"><span class="dot"></span>${ST_LABEL[st]} ・ ${checkLine}</p>
      <p class="counts">正しい <b>${esc(c.ok)}</b>人 ・ 違っていた <b>${esc(c.ng)}</b>人</p>
      <table class="vt"><thead><tr><th>車種</th><th class="num">台数</th><th>料金</th></tr></thead><tbody>${rows}</tbody></table>
      ${s.hours ? `<p><span class="k">営業時間</span>${esc(s.hours)}</p>` : ''}
      ${s.note ? `<p><span class="k">メモ</span>${esc(s.note)}</p>` : ''}
      ${s.photo ? `<img class="photo" alt="料金看板の写真" src="${esc(s.photo)}">` : ''}
      <div class="verify">
        <p class="q">この情報は正しかったですか?</p>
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
        ${s.osmUrl ? `<a class="ghost btn" target="_blank" rel="noopener" href="${esc(s.osmUrl)}">OSMで見る</a>` : ''}
        <button class="ghost" data-act="report">不適切な投稿を通報</button>
      </div>
      ${s.source === 'osm' ? '<p class="hint">データ: © OpenStreetMap contributors(ODbL)</p>' : ''}`);

    const body = $('#sheetBody');
    body.querySelector('[data-act=ok]').onclick = () => doVote(s.id, 'ok');
    body.querySelector('[data-act=ng]').onclick = () => { body.querySelector('.ngr').hidden = false; };
    body.querySelector('[data-act=ngsend]').onclick = async () => {
      const reasons = [...body.querySelectorAll('.ngr input:checked')].map(i => i.value);
      if (reasons.length) await Store.report(s.id, 'ng:' + reasons.join(','));
      doVote(s.id, 'ng');
    };
    body.querySelector('[data-act=report]').onclick = async () => {
      await Store.report(s.id, 'abuse'); toast('通報しました。確認します');
    };
  }

  async function doVote(id, kind) {
    const r = await Store.vote(id, kind);
    if (!r.ok) { toast(r.msg); return; }
    await reload();
    toast(kind === 'ok' ? 'ありがとうございます。確認済みにしました' : 'ありがとうございます。報告を受け付けました');
    openDetail(id);
  }

  // ---------- 近くの一覧 ----------
  function openList() {
    const c = map.getCenter();
    const list = allSpots().filter(visible)
      .map(s => ({ s, d: map.distance(c, [s.lat, s.lng]) }))
      .sort((a, b) => a.d - b.d).slice(0, 30);
    const fl = filter === 'all' ? 'すべての車種' : VEH.find(v => v.key === filter).label;
    openSheet(`<h2>地図の中心から近い順</h2><p class="hint">${esc(fl)} ・ ${list.length}件</p>
      <ul class="list">${list.map(({ s, d }) => {
        const p = primary(s);
        return `<li><button data-id="${esc(s.id)}"><span class="dot st-${status(s)}"></span><span class="nm">${esc(s.name)}</span>
          <span class="meta">${d < 1000 ? Math.round(d) + 'm' : (d / 1000).toFixed(1) + 'km'} ・ ${esc(priceShort(p))} ・ ${p.cap != null ? esc(p.cap) + '台' : '台数?'}</span></button></li>`;
      }).join('') || '<li class="empty">この車種の駐輪場はこの近くにまだありません。投稿してみませんか?</li>'}</ul>`);
    $('#sheetBody').querySelectorAll('[data-id]').forEach(b => b.onclick = () => {
      const s = find(b.dataset.id); map.setView([s.lat, s.lng], Math.max(map.getZoom(), 16)); openDetail(s.id);
    });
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
        <label class="vcheck"><input type="checkbox" name="v_${v.key}"${v.key === filter ? ' checked' : ''}> ${esc(v.label)}</label>
        <div class="vf"${v.key === filter ? '' : ' hidden'}>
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
  $('#chips').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    filter = b.dataset.k; try { localStorage.setItem('tm.filter', filter); } catch {}
    renderChips(); render(); if (!$('#sheet').hidden && $('.list')) openList();
  };
  $('#btnAdd').onclick = startPost;
  $('#btnList').onclick = openList;
  $('#btnLocate').onclick = () => {
    if (!navigator.geolocation) { toast('この端末では現在地を使えません'); return; }
    navigator.geolocation.getCurrentPosition(
      p => map.setView([p.coords.latitude, p.coords.longitude], 16),
      () => toast('現在地を取得できませんでした'), { enableHighAccuracy: true, timeout: 8000 });
  };
  $('#btnOsm').onclick = async () => {
    if (map.getZoom() < C.osmMinZoom) { toast('もう少し地図を拡大してから押してください'); return; }
    const b = $('#btnOsm'); b.disabled = true; b.textContent = '…';
    try {
      const got = await OSM.load(map.getBounds());
      const ids = new Set(osmSpots.map(s => s.id));
      osmSpots.push(...got.filter(s => !ids.has(s.id)));
      render(); toast(`OSMから ${got.length}件 読み込みました`);
    } catch (err) { toast('OSMを読み込めませんでした'); }
    finally { b.disabled = false; b.textContent = 'OSM'; }
  };

  async function reload() { spots = await Store.listSpots(); render(); }
  renderChips(); reload();

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();

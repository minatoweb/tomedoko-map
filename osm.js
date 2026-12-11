// OpenStreetMap(Overpass API)から、表示中の範囲の駐輪場・バイク駐車場を読み込む。
// OSMのデータは ODbL ライセンス。地図右下と詳細画面に出典を表示している。
(function () {
  function yenFromTag(fee, charge) {
    if (fee === 'no') return { free: 0, unit: 1440, yen: 0, max: 0 };
    if (charge) {
      const m = String(charge).match(/(\d+)\s*(JPY|円|yen)/i);
      if (m) return { free: null, unit: null, yen: Number(m[1]), max: null };
    }
    return {};
  }

  function toSpot(el) {
    const t = el.tags || {};
    const lat = el.lat ?? el.center?.lat, lng = el.lon ?? el.center?.lon;
    if (lat == null) return null;
    const cap = t.capacity && /^\d+$/.test(t.capacity) ? Number(t.capacity) : null;
    const price = yenFromTag(t.fee, t.charge);
    const vehicles = {};
    if (t.amenity === 'bicycle_parking') {
      vehicles.bicycle = { cap, ...price };
      if (t.moped === 'yes' || t.motorcycle === 'yes') vehicles.moped = { cap: null, ...price };
      if (t.motorcycle === 'yes') vehicles.motorcycle = { cap: null, ...price };
    } else if (t.amenity === 'motorcycle_parking') {
      vehicles.motorcycle = { cap, ...price };
      if (t.moped !== 'no') vehicles.moped = { cap: null, ...price };
    }
    const kind = t.amenity === 'motorcycle_parking' ? 'バイク駐車場' : '駐輪場';
    return {
      id: `osm:${el.type}/${el.id}`, source: 'osm', lat, lng,
      name: t.name || t.operator ? (t.name || `${t.operator}の${kind}`) : `${kind}(名前未登録)`,
      hours: t.opening_hours === '24/7' ? '24時間' : (t.opening_hours || ''),
      note: [t.covered === 'yes' ? '屋根あり' : '', t.access === 'private' ? '関係者専用の可能性あり' : ''].filter(Boolean).join('。'),
      vehicles, osmUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      check: { ok: 0, ng: 0, last: null },
    };
  }

  window.OSM = {
    async load(bounds) {
      const b = `${bounds.getSouth()},${bounds.getWest()},${bounds.getNorth()},${bounds.getEast()}`;
      const q = `[out:json][timeout:25];(nwr["amenity"="bicycle_parking"](${b});nwr["amenity"="motorcycle_parking"](${b}););out center tags 400;`;
      const res = await fetch(APP_CONFIG.overpassUrl, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!res.ok) throw new Error('OSMの読み込みに失敗しました(' + res.status + ')');
      const json = await res.json();
      return json.elements.map(toSpot).filter(Boolean);
    },
  };
})();

// 設定はここに集める。仕様が決まったらここを変えるだけで済むようにする。
window.APP_CONFIG = {
  // 車を対象に含めるか(未決)。false にすると絞り込み・投稿・表示から車が消える。
  enableCar: true,

  // 車種の定義。順番がチップの並び順になる。
  vehicles: [
    { key: 'bicycle',    label: '自転車',          short: '自転車' },
    { key: 'moped',      label: '原付(50cc以下)',   short: '原付' },
    { key: 'motorcycle', label: 'バイク(51cc以上)', short: 'バイク' },
    { key: 'car',        label: '車',              short: '車' },
  ],

  // 地図の初期位置(大阪市中心)
  start: { lat: 34.6937, lng: 135.5023, zoom: 14 },

  // この日数より前の確認は「古い情報」として薄く表示する
  staleDays: 90,

  // 「違っていた・閉鎖」がこの数を超え、かつ「正しい」より多いと警告表示
  ngWarn: 2,

  // OSMの読み込み先(Overpass API)。ズームがこれ未満のときは読み込まない
  overpassUrl: 'https://overpass-api.de/api/interpreter',
  osmMinZoom: 14,
};

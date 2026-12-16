// 設定はここに集める。仕様が決まったらここを変えるだけで済むようにする。
window.APP_CONFIG = {
  // 車を対象に含めるか(未決)。false にすると絞り込み・投稿・表示から車が消える。
  enableCar: true,

  // 車種の定義。順番がボタンの並び順になる。
  vehicles: [
    { key: 'bicycle',    label: '自転車',          short: '自転車' },
    { key: 'moped',      label: '原付(50cc以下)',   short: '原付' },
    { key: 'motorcycle', label: 'バイク(51cc以上)', short: 'バイク' },
    { key: 'car',        label: '車',              short: '車' },
  ],

  // 「停める時間」の選択肢(分)。その時間いっぱい停めた場合の料金で比べる。表記は30分だけ「以内」(本人の希望)。
  durations: [
    { min: 30, label: '30分以内' },
    { min: 60, label: '1時間' },
    { min: 120, label: '2時間' },
    { min: 180, label: '3時間' },
    { min: 360, label: '6時間' },
    { min: 720, label: '12時間' },
    { min: 1440, label: '1日' },
    { min: 2880, label: '2日' },
  ],
  defaultDuration: 180,

  // 地図の見た目。Googleマップに近い白ベースのベクター地図(OpenFreeMap、無料・キー不要)。
  // 端末が対応していないときは国土地理院の淡色地図に切り替える。
  mapStyle: 'https://tiles.openfreemap.org/styles/liberty',
  mapAttribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
  fallbackTiles: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
  fallbackAttribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',

  // 地図の初期位置(大阪市中心)
  start: { lat: 34.6850, lng: 135.5030, zoom: 13 },

  // この日数より前の確認は「確認が古い」として表示する
  staleDays: 90,

  // 「違っていた・閉鎖」がこの数を超え、かつ「正しい」より多いと警告表示
  ngWarn: 2,

  // OSMの読み込み先(Overpass API)。ズームがこれ以上になったら表示範囲を自動で読み込む
  overpassUrl: 'https://overpass-api.de/api/interpreter',
  osmMinZoom: 15,
};

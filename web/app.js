const cfg = window.APP_CONFIG || {};
const API = (cfg.API_BASE || "").replace(/\/$/, "");
const INITIAL_VIEW = cfg.INITIAL_VIEW || { center: [37.9, 44.6], zoom: 10 };
const POINTS_LIMIT = 10000;

const CLUSTER_COLORS = {
  HH: "#e31a1c", // красный
  HL: "#fd8d3c", // оранжевый
  LH: "#b8e986", // салатовый
  LL: "#1a9641", // зелёный
  NS: "#9e9e9e", // серый
};
const CLUSTER_LABELS = {
  HH: "HH (высокие среди высоких)",
  HL: "HL (высокое среди низких)",
  LH: "LH (низкое среди высоких)",
  LL: "LL (низкие среди низких)",
  NS: "NS (не значим)",
};
const EMPTY_FC = { type: "FeatureCollection", features: [] };

// Шкала значений по корню из CWEF; узлы используются и на карте, и в гистограмме
const VALUE_STOPS = [
  [0, "#ffffcc"], [30, "#fed976"], [50, "#fd8d3c"], [80, "#e31a1c"], [122, "#800026"],
];
const VALUE_COLOR_EXPR = [
  "interpolate", ["linear"], ["sqrt", ["max", ["get", "value"], 0]],
  ...VALUE_STOPS.flat(),
];
const CLUSTER_COLOR_EXPR = [
  "match", ["get", "cluster"],
  "HH", CLUSTER_COLORS.HH, "HL", CLUSTER_COLORS.HL, "LH", CLUSTER_COLORS.LH,
  "LL", CLUSTER_COLORS.LL, "NS", CLUSTER_COLORS.NS, "#888888",
];

// Радиусы на зумах 8 / 12 / 16: обычные и уменьшенные (для точек внутри выбранной области)
const ZOOMS = [8, 12, 16];
const RADIUS_NORMAL = [3, 6, 10];
const RADIUS_SMALL = [1.5, 3, 5];
const HOVER_NORMAL = [7, 11, 16];
const HOVER_SMALL = [4, 6, 9];

const radiusExpr = (normal, small) => [
  "interpolate", ["linear"], ["zoom"],
  ...ZOOMS.flatMap((z, i) => [z, ["case", ["==", ["get", "inside"], true], small[i], normal[i]]]),
];

// Лоадер статистики
const LOADER_STEPS = [
  "Отбираем точки внутри полигона…",
  "Считаем среднее и медиану…",
  "Строим гистограмму CWEF…",
  "Группируем кластеры LISA…",
  "Окрашиваем берег области…",
];
const LOADER_STEP_MS = 900;
const MIN_LOADER_MS = 700;

let mode = "value";
let selectionPolygon = null; // геометрия выбранной области (Polygon/MultiPolygon) или null
const selectionActive = () => selectionPolygon !== null;
const colorExpr = () => (mode === "cluster" ? CLUSTER_COLOR_EXPR : VALUE_COLOR_EXPR);

const $ = (sel) => document.querySelector(sel);
const fmt = (v, d = 0) =>
  v === null || v === undefined ? "—" : Number(v).toLocaleString("ru-RU", { maximumFractionDigits: d });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function showError(msg) {
  const el = $("#error");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showError.t);
  showError.t = setTimeout(() => (el.hidden = true), 6000);
}

if (!cfg.MAPBOX_TOKEN || cfg.MAPBOX_TOKEN.includes("XXXX")) {
  showError("Не задан токен Mapbox: создайте web/config.js по образцу config.example.js");
  throw new Error("MAPBOX_TOKEN is not set");
}

async function request(path, options) {
  const res = await fetch(API + path, options);
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch (_) {}
    throw new Error(`${res.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
  return res.json();
}

document.querySelectorAll(".swatch").forEach((el) => {
  el.style.background = CLUSTER_COLORS[el.dataset.cl];
});

mapboxgl.accessToken = cfg.MAPBOX_TOKEN;
const map = new mapboxgl.Map({
  container: "map",
  style: "mapbox://styles/mapbox/light-v11",
  center: INITIAL_VIEW.center,
  zoom: INITIAL_VIEW.zoom,
});
map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "top-left");

const draw = new MapboxDraw({ displayControlsDefault: false, controls: { polygon: true, trash: true } });
map.addControl(draw, "top-left");

// Закреплённая карточка (по клику, закрывается крестиком или кликом по карте)
const popup = new mapboxgl.Popup({ closeButton: true, maxWidth: "260px" });

// Подсказка при наведении
const hoverPopup = new mapboxgl.Popup({
  closeButton: false,
  closeOnClick: false,
  closeOnMove: false,
  offset: 12,
  maxWidth: "260px",
  className: "hover-popup",
});
let hoveredId = null;
let pinnedId = null;
popup.on("close", () => (pinnedId = null));

// Проверка вхождения точки в полигон (алгоритм луча, учитываются отверстия и MultiPolygon)
function ringContains(ring, [x, y]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygonContains(rings, pt) {
  if (!ringContains(rings[0], pt)) return false;
  for (let k = 1; k < rings.length; k++) if (ringContains(rings[k], pt)) return false;
  return true;
}

function geometryContains(geom, pt) {
  if (!geom) return false;
  if (geom.type === "Polygon") return polygonContains(geom.coordinates, pt);
  if (geom.type === "MultiPolygon") return geom.coordinates.some((rings) => polygonContains(rings, pt));
  return false;
}

// Точки текущего экрана с признаком inside (внутри выбранной области)
let pointsFc = EMPTY_FC;
function publishPoints() {
  const src = map.getSource("points");
  if (!src) return;
  pointsFc.features.forEach((f) => {
    f.properties.inside = geometryContains(selectionPolygon, f.geometry.coordinates);
  });
  src.setData(pointsFc);
}

function activeClusters() {
  return [...document.querySelectorAll(".cl:checked")].map((c) => c.value);
}

// Фильтр по кластерам действует только в режиме «Кластеры LISA» и на точки, и на окрашенный берег.
function applyClusterFilter() {
  if (!map.getLayer("points")) return;
  const filter =
    mode === "cluster" ? ["in", ["get", "cluster"], ["literal", activeClusters()]] : null;
  ["points", "coast-selection", "coast-selection-casing"].forEach((id) => {
    if (map.getLayer(id)) map.setFilter(id, filter);
  });
}

// Окрашенный берег выбранной области виден, пока область выбрана; подпись зависит от режима.
function refreshSelectionStyle() {
  if (!map.getLayer("points")) return;
  const on = selectionActive();
  const vis = on ? "visible" : "none";
  map.setLayoutProperty("coast-selection-casing", "visibility", vis);
  map.setLayoutProperty("coast-selection", "visibility", vis);
  const note = $("#coast-note");
  if (!note) return;
  note.hidden = !on;
  note.textContent =
    mode === "cluster"
      ? "Берег выделенной области окрашен по кластеру ближайшей точки."
      : "Берег выделенной области окрашен интерполяцией CWEF между соседними точками.";
}

function setMode(next) {
  mode = next;
  $("#legend-value").hidden = mode !== "value";
  $("#legend-cluster").hidden = mode !== "cluster";
  if (map.getLayer("points")) map.setPaintProperty("points", "circle-color", colorExpr());
  if (map.getLayer("coast-selection")) map.setPaintProperty("coast-selection", "line-color", colorExpr());
  applyClusterFilter();
  refreshSelectionStyle();
}

function currentBbox() {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(5)).join(",");
}

let pointsRequest = 0;
async function loadPoints(bbox) {
  const id = ++pointsRequest;
  try {
    const fc = await request(`/points?bbox=${bbox}&limit=${POINTS_LIMIT}`);
    if (id !== pointsRequest) return;
    pointsFc = fc;
    publishPoints();
    const shown = fc.features.length;
    const total = fc.total ?? shown;
    $("#count").textContent =
      total > shown
        ? `Показано ${fmt(shown)} из ${fmt(total)} точек`
        : `Точек на экране: ${fmt(shown)}`;
    $("#truncated").hidden = total <= shown;
  } catch (e) {
    showError(`Не удалось загрузить точки: ${e.message}`);
  }
}

let coastRequest = 0;
async function loadCoastline(bbox) {
  const id = ++coastRequest;
  try {
    const fc = await request(`/coastline?bbox=${bbox}`);
    if (id !== coastRequest) return;
    map.getSource("coastline").setData(fc);
  } catch (e) {
    showError(`Не удалось загрузить берег: ${e.message}`);
  }
}

function loadData() {
  const bbox = currentBbox();
  loadPoints(bbox);
  loadCoastline(bbox);
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

const clusterLabel = (c) => CLUSTER_LABELS[c] || c;

// Карточка точки: номер, координаты, CWEF, кластер LISA
function pointCardHtml(feature) {
  const p = feature.properties;
  const [lon, lat] = feature.geometry.coordinates;
  const rows = [
    ["Координаты (шир., долг.)", `${lat.toFixed(5)}, ${lon.toFixed(5)}`],
    ["CWEF", fmt(p.value)],
    ["Кластер LISA", clusterLabel(p.cluster)],
  ];
  const body = rows.map(([k, v]) => `<tr><td>${k}</td><td><b>${v}</b></td></tr>`).join("");
  return `<div class="popup-title">Точка ${p.id}</div><table class="popup-table">${body}</table>`;
}

map.on("load", () => {
  map.addSource("coastline", { type: "geojson", data: EMPTY_FC });
  map.addSource("coast-selection", { type: "geojson", data: EMPTY_FC });
  map.addSource("points", { type: "geojson", data: EMPTY_FC });

  map.addLayer({
    id: "coastline",
    type: "line",
    source: "coastline",
    paint: { "line-color": "#0b5394", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 14, 4] },
  });

  // Берег выбранной области: тёмная подложка и цветная линия
  const selectionWidth = (extra) => [
    "interpolate", ["linear"], ["zoom"], 3, 2 + extra, 8, 4 + extra, 12, 6 + extra, 16, 10 + extra,
  ];
  map.addLayer({
    id: "coast-selection-casing",
    type: "line",
    source: "coast-selection",
    layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#1f1f1f", "line-width": selectionWidth(2) },
  });
  map.addLayer({
    id: "coast-selection",
    type: "line",
    source: "coast-selection",
    layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
    paint: { "line-color": colorExpr(), "line-width": selectionWidth(0) },
  });

  map.addLayer({
    id: "points",
    type: "circle",
    source: "points",
    paint: {
      "circle-radius": radiusExpr(RADIUS_NORMAL, RADIUS_SMALL),
      "circle-color": colorExpr(),
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 14, 1.5],
      "circle-stroke-color": "#1f1f1f",
    },
  });

  map.addLayer({
    id: "points-hover",
    type: "circle",
    source: "points",
    filter: ["==", ["get", "id"], -1],
    paint: {
      "circle-radius": radiusExpr(HOVER_NORMAL, HOVER_SMALL),
      "circle-color": "rgba(0,0,0,0)",
      "circle-stroke-width": 3,
      "circle-stroke-color": "#ff00aa",
    },
  });

  // Сначала загрузка данных, чтобы сбой в оформлении не блокировал карту
  loadData();
  map.on("moveend", debounce(loadData, 250));
  applyClusterFilter();
  refreshSelectionStyle();
});

document.querySelectorAll('input[name="mode"]').forEach((r) =>
  r.addEventListener("change", (e) => setMode(e.target.value))
);
document.querySelectorAll(".cl").forEach((c) => c.addEventListener("change", applyClusterFilter));

// Событие 1: наведение — подсветка точки и подсказка
map.on("mousemove", "points", (e) => {
  const f = e.features[0];
  const id = f.properties.id;
  map.getCanvas().style.cursor = "pointer";
  if (id === hoveredId) return;
  hoveredId = id;
  map.setFilter("points-hover", ["==", ["get", "id"], id]);
  if (id === pinnedId) {
    hoverPopup.remove();
  } else {
    hoverPopup.setLngLat(f.geometry.coordinates).setHTML(pointCardHtml(f)).addTo(map);
  }
});
map.on("mouseleave", "points", () => {
  hoveredId = null;
  map.getCanvas().style.cursor = "";
  map.setFilter("points-hover", ["==", ["get", "id"], -1]);
  hoverPopup.remove();
});

// Событие 2: клик — закрепление карточки точки или окно с участком берега
map.on("click", "points", (e) => {
  const f = e.features[0];
  hoverPopup.remove();
  popup.setLngLat(f.geometry.coordinates).setHTML(pointCardHtml(f)).addTo(map);
  pinnedId = f.properties.id;
});
map.on("click", "coastline", (e) => {
  if (map.queryRenderedFeatures(e.point, { layers: ["points"] }).length) return;
  const p = e.features[0].properties;
  popup.setLngLat(e.lngLat)
    .setHTML(`<div class="popup-title">Берег, участок ${p.id}</div>Длина: <b>${fmt(p.length_m)}</b> м`)
    .addTo(map);
});
map.on("mouseenter", "coastline", () => (map.getCanvas().style.cursor = "pointer"));
map.on("mouseleave", "coastline", () => (map.getCanvas().style.cursor = ""));

// Диаграммы статистики
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function valueColorAtSqrt(s) {
  const st = VALUE_STOPS;
  if (s <= st[0][0]) return st[0][1];
  for (let i = 1; i < st.length; i++) {
    if (s <= st[i][0]) {
      const [s0, c0] = st[i - 1];
      const [s1, c1] = st[i];
      const t = (s - s0) / (s1 - s0);
      const a = hex2rgb(c0);
      const b = hex2rgb(c1);
      return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(",")})`;
    }
  }
  return st[st.length - 1][1];
}

function histogramSvg(bins) {
  const W = 260, H = 96, top = 12, bottom = 18;
  const plotH = H - top - bottom;
  const bw = W / bins.length;
  const max = Math.max(...bins.map((b) => b.count), 1);

  const bars = bins.map((b, i) => {
    const h = b.count > 0 ? Math.max((b.count / max) * plotH, 1) : 0;
    const x = i * bw + 0.5;
    const y = top + plotH - h;
    const range = b.upper === null ? `≥ ${fmt(b.lower)}` : `${fmt(b.lower)}–${fmt(b.upper)}`;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${h.toFixed(1)}" rx="1" fill="${valueColorAtSqrt(i * 10 + 5)}" stroke="#1f1f1f" stroke-width="0.4"><title>CWEF ${range}: ${fmt(b.count)} точек</title></rect>`;
  }).join("");

  const ticks = [[0, "0"], [5, "2 500"], [10, "10 000"]].map(([i, label]) =>
    `<text x="${(i * bw).toFixed(1)}" y="${H - 5}" text-anchor="${i === 0 ? "start" : "middle"}">${label}</text>`
  ).join("");

  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Распределение CWEF">
    <text x="0" y="9">макс. ${fmt(max)} точек в столбце</text>
    <line class="axis-line" x1="0" x2="${W}" y1="${top + plotH}" y2="${top + plotH}"></line>
    ${bars}${ticks}
  </svg>`;
}

function lisaBarsHtml(clusters, total) {
  return Object.keys(CLUSTER_COLORS).map((k) => {
    const n = clusters[k] ?? 0;
    const pct = total ? (n / total) * 100 : 0;
    return `<div class="bar-row${n ? "" : " zero"}" title="${CLUSTER_LABELS[k] || k}">
      <span class="bar-label">${k}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%;background:${CLUSTER_COLORS[k]}"></div></div>
      <span class="bar-value">${fmt(n)} · ${fmt(pct, 0)}%</span>
    </div>`;
  }).join("");
}

// Лоадер статистики
let loaderTimer = null;

function setLoaderStep(text) {
  const el = $("#loader-step");
  if (!el) return;
  el.textContent = text;
  el.classList.remove("swap");
  void el.offsetWidth; // перезапуск анимации
  el.classList.add("swap");
}

function showLoader() {
  const box = $("#stats-loader");
  if (!box) return;
  let i = 0;
  setLoaderStep(LOADER_STEPS[0]);
  box.hidden = false;
  clearInterval(loaderTimer);
  loaderTimer = setInterval(() => {
    i = (i + 1) % LOADER_STEPS.length;
    setLoaderStep(LOADER_STEPS[i]);
  }, LOADER_STEP_MS);
}

function hideLoader() {
  clearInterval(loaderTimer);
  loaderTimer = null;
  const box = $("#stats-loader");
  if (box) box.hidden = true;
}

// Событие 3: рисование полигона мышью — POST /stats и POST /stats/coastline
function renderStats(s) {
  const rows = [
    ["Точек", fmt(s.count)],
    ["Среднее CWEF", fmt(s.mean, 1)],
    ["Медиана CWEF", fmt(s.median, 1)],
    ["Минимум CWEF", fmt(s.min)],
    ["Максимум CWEF", fmt(s.max)],
  ];
  $("#stats tbody").innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("");
  $("#stats").hidden = false;
  $("#stats-hint").hidden = true;

  const hasPoints = s.count > 0;
  $("#charts").hidden = !hasPoints;
  if (hasPoints) {
    $("#hist").innerHTML = histogramSvg(s.histogram);
    $("#lisa").innerHTML = lisaBarsHtml(s.clusters, s.count);
  }
}

function clearStats() {
  hideLoader();
  $("#stats").hidden = true;
  $("#charts").hidden = true;
  $("#stats-hint").hidden = false;
  selectionPolygon = null;
  publishPoints();
  const src = map.getSource("coast-selection");
  if (src) src.setData(EMPTY_FC);
  refreshSelectionStyle();
}

let statsRequest = 0;
async function updateStats() {
  const feature = draw.getAll().features[0];
  if (!feature) {
    statsRequest++;
    return clearStats();
  }
  const id = ++statsRequest;
  const options = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ geometry: feature.geometry }),
  };

  selectionPolygon = feature.geometry;
  publishPoints();
  refreshSelectionStyle();

  // Прячем прошлый результат и включаем лоадер
  $("#stats").hidden = true;
  $("#charts").hidden = true;
  $("#stats-hint").hidden = true;
  showLoader();
  const started = performance.now();

  const [stats, coast] = await Promise.allSettled([
    request("/stats", options),
    request("/stats/coastline", options),
  ]);

  // Лоадер показывается минимум MIN_LOADER_MS, чтобы быстрый ответ не мигал
  const left = MIN_LOADER_MS - (performance.now() - started);
  if (left > 0) await sleep(left);
  if (id !== statsRequest) return; // появился более новый запрос: лоадер остаётся

  hideLoader();

  if (stats.status === "fulfilled") renderStats(stats.value);
  else {
    $("#stats-hint").hidden = false;
    showError(`Статистика недоступна: ${stats.reason.message}`);
  }

  const src = map.getSource("coast-selection");
  if (coast.status === "fulfilled") src.setData(coast.value);
  else {
    src.setData(EMPTY_FC);
    showError(`Не удалось окрасить берег: ${coast.reason.message}`);
  }
}

map.on("draw.create", (e) => {
  const keep = e.features[0].id;
  draw.getAll().features.filter((f) => f.id !== keep).forEach((f) => draw.delete(f.id));
  updateStats();
});
map.on("draw.update", updateStats);
map.on("draw.delete", updateStats);

// Экспорт точек выбранной области
const exportBox = $("#export");
const syncExport = () => {
  if (exportBox) exportBox.hidden = draw.getAll().features.length === 0;
};
map.on("draw.create", syncExport);
map.on("draw.update", syncExport);
map.on("draw.delete", syncExport);

async function exportArea(format, button) {
  const feature = draw.getAll().features[0];
  if (!feature) return;
  button.disabled = true;
  try {
    const res = await fetch(`${API}/export?format=${format}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ geometry: feature.geometry }),
    });
    if (!res.ok) {
      let detail = res.statusText;
      try { detail = (await res.json()).detail || detail; } catch (_) {}
      throw new Error(`${res.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `wave_points.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (e) {
    showError(`Экспорт не удался: ${e.message}`);
  } finally {
    button.disabled = false;
  }
}

if (exportBox) {
  exportBox.querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", () => exportArea(b.dataset.format, b))
  );
}
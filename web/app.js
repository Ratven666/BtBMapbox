const cfg = window.APP_CONFIG || {};
const API = (cfg.API_BASE || "").replace(/\/$/, "");
const INITIAL_VIEW = cfg.INITIAL_VIEW || { center: [37.9, 44.6], zoom: 10 };
const POINTS_LIMIT = 10000;

const CLUSTER_COLORS = { HH: "#111111", LL: "#2b83ba", HL: "#7b3294", LH: "#1a9641", NS: "#999999" };
const CLUSTER_LABELS = { NS: "NS (не значим)" };
const EMPTY_FC = { type: "FeatureCollection", features: [] };

const $ = (sel) => document.querySelector(sel);
const fmt = (v, d = 0) =>
  v === null || v === undefined ? "—" : Number(v).toLocaleString("ru-RU", { maximumFractionDigits: d });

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

const popup = new mapboxgl.Popup({ closeButton: true, maxWidth: "260px" });

function activeClusters() {
  return [...document.querySelectorAll(".cl:checked")].map((c) => c.value);
}

function applyClusterFilter() {
  if (!map.getLayer("points")) return;
  map.setFilter("points", ["in", ["get", "cluster"], ["literal", activeClusters()]]);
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
    map.getSource("points").setData(fc);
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

function popupHtml(p) {
  const rows = [
    ["Значение", fmt(p.value)],
    ["Кластер", clusterLabel(p.cluster)],
    ["Привязка к берегу", p.snapped ? "да" : "нет"],
    ["Расстояние до берега, м", fmt(p.coast_dist_m, 1)],
    ["Положение вдоль берега, м", fmt(p.coast_pos_m, 1)],
    ["Азимут, °", fmt(p.coast_azimuth, 1)],
  ];
  const body = rows.map(([k, v]) => `<tr><td>${k}</td><td><b>${v}</b></td></tr>`).join("");
  return `<div class="popup-title">Точка ${p.id}</div><table class="popup-table">${body}</table>`;
}

map.on("load", () => {
  map.addSource("coastline", { type: "geojson", data: EMPTY_FC });
  map.addSource("points", { type: "geojson", data: EMPTY_FC });

  map.addLayer({
    id: "coastline",
    type: "line",
    source: "coastline",
    paint: { "line-color": "#0b5394", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 14, 4] },
  });

  map.addLayer({
    id: "points",
    type: "circle",
    source: "points",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 3, 12, 6, 16, 10],
      "circle-color": [
        "interpolate", ["linear"], ["sqrt", ["max", ["get", "value"], 0]],
        0, "#ffffcc", 30, "#fed976", 50, "#fd8d3c", 80, "#e31a1c", 122, "#800026",
      ],
      "circle-stroke-width": 2,
      "circle-stroke-color": [
        "match", ["get", "cluster"],
        "HH", CLUSTER_COLORS.HH, "LL", CLUSTER_COLORS.LL,
        "HL", CLUSTER_COLORS.HL, "LH", CLUSTER_COLORS.LH,
        "NS", CLUSTER_COLORS.NS, "#888888",
      ],
    },
  });

  map.addLayer({
    id: "points-hover",
    type: "circle",
    source: "points",
    filter: ["==", ["get", "id"], -1],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 7, 12, 11, 16, 16],
      "circle-color": "rgba(0,0,0,0)",
      "circle-stroke-width": 3,
      "circle-stroke-color": "#ff00aa",
    },
  });

  applyClusterFilter();
  loadData();
  map.on("moveend", debounce(loadData, 250));
});

document.querySelectorAll(".cl").forEach((c) => c.addEventListener("change", applyClusterFilter));

// Событие 1: наведение — подсветка точки
map.on("mousemove", "points", (e) => {
  map.getCanvas().style.cursor = "pointer";
  map.setFilter("points-hover", ["==", ["get", "id"], e.features[0].properties.id]);
});
map.on("mouseleave", "points", () => {
  map.getCanvas().style.cursor = "";
  map.setFilter("points-hover", ["==", ["get", "id"], -1]);
});

// Событие 2: клик — окно с показателями точки или участка берега
map.on("click", "points", (e) => {
  popup.setLngLat(e.features[0].geometry.coordinates).setHTML(popupHtml(e.features[0].properties)).addTo(map);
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

// Событие 3: рисование полигона мышью — POST /stats
function renderStats(s) {
  const rows = [
    ["Площадь, км²", fmt(s.area_km2, 1)],
    ["Точек", fmt(s.count)],
    ["Среднее", fmt(s.mean, 1)],
    ["Медиана", fmt(s.median, 1)],
    ["Минимум", fmt(s.min)],
    ["Максимум", fmt(s.max)],
    ...Object.entries(s.clusters).map(([k, v]) => [`Кластер ${clusterLabel(k)}`, fmt(v)]),
  ];
  $("#stats tbody").innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("");
  $("#stats").hidden = false;
  $("#stats-hint").hidden = true;
}

function clearStats() {
  $("#stats").hidden = true;
  $("#stats-hint").hidden = false;
}

async function updateStats() {
  const feature = draw.getAll().features[0];
  if (!feature) return clearStats();
  try {
    const stats = await request("/stats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ geometry: feature.geometry }),
    });
    renderStats(stats);
  } catch (e) {
    showError(`Статистика недоступна: ${e.message}`);
  }
}

map.on("draw.create", (e) => {
  const keep = e.features[0].id;
  draw.getAll().features.filter((f) => f.id !== keep).forEach((f) => draw.delete(f.id));
  updateStats();
});
map.on("draw.update", updateStats);
map.on("draw.delete", updateStats);

import json

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError

from src.db import query_all, query_one
from src.schemas import HistBin, StatsRequest, StatsResponse

router = APIRouter(prefix="/stats", tags=["stats"])

# Гистограмма: бины равной ширины по sqrt(CWEF): 12 интервалов по 10 и последний открытый
BIN_STEP = 10
N_BINS = 12

# Раскраска берега: максимальный разрыв между соседними точками, минимальный шаг и лимит отрезков
MAX_GAP_M = 3000.0
MIN_STEP_M = 20.0
MAX_PIECES = 20000

VALIDITY_SQL = """
SELECT ST_IsValid(g) AS valid
FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON(:g), 4326) AS g) t
"""

STATS_SQL = """
WITH area AS (
    SELECT ST_SetSRID(ST_GeomFromGeoJSON(:g), 4326) AS g
)
SELECT
    ST_Area(area.g::geography) / 1e6 AS area_km2,
    count(w.id) AS n,
    avg(w.value) AS mean,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY w.value) AS median,
    min(w.value) AS min,
    max(w.value) AS max,
    count(*) FILTER (WHERE w.cluster = 'HH') AS hh,
    count(*) FILTER (WHERE w.cluster = 'LL') AS ll,
    count(*) FILTER (WHERE w.cluster = 'HL') AS hl,
    count(*) FILTER (WHERE w.cluster = 'LH') AS lh,
    count(*) FILTER (WHERE w.cluster = 'NS') AS ns
FROM area
LEFT JOIN wave_points w ON ST_Intersects(w.geom, area.g)
GROUP BY area.g
"""

HIST_SQL = """
WITH area AS (
    SELECT ST_SetSRID(ST_GeomFromGeoJSON(:g), 4326) AS g
)
SELECT width_bucket(sqrt(GREATEST(w.value, 0))::float8, 0::float8, 120::float8, 12) AS b,
       count(*) AS n
FROM area
JOIN wave_points w ON ST_Intersects(w.geom, area.g)
GROUP BY b
"""

# Берег области: CWEF интерполируется между соседними точками (включая ближайшие внешние),
# отрезки обрезаются по границе полигона; кластер берётся у ближайшей из двух точек.
COAST_SQL = """
WITH area AS (
    SELECT ST_SetSRID(ST_GeomFromGeoJSON(:g), 4326) AS g
),
cand AS (
    SELECT w.coast_id, w.coast_pos_m AS pos, w.value AS val, w.cluster AS cl
    FROM wave_points w
    JOIN area ON w.geom && ST_Expand(area.g, 0.2)
    WHERE w.coast_id IS NOT NULL
      AND w.coast_pos_m IS NOT NULL
      AND (ST_Intersects(w.geom, area.g)
           OR ST_DWithin(w.geom::geography, area.g::geography, :max_gap))
),
pts AS (
    SELECT coast_id, pos, val, cl,
           lead(pos) OVER (PARTITION BY coast_id ORDER BY pos) AS pos_next,
           lead(val) OVER (PARTITION BY coast_id ORDER BY pos) AS val_next,
           lead(cl)  OVER (PARTITION BY coast_id ORDER BY pos) AS cl_next
    FROM cand
),
pairs AS (
    SELECT p.*
    FROM pts p
    JOIN coastline c ON c.id = p.coast_id
    CROSS JOIN area
    WHERE p.pos_next IS NOT NULL
      AND p.pos_next - p.pos BETWEEN 0.5 AND :max_gap
      AND ST_Intersects(
            ST_LineSubstring(c.geom, LEAST(p.pos / c.length_m, 1), LEAST(p.pos_next / c.length_m, 1)),
            area.g)
),
cfg AS (
    SELECT GREATEST(CAST(:min_step AS float8),
                    COALESCE(sum(pos_next - pos), 0) / :max_pieces) AS step
    FROM pairs
),
pieces AS (
    SELECT p.coast_id,
           p.pos + s.k * (p.pos_next - p.pos) / nn.cnt AS a,
           p.pos + (s.k + 1) * (p.pos_next - p.pos) / nn.cnt AS b,
           p.val + (p.val_next - p.val) * (s.k + 0.5) / nn.cnt AS val,
           CASE WHEN (s.k + 0.5) / nn.cnt < 0.5 THEN p.cl ELSE p.cl_next END AS cl
    FROM pairs p
    CROSS JOIN cfg
    CROSS JOIN LATERAL (SELECT ceil((p.pos_next - p.pos) / cfg.step)::int AS cnt) nn
    CROSS JOIN LATERAL generate_series(0, nn.cnt - 1) AS s(k)
),
clipped AS (
    SELECT pc.val, pc.cl,
           CASE WHEN ST_CoveredBy(pg.geom, area.g) THEN pg.geom
                ELSE ST_Intersection(pg.geom, area.g) END AS geom
    FROM pieces pc
    JOIN coastline c ON c.id = pc.coast_id
    CROSS JOIN area
    CROSS JOIN LATERAL (
        SELECT ST_LineSubstring(c.geom, LEAST(pc.a / c.length_m, 1), LEAST(pc.b / c.length_m, 1)) AS geom
    ) pg
    WHERE LEAST(pc.a / c.length_m, 1) < LEAST(pc.b / c.length_m, 1)
),
parts AS (
    SELECT q.val, q.cl, (ST_Dump(q.geom)).geom AS geom
    FROM clipped q
)
SELECT json_build_object(
    'type', 'FeatureCollection',
    'features', COALESCE(json_agg(json_build_object(
        'type', 'Feature',
        'geometry', ST_AsGeoJSON(geom, 6)::json,
        'properties', json_build_object('value', round(val::numeric, 1), 'cluster', cl)
    )), '[]'::json)
) AS fc
FROM parts
WHERE GeometryType(geom) = 'LINESTRING'
"""


def build_histogram(rows: list[dict]) -> list[HistBin]:
    counts = {r["b"]: r["n"] for r in rows}
    bins = []
    for i in range(N_BINS + 1):
        lower = float((i * BIN_STEP) ** 2)
        upper = float(((i + 1) * BIN_STEP) ** 2) if i < N_BINS else None
        bins.append(HistBin(lower=lower, upper=upper, count=counts.get(i + 1, 0)))
    return bins


def check_geometry(params: dict) -> None:
    check = query_one(VALIDITY_SQL, params)
    if not check or not check["valid"]:
        raise HTTPException(422, "Некорректная геометрия полигона")


@router.post("", response_model=StatsResponse, summary="Статистика по нарисованной области")
def area_stats(body: StatsRequest) -> StatsResponse:
    params = {"g": json.dumps(body.geometry.model_dump())}
    try:
        check_geometry(params)
        row = query_one(STATS_SQL, params)
        hist_rows = query_all(HIST_SQL, params)
    except DBAPIError:
        raise HTTPException(422, "Не удалось разобрать геометрию полигона")

    return StatsResponse(
        area_km2=round(row["area_km2"], 3),
        count=row["n"],
        mean=row["mean"],
        median=row["median"],
        min=row["min"],
        max=row["max"],
        clusters={
            "HH": row["hh"], "LL": row["ll"], "HL": row["hl"],
            "LH": row["lh"], "NS": row["ns"],
        },
        histogram=build_histogram(hist_rows),
    )


@router.post("/coastline", summary="Береговая линия области: CWEF и кластеры")
def area_coastline(body: StatsRequest):
    geom = json.dumps(body.geometry.model_dump())
    try:
        check_geometry({"g": geom})
        row = query_one(
            COAST_SQL,
            {"g": geom, "max_gap": MAX_GAP_M, "min_step": MIN_STEP_M, "max_pieces": MAX_PIECES},
        )
    except DBAPIError:
        raise HTTPException(422, "Не удалось разобрать геометрию полигона")
    return JSONResponse(row["fc"], media_type="application/geo+json")

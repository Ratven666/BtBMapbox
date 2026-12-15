from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse

from src.db import query_one
from src.geo import parse_bbox

router = APIRouter(prefix="/points", tags=["points"])

VALID_CLUSTERS = {"HH", "LL", "HL", "LH", "NS"}
MAX_POINTS = 10000

# Выборка по псевдослучайному, но стабильному порядку id (мультипликативный хэш Кнута):
# точки равномерно прореживаются по области и не меняются при сдвиге карты.
SQL = """
WITH sel AS (
    SELECT w.*
    FROM wave_points w
    WHERE {where}
)
SELECT json_build_object(
    'type', 'FeatureCollection',
    'total', (SELECT count(*) FROM sel),
    'features', COALESCE(json_agg(f.feature), '[]'::json)
) AS fc
FROM (
    SELECT json_build_object(
        'type', 'Feature',
        'id', s.id,
        'geometry', ST_AsGeoJSON(s.geom, 6)::json,
        'properties', json_build_object(
            'id', s.id,
            'value', s.value,
            'cluster', s.cluster,
            'snapped', s.coast_id IS NOT NULL,
            'coast_dist_m', round(s.coast_dist_m::numeric, 1),
            'coast_pos_m', round(s.coast_pos_m::numeric, 1),
            'coast_azimuth', round(s.coast_azimuth::numeric, 1)
        )
    ) AS feature
    FROM sel s
    ORDER BY (s.id::bigint * 2654435761) % 4294967296
    LIMIT :limit
) f
"""


@router.get("", summary="Точки волновой активности (GeoJSON, не более 10 000)")
def get_points(
    bbox: str | None = Query(None, description="min_lon,min_lat,max_lon,max_lat"),
    clusters: str | None = Query(None, description="Фильтр кластеров, например HH,LL"),
    limit: int = Query(MAX_POINTS, ge=1, le=MAX_POINTS),
):
    where, params = ["TRUE"], {"limit": limit}

    box = parse_bbox(bbox)
    if box:
        where.append("w.geom && ST_MakeEnvelope(:min_lon, :min_lat, :max_lon, :max_lat, 4326)")
        params |= {
            "min_lon": box.min_lon, "min_lat": box.min_lat,
            "max_lon": box.max_lon, "max_lat": box.max_lat,
        }

    if clusters:
        wanted = [c.strip().upper() for c in clusters.split(",") if c.strip()]
        bad = set(wanted) - VALID_CLUSTERS
        if bad:
            raise HTTPException(422, f"Неизвестные кластеры: {sorted(bad)}")
        where.append("w.cluster = ANY(:clusters)")
        params["clusters"] = wanted

    row = query_one(SQL.format(where=" AND ".join(where)), params)
    return JSONResponse(row["fc"], media_type="application/geo+json")

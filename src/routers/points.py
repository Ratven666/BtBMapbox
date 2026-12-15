from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse

from src.db import query_one
from src.geo import parse_bbox

router = APIRouter(prefix="/points", tags=["points"])

VALID_CLUSTERS = {"HH", "LL", "HL", "LH", "NS"}

SQL = """
SELECT json_build_object(
    'type', 'FeatureCollection',
    'features', COALESCE(json_agg(f.feature), '[]'::json)
) AS fc
FROM (
    SELECT json_build_object(
        'type', 'Feature',
        'id', w.id,
        'geometry', ST_AsGeoJSON(w.geom, 6)::json,
        'properties', json_build_object(
            'id', w.id,
            'value', w.value,
            'cluster', w.cluster,
            'snapped', w.coast_id IS NOT NULL,
            'coast_dist_m', round(w.coast_dist_m::numeric, 1),
            'coast_pos_m', round(w.coast_pos_m::numeric, 1),
            'coast_azimuth', round(w.coast_azimuth::numeric, 1)
        )
    ) AS feature
    FROM wave_points w
    WHERE {where}
    ORDER BY w.id
    LIMIT :limit
) f
"""


@router.get("", summary="Точки волновой активности (GeoJSON)")
def get_points(
    bbox: str | None = Query(None, description="min_lon,min_lat,max_lon,max_lat"),
    clusters: str | None = Query(None, description="Фильтр кластеров, например HH,LL"),
    limit: int = Query(50000, ge=1, le=200000),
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

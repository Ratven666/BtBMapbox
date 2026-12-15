from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from src.db import query_one
from src.geo import parse_bbox

router = APIRouter(prefix="/coastline", tags=["coastline"])

SQL = """
SELECT json_build_object(
    'type', 'FeatureCollection',
    'features', COALESCE(json_agg(f.feature), '[]'::json)
) AS fc
FROM (
    SELECT json_build_object(
        'type', 'Feature',
        'id', c.id,
        'geometry', ST_AsGeoJSON(c.geom, 6)::json,
        'properties', json_build_object(
            'id', c.id,
            'feature_id', c.feature_id,
            'part_no', c.part_no,
            'length_m', round(c.length_m::numeric, 0)
        )
    ) AS feature
    FROM coastline c
    WHERE {where}
    ORDER BY c.id
) f
"""


@router.get("", summary="Береговая линия (GeoJSON)")
def get_coastline(
    bbox: str | None = Query(None, description="min_lon,min_lat,max_lon,max_lat"),
):
    where, params = ["TRUE"], {}
    box = parse_bbox(bbox)
    if box:
        where.append("c.geom && ST_MakeEnvelope(:min_lon, :min_lat, :max_lon, :max_lat, 4326)")
        params = {
            "min_lon": box.min_lon, "min_lat": box.min_lat,
            "max_lon": box.max_lon, "max_lat": box.max_lat,
        }
    row = query_one(SQL.format(where=" AND ".join(where)), params)
    return JSONResponse(row["fc"], media_type="application/geo+json")

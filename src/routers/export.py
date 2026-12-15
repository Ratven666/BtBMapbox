import csv
import io
import json

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.exc import DBAPIError

from src.db import query_all
from src.routers.stats import check_geometry
from src.schemas import StatsRequest

router = APIRouter(prefix="/export", tags=["export"])

MAX_ROWS = 200000

POINTS_SQL = """
WITH area AS (
    SELECT ST_SetSRID(ST_GeomFromGeoJSON(:g), 4326) AS g
)
SELECT w.id,
       ST_X(w.geom) AS lon,
       ST_Y(w.geom) AS lat,
       w.value AS "mean_CWEF",
       w.cluster,
       w.coast_id,
       w.coast_pos_m
FROM wave_points w
JOIN area ON ST_Intersects(w.geom, area.g)
ORDER BY w.id
LIMIT :lim
"""

COLUMNS = ["id", "lon", "lat", "mean_CWEF", "cluster", "coast_id", "coast_pos_m"]


def to_csv(rows: list[dict]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(COLUMNS)
    for r in rows:
        writer.writerow([r[c] for c in COLUMNS])
    return buf.getvalue().encode("utf-8-sig")  # BOM: Excel корректно читает UTF-8


def to_geojson(rows: list[dict]) -> bytes:
    features = [
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [r["lon"], r["lat"]]},
            "properties": {c: r[c] for c in COLUMNS if c not in ("lon", "lat")},
        }
        for r in rows
    ]
    fc = {"type": "FeatureCollection", "features": features}
    return json.dumps(fc, default=float, ensure_ascii=False).encode("utf-8")


@router.post("", summary="Экспорт точек выбранной области (CSV или GeoJSON)")
def export_points(body: StatsRequest, format: str = Query("csv", pattern="^(csv|geojson)$")):
    params = {"g": json.dumps(body.geometry.model_dump())}
    try:
        check_geometry(params)
        rows = query_all(POINTS_SQL, {**params, "lim": MAX_ROWS + 1})
    except DBAPIError:
        raise HTTPException(422, "Не удалось разобрать геометрию полигона")

    if len(rows) > MAX_ROWS:
        raise HTTPException(413, f"Слишком много точек (больше {MAX_ROWS}): уменьшите область")
    if not rows:
        raise HTTPException(404, "В выбранной области нет точек")

    if format == "csv":
        content, media, ext = to_csv(rows), "text/csv; charset=utf-8", "csv"
    else:
        content, media, ext = to_geojson(rows), "application/geo+json", "geojson"

    return Response(
        content=content,
        media_type=media,
        headers={"Content-Disposition": f'attachment; filename="wave_points.{ext}"'},
    )

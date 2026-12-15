import json

from fastapi import APIRouter, HTTPException
from sqlalchemy.exc import DBAPIError

from src.db import query_one
from src.schemas import StatsRequest, StatsResponse

router = APIRouter(prefix="/stats", tags=["stats"])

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


@router.post("", response_model=StatsResponse, summary="Статистика по нарисованной области")
def area_stats(body: StatsRequest) -> StatsResponse:
    params = {"g": json.dumps(body.geometry.model_dump())}
    try:
        check = query_one(VALIDITY_SQL, params)
        if not check or not check["valid"]:
            raise HTTPException(422, "Некорректная геометрия полигона")
        row = query_one(STATS_SQL, params)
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
    )
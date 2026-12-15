from typing import Literal

from pydantic import BaseModel


class AreaGeometry(BaseModel):
    type: Literal["Polygon", "MultiPolygon"]
    coordinates: list


class StatsRequest(BaseModel):
    geometry: AreaGeometry


class HistBin(BaseModel):
    lower: float
    upper: float | None
    count: int


class StatsResponse(BaseModel):
    area_km2: float
    count: int
    mean: float | None
    median: float | None
    min: float | None
    max: float | None
    clusters: dict[str, int]
    histogram: list[HistBin]

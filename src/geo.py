from dataclasses import dataclass

from fastapi import HTTPException


@dataclass(frozen=True)
class BBox:
    min_lon: float
    min_lat: float
    max_lon: float
    max_lat: float


def parse_bbox(raw: str | None) -> BBox | None:
    """'min_lon,min_lat,max_lon,max_lat' в WGS84; значения за пределами мира обрезаются."""
    if raw is None or not raw.strip():
        return None
    try:
        a, b, c, d = (float(x) for x in raw.split(","))
    except ValueError:
        raise HTTPException(422, "bbox: нужно 4 числа 'min_lon,min_lat,max_lon,max_lat'")
    min_lon, max_lon = max(a, -180.0), min(c, 180.0)
    min_lat, max_lat = max(b, -90.0), min(d, 90.0)
    if min_lon >= max_lon or min_lat >= max_lat:
        raise HTTPException(422, "bbox: min должен быть меньше max")
    return BBox(min_lon, min_lat, max_lon, max_lat)

"""Загрузка данных в PostGIS и привязка точек к береговой линии.

Локально (из корня проекта, база на 127.0.0.1):
    poetry run python scripts/load_data.py \\
        data/wave_data/waves_normal_crop.geojson data/coastline_data/coastline_crop.geojson

В Docker запускается сервисом loader. Если данные уже загружены, шаг пропускается;
для принудительной перезагрузки задайте FORCE_RELOAD=1.
"""
import json
import os
import sys
from pathlib import Path

import psycopg


def database_url() -> str:
    url = os.environ.get("DATABASE_URL")
    if not url and Path(".env").exists():
        for line in Path(".env").read_text().splitlines():
            if line.startswith("DATABASE_URL="):
                url = line.split("=", 1)[1].strip()
    if not url:
        sys.exit("DATABASE_URL не задан (ни в окружении, ни в .env)")
    return url.replace("postgresql+psycopg://", "postgresql://")


def main(waves_path: str, coast_path: str) -> None:
    waves = json.loads(Path(waves_path).read_text(encoding="utf-8"))["features"]
    coast = json.loads(Path(coast_path).read_text(encoding="utf-8"))["features"]

    with psycopg.connect(database_url()) as conn, conn.cursor() as cur:
        cur.execute(Path("db/schema.sql").read_text())

        cur.execute("SELECT count(*) FROM wave_points")
        if cur.fetchone()[0] and os.environ.get("FORCE_RELOAD", "0") != "1":
            print("данные уже загружены, пропускаю (FORCE_RELOAD=1 для перезагрузки)")
            return

        cur.execute("TRUNCATE wave_points, coastline RESTART IDENTITY CASCADE")

        for f in coast:
            g = f["geometry"]
            parts = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
            fid = f["properties"].get("id", 0)
            for i, coords in enumerate(parts):
                line = json.dumps({"type": "LineString", "coordinates": coords})
                cur.execute(
                    """INSERT INTO coastline (feature_id, part_no, geom, length_m)
                       SELECT %s, %s, g, ST_Length(g::geography)
                       FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326) AS g) t""",
                    (fid, i, line),
                )

        cur.executemany(
            """INSERT INTO wave_points (id, value, cluster, geom)
               VALUES (%s, %s, %s, ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326))""",
            [(f["properties"]["id"], f["properties"]["value"],
              f["properties"]["cluster"], json.dumps(f["geometry"])) for f in waves],
        )

        cur.execute(Path("db/snap.sql").read_text())
        cur.execute(
            "SELECT count(*), count(*) FILTER (WHERE coast_id IS NULL), "
            "max(coast_dist_m), avg(coast_dist_m) FROM wave_points"
        )
        n, no_snap, dmax, davg = cur.fetchone()
        print(f"точек: {n}, без привязки: {no_snap}, "
              f"расстояние до берега: макс {dmax:.1f} м, среднее {davg:.1f} м")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])

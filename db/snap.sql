WITH cand AS (
    SELECT p.id AS pid, c.id AS cid,
           ST_ClosestPoint(c.geom, p.geom) AS snap,
           ST_Distance(c.geom::geography, p.geom::geography) AS dist
    FROM wave_points p
    CROSS JOIN LATERAL (
        SELECT id, geom FROM coastline ORDER BY geom <-> p.geom LIMIT 5
    ) c
), best AS (
    SELECT DISTINCT ON (pid) pid, cid, snap, dist
    FROM cand ORDER BY pid, dist
)
UPDATE wave_points w
SET coast_dist_m = b.dist,
    coast_id     = CASE WHEN b.dist <= 100 THEN b.cid END,
    snap_geom    = CASE WHEN b.dist <= 100 THEN b.snap END
FROM best b WHERE w.id = b.pid;

WITH pos AS (
    SELECT w.id AS pid, c.geom, c.length_m,
           ST_LineLocatePoint(c.geom, w.snap_geom) AS f,
           LEAST(50.0 / c.length_m, 0.5) AS d
    FROM wave_points w JOIN coastline c ON c.id = w.coast_id
)
UPDATE wave_points w
SET coast_pos_m = pos.f * pos.length_m,
    coast_azimuth = degrees(ST_Azimuth(
        ST_LineInterpolatePoint(pos.geom, GREATEST(pos.f - pos.d, 0))::geography,
        ST_LineInterpolatePoint(pos.geom, LEAST(pos.f + pos.d, 1))::geography))
FROM pos WHERE w.id = pos.pid;

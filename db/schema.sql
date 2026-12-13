CREATE TABLE IF NOT EXISTS coastline (
    id         serial PRIMARY KEY,
    feature_id integer NOT NULL,
    part_no    integer NOT NULL,
    length_m   double precision NOT NULL,
    geom       geometry(LineString, 4326) NOT NULL,
    UNIQUE (feature_id, part_no)
);
CREATE INDEX IF NOT EXISTS coastline_geom_gix ON coastline USING gist (geom);

CREATE TABLE IF NOT EXISTS wave_points (
    id            integer PRIMARY KEY,
    value         double precision NOT NULL,
    cluster       text NOT NULL CHECK (cluster IN ('HH','LL','HL','LH')),
    geom          geometry(Point, 4326) NOT NULL,
    coast_id      integer REFERENCES coastline(id),
    snap_geom     geometry(Point, 4326),
    coast_dist_m  double precision,
    coast_pos_m   double precision,
    coast_azimuth double precision
);
CREATE INDEX IF NOT EXISTS wave_points_geom_gix ON wave_points USING gist (geom);

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from src.config import get_settings
from src.db import query_one
from src.routers import coastline, points, stats, export

settings = get_settings()

app = FastAPI(title="BtB Mapbox API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def revalidate_static(request, call_next):
    response = await call_next(request)
    if not request.url.path.startswith(("/points", "/coastline", "/stats")):
        response.headers["Cache-Control"] = "no-cache"
    return response


app.include_router(points.router)
app.include_router(coastline.router)
app.include_router(stats.router)
app.include_router(export.router)


@app.get("/health", tags=["service"])
def health():
    row = query_one("SELECT postgis_version() AS v")
    return {"status": "ok", "postgis": row["v"]}


# Статика клиента монтируется последней, чтобы не перекрывать маршруты API.
if settings.web_dir.is_dir():
    app.mount("/", StaticFiles(directory=settings.web_dir, html=True), name="web")
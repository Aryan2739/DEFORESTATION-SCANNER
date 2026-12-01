"""FastAPI web server for Deforestation Scanner."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
import datetime
import gc
import logging
import os
from pathlib import Path
import time
import urllib.request
from typing import Dict, List, Optional
import uuid

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import numpy as np
from PIL import Image
from pydantic import BaseModel, Field
from scipy import ndimage

from analysis import (
    MAX_AREA_BY_RES,
    MAX_TIMELINE_AREA_10M,
    PRESETS,
    accuracy,
    build_composite,
    calc_area_km2,
    detect_loss,
    generate_optional_ai_briefing,
    geocode_place,
    hansen_truth,
    parse_coords_or_url,
    utm_crs,
    validate_run_params,
)
from exports import (
    make_gif,
    make_markdown,
    make_metrics_csv,
    make_overlay,
    to_geojson,
    to_png,
    to_web_jpeg_b64,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

APP_NAME = "Deforestation Scanner"
CONTACT_EMAIL = os.environ.get("CONTACT_EMAIL", "konoha.labs0@gmail.com")
HASDEO_BBOX = (82.775, 22.795, 82.845, 22.854)
REGIONS = {"Hasdeo Arand PEKB Mine, India": HASDEO_BBOX, **PRESETS}

REMOTE_HERO_BEFORE = "https://storage.googleapis.com/planet-t2/hasdeo-arand-adani-coal-mines-YlY_kqCNg/frame-000.png"
REMOTE_HERO_AFTER = "https://storage.googleapis.com/planet-t2/hasdeo-arand-adani-coal-mines-YlY_kqCNg/frame-001.png"

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
ASSETS_DIR = BASE_DIR / "assets"

app = FastAPI(title=APP_NAME, version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Thread pool for concurrent satellite raster analyses (2 workers to stay safe on 512MB RAM, extra jobs queue cleanly)
_executor = ThreadPoolExecutor(max_workers=2)
_jobs: Dict[str, dict] = {}
_ip_requests: Dict[str, List[float]] = {}
_RATE_LIMIT_MAX = 5
_RATE_LIMIT_WINDOW = 600  # 10 minutes


def _ensure_hero_images():
    """Download and cache hero images locally so the site works even if external storage is slow."""
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    pairs = [
        (ASSETS_DIR / "hasdeo_before.jpg", REMOTE_HERO_BEFORE),
        (ASSETS_DIR / "hasdeo_after.jpg", REMOTE_HERO_AFTER),
    ]
    for local_path, remote_url in pairs:
        if not local_path.exists():
            try:
                req = urllib.request.Request(remote_url, headers={"User-Agent": "DeforestationScanner/2.0"})
                with urllib.request.urlopen(req, timeout=8) as resp:
                    im = Image.open(resp).convert("RGB")
                    im.save(local_path, format="JPEG", quality=85, optimize=True)
            except Exception as exc:
                logger.warning("Could not cache hero image locally (%s): %s", remote_url, exc)


@app.on_event("startup")
async def on_startup():
    loop = asyncio.get_running_loop()
    loop.run_in_executor(_executor, _ensure_hero_images)


class AnalyzeRequest(BaseModel):
    bbox: List[float] = Field(..., min_length=4, max_length=4)
    region_name: str = "Custom AOI"
    y1: int = Field(..., ge=2017)
    y2: int = Field(..., ge=2017)
    m1: int = Field(..., ge=1, le=12)
    m2: int = Field(..., ge=1, le=12)
    res: int = Field(20)
    max_cloud: int = Field(20, ge=5, le=80)
    timeline: bool = False
    check_acc: bool = True
    forest_thresh: float = Field(0.50, ge=0.30, le=0.80)
    min_drop: float = Field(0.22, ge=0.10, le=0.60)
    biomass: int = Field(200, ge=50, le=500)


class MarkdownExportRequest(BaseModel):
    facts: dict
    years: List[int]
    summary: str
    ai_briefing: Optional[str] = None
    acc: Optional[dict] = None
    story: str = ""


def _run_analysis_sync(req: AnalyzeRequest, job_id: Optional[str] = None) -> dict:
    def set_progress(msg: str):
        if job_id and job_id in _jobs:
            _jobs[job_id]["progress"] = msg

    bbox = tuple(float(x) for x in req.bbox)
    today = datetime.date.today()

    errors = validate_run_params(
        bbox, req.y1, req.y2, req.m1, req.m2, req.res, req.timeline, today=today
    )
    if errors:
        raise ValueError(" ".join(errors))

    west, south, east, north = bbox
    years = list(range(req.y1 + 1, req.y2 + 1)) if req.timeline else [req.y2]

    set_progress(f"Compositing baseline Sentinel-2 L2A tiles for {req.y1}...")
    base_comp, base_err = build_composite(bbox, req.y1, req.m1, req.m2, req.max_cloud, req.res)
    if base_comp is None:
        raise RuntimeError(base_err or f"Failed to build baseline composite for {req.y1}.")

    rgb_b = base_comp["rgb"]
    ndvi_b, nbr_b, ndwi_b = base_comp["ndvi"], base_comp["nbr"], base_comp["ndwi"]
    valid_b, n_b = base_comp["valid_mask"], base_comp["scene_count"]
    crs, transform = base_comp["crs"], base_comp["transform"]
    H_b, W_b = rgb_b.shape[:2]

    ha_px = (req.res * req.res) / 10000.0
    frames, tl_ha = [], []
    final_loss = final_forest = final_rgb_a = None
    n_a = 0
    H, W = H_b, W_b

    for yr in years:
        set_progress(f"Compositing target Sentinel-2 L2A tiles for {yr} & detecting canopy change...")
        yr_comp, yr_err = build_composite(bbox, yr, req.m1, req.m2, req.max_cloud, req.res)
        if yr_comp is None:
            raise RuntimeError(yr_err or f"Failed to build composite for {yr}.")

        H = min(H_b, yr_comp["rgb"].shape[0])
        W = min(W_b, yr_comp["rgb"].shape[1])

        loss, forest = detect_loss(
            ndvi_b[:H, :W],
            nbr_b[:H, :W],
            ndwi_b[:H, :W],
            valid_b[:H, :W],
            yr_comp["ndvi"][:H, :W],
            yr_comp["nbr"][:H, :W],
            yr_comp["ndwi"][:H, :W],
            yr_comp["valid_mask"][:H, :W],
            min_drop=req.min_drop,
            forest_thresh=req.forest_thresh,
        )
        frames.append(make_overlay(yr_comp["rgb"][:H, :W], loss))
        tl_ha.append(round(float(loss.sum() * ha_px), 2))

        if yr == req.y2:
            final_loss, final_forest = loss, forest
            final_rgb_a = yr_comp["rgb"][:H, :W]
            n_a = yr_comp["scene_count"]

        del yr_comp
        gc.collect()

    hansen_warnings = []
    acc = acc_img = last_year = hansen_ver = None
    if req.check_acc:
        set_progress("Loading Hansen GFC reference layers for validation...")
        h_res, h_err = hansen_truth(bbox, crs, transform, (H, W), req.y1, req.y2)
        if h_err:
            hansen_warnings.append(h_err)
        if h_res is not None:
            last_year, hansen_ver = h_res["last_yr"], h_res["version"]
            acc, acc_img = accuracy(
                final_loss,
                h_res["truth_strict"],
                final_rgb_a,
                truth_buffered=h_res["truth_buffered"],
            )

    labeled, num_patches = ndimage.label(final_loss)
    patch_sizes = (np.bincount(labeled.ravel())[1:] * ha_px) if num_patches > 0 else np.array([])
    major_clearings = int((patch_sizes >= 5.0).sum())
    loss_ha, forest_ha = tl_ha[-1], float(final_forest.sum() * ha_px)
    co2 = loss_ha * req.biomass * 0.47 * 3.67

    region_label = (
        req.region_name
        if req.region_name and req.region_name != "Select on Map / Custom AOI"
        else f"AOI ({west:.2f}, {south:.2f}, {east:.2f}, {north:.2f})"
    )
    facts = {
        "region": region_label,
        "compared_years": f"{req.y1} vs {req.y2}",
        "baseline_canopy_ha": round(forest_ha),
        "canopy_loss_detected_ha": round(loss_ha, 1),
        "percent_canopy_loss_detected": round(100.0 * loss_ha / max(forest_ha, 1.0), 2),
        "disturbance_patches_count": int(num_patches),
        "major_patches_over_5ha": major_clearings,
        "potential_co2_equiv_tonnes": round(co2),
    }
    summary = (
        f"Multi-spectral comparison between {req.y1} and {req.y2} detected {loss_ha:,.1f} ha "
        f"({facts['percent_canopy_loss_detected']}%) of spectral canopy loss across {num_patches} "
        f"disturbance patches ({major_clearings} patches >= 5 ha). If caused by permanent biomass "
        f"removal rather than seasonal phenology or fire recovery, this corresponds to approximately {co2:,.0f} tCO2."
    )

    ai_briefing, ai_err = generate_optional_ai_briefing(facts, acc)
    if ai_err:
        hansen_warnings.append(ai_err)

    geojson_str = to_geojson(final_loss, transform, crs, ha_px)

    import base64

    gif_b64 = None
    if len(frames) > 1:
        gif_bytes = make_gif(frames, years, tl_ha, req.y1)
        gif_b64 = base64.b64encode(gif_bytes).decode("ascii")

    overlay_png_b64 = base64.b64encode(to_png(frames[-1])).decode("ascii")
    rgb_b_u8 = (rgb_b[:H, :W] * 255).astype("uint8")
    rgb_a_u8 = (final_rgb_a * 255).astype("uint8")

    csv_str = make_metrics_csv(
        {"facts": facts, "years": (req.y1, req.y2), "scenes": (n_b, n_a), "acc": acc}
    )

    return {
        "facts": facts,
        "summary": summary,
        "ai_briefing": ai_briefing,
        "warnings": hansen_warnings,
        "years": [req.y1, req.y2],
        "scenes": [n_b, n_a],
        "overlay_b64": to_web_jpeg_b64(frames[-1], max_dim=1100, quality=85),
        "overlay_png_b64": overlay_png_b64,
        "rgb_b_b64": to_web_jpeg_b64(rgb_b_u8, max_dim=960, quality=82),
        "rgb_a_b64": to_web_jpeg_b64(rgb_a_u8, max_dim=960, quality=82),
        "tl": {
            "years": years,
            "ha": tl_ha,
            "frames_b64": [to_web_jpeg_b64(f, max_dim=960, quality=82) for f in frames],
        },
        "gif_b64": gif_b64,
        "acc": acc,
        "acc_img_b64": to_web_jpeg_b64(acc_img, max_dim=1100, quality=85) if acc_img is not None else None,
        "last_year": last_year,
        "hansen_ver": hansen_ver,
        "geojson": geojson_str,
        "csv": csv_str,
    }


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/api/config")
async def get_config():
    before_local = ASSETS_DIR / "hasdeo_before.jpg"
    after_local = ASSETS_DIR / "hasdeo_after.jpg"
    return {
        "app_name": APP_NAME,
        "contact_email": CONTACT_EMAIL,
        "current_year": datetime.date.today().year,
        "regions": {k: list(v) if v is not None else None for k, v in REGIONS.items()},
        "max_area_by_res": MAX_AREA_BY_RES,
        "max_timeline_area_10m": MAX_TIMELINE_AREA_10M,
        "hero_before_url": "/assets/hasdeo_before.jpg" if before_local.exists() else REMOTE_HERO_BEFORE,
        "hero_after_url": "/assets/hasdeo_after.jpg" if after_local.exists() else REMOTE_HERO_AFTER,
    }


@app.get("/api/geocode")
async def api_geocode(q: str = Query(..., min_length=1)):
    parsed = parse_coords_or_url(q)
    if parsed:
        lat, lon = parsed
        return {"lat": lat, "lon": lon, "display_name": f"{lat:.4f}, {lon:.4f}"}

    loop = asyncio.get_running_loop()
    geo, geo_error = await loop.run_in_executor(_executor, geocode_place, q)
    if not geo:
        raise HTTPException(status_code=404, detail=geo_error or "Location not found.")
    lat, lon, display_name = geo
    return {"lat": lat, "lon": lon, "display_name": display_name}


def _cleanup_old_jobs():
    now = time.time()
    stale = [jid for jid, info in _jobs.items() if now - info.get("created_at", now) > 1200]
    for jid in stale:
        _jobs.pop(jid, None)


async def _execute_job(job_id: str, req: AnalyzeRequest):
    loop = asyncio.get_running_loop()
    _jobs[job_id]["status"] = "running"
    try:
        result = await loop.run_in_executor(_executor, _run_analysis_sync, req, job_id)
        _jobs[job_id]["status"] = "done"
        _jobs[job_id]["result"] = result
    except ValueError as exc:
        _jobs[job_id]["status"] = "error"
        _jobs[job_id]["error"] = str(exc)
    except RuntimeError as exc:
        _jobs[job_id]["status"] = "error"
        _jobs[job_id]["error"] = str(exc)
    except Exception:
        logger.exception("Unexpected analysis error")
        _jobs[job_id]["status"] = "error"
        _jobs[job_id]["error"] = "Satellite analysis failed. Please try a smaller area or 40 m resolution."


def _check_rate_limit(request: Request):
    forwarded = request.headers.get("x-forwarded-for")
    client_ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else "unknown")
    now = time.time()
    cutoff = now - _RATE_LIMIT_WINDOW
    history = [t for t in _ip_requests.get(client_ip, []) if t > cutoff]
    if len(history) >= _RATE_LIMIT_MAX:
        wait_sec = max(1, int(history[0] + _RATE_LIMIT_WINDOW - now))
        raise HTTPException(
            status_code=429,
            detail=f"Rate limit reached ({_RATE_LIMIT_MAX} analyses per 10 minutes). Please wait {wait_sec}s before running another scan.",
        )
    history.append(now)
    _ip_requests[client_ip] = history
    if len(_ip_requests) > 1000:
        for k in list(_ip_requests.keys()):
            if not _ip_requests[k] or _ip_requests[k][-1] <= cutoff:
                _ip_requests.pop(k, None)


@app.post("/api/analyze")
async def api_analyze(req: AnalyzeRequest, request: Request):
    _check_rate_limit(request)
    _cleanup_old_jobs()
    bbox = tuple(float(x) for x in req.bbox)
    errors = validate_run_params(
        bbox, req.y1, req.y2, req.m1, req.m2, req.res, req.timeline, today=datetime.date.today()
    )
    if errors:
        raise HTTPException(status_code=400, detail=" ".join(errors))

    job_id = uuid.uuid4().hex[:12]
    _jobs[job_id] = {
        "status": "queued",
        "progress": "Queued for satellite processing...",
        "result": None,
        "error": None,
        "created_at": time.time(),
    }
    asyncio.create_task(_execute_job(job_id, req))
    return {"job_id": job_id}


@app.get("/api/jobs/{job_id}")
async def api_job_status(job_id: str):
    job = _jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found or expired.")
    if job["status"] == "done":
        result = job["result"]
        _jobs.pop(job_id, None)
        return {"status": "done", "result": result}
    if job["status"] == "error":
        err = job["error"]
        _jobs.pop(job_id, None)
        return {"status": "error", "error": err}
    return {"status": job["status"], "progress": job["progress"]}


@app.post("/api/export/markdown")
async def api_export_markdown(req: MarkdownExportRequest):
    md = make_markdown(
        {
            "facts": req.facts,
            "years": tuple(req.years),
            "summary": req.summary,
            "ai_briefing": req.ai_briefing,
            "acc": req.acc,
        },
        req.story,
    )
    return {"markdown": md}


if ASSETS_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")
else:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def index():
    return FileResponse(str(STATIC_DIR / "index.html"))

# Deforestation Scanner

🌐 **Live Website:** **https://deforestation-scanner.onrender.com/**

A full-stack geospatial website (FastAPI backend + interactive HTML/CSS/JS frontend) that detects multi-spectral **canopy loss** using cloud-masked **Sentinel-2 L2A** composites from Microsoft Planetary Computer and validates detections against **Hansen Global Forest Change (GFC)**.

## Demo

[![Deforestation Scanner Demo](./demo-poster.jpg)](https://github.com/Aryan2739/DEFORESTATION-SCANNER/blob/main/demo.mp4)

▶ **[Watch Demo Video (demo.mp4)](./demo.mp4)**

## Project Structure

- `server.py` — FastAPI backend API (`/api/config`, `/api/geocode`, `/api/analyze`, `/api/export/markdown`, `/health`) with concurrent multi-user support.
- `static/` — Website frontend (`index.html`, `styles.css`, `app.js`) with Leaflet interactive map, before/after swipe slider, Chart.js progression graph, and GIS/report downloads.
- `analysis.py` — Sentinel-2 STAC queries, spectral index calculation (`NDVI`, `NBR`, `NDWI`), canopy loss detection, and Strict + Buffered Hansen GFC validation.
- `exports.py` — Image compression, animated GIF generation, GeoJSON polygonization, and Markdown/CSV reporting.
- `test_analysis.py` — Unit test suite covering CRS selection, area limits, date validation, spectral detection, and strict vs. buffered accuracy metrics.

## Running Locally

```bash
pip install -r requirements.txt
uvicorn server:app --host 0.0.0.0 --port 7860
```

Then open `http://localhost:7860` in your browser.

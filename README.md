# Deforestation Scanner

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Render-267349?style=for-the-badge&logo=render&logoColor=white)](https://deforestation-scanner.onrender.com/)
[![GitHub Stars](https://img.shields.io/github/stars/Aryan2739/DEFORESTATION-SCANNER?style=for-the-badge&color=10231a)](https://github.com/Aryan2739/DEFORESTATION-SCANNER/stargazers)
[![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?style=for-the-badge&logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Sentinel-2](https://img.shields.io/badge/Sentinel--2-L2A-1f5c3f?style=for-the-badge)](https://planetarycomputer.microsoft.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge)](./LICENSE)

🌐 **Live Website:** **https://deforestation-scanner.onrender.com/**

A full-stack geospatial website (FastAPI backend + interactive HTML/CSS/JS frontend) that detects multi-spectral **canopy loss** using cloud-masked **Sentinel-2 L2A** composites from Microsoft Planetary Computer and validates detections against **Hansen Global Forest Change (GFC)**.

## Demo

https://github.com/user-attachments/assets/955a35ae-c6b4-4461-975d-a117baf05df5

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

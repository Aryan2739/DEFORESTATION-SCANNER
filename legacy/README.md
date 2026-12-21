# Legacy Python / FastAPI Backend (Archived)

These files belong to the original server-side Python/FastAPI backend that processed Sentinel-2 imagery via Microsoft Planetary Computer and served the earlier `static/` frontend:

- `server.py`: FastAPI API server and background job queue.
- `analysis.py`: Python Sentinel-2 STAC queries, spectral index math, canopy loss detection, and Hansen GFC validation.
- `exports.py`: Server-side image encoding, GIF export, GeoJSON polygonization, and report generation.
- `test_analysis.py`: Legacy Python unit test suite.
- `Dockerfile`, `.dockerignore`, `requirements.txt`: Container deployment configuration for the retired backend.

They have been superseded by the Cloudflare Pages + browser Web Worker architecture at the repository root (`index.html`, `styles.css`, `app.js`, `js/`, and `functions/api/hansen.js`). Nothing in the live application or CI workflow imports from `legacy/`.

Current CI tests live in `tests/run-tests.mjs`.

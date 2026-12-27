from pathlib import Path
from fastapi.testclient import TestClient
from app.main import FRONTEND_DIST, app

client = TestClient(app)


def test_pwa_and_cache_headers():
    assert (FRONTEND_DIST / "index.html").is_file(), "Build frontend/dist before running header tests"
    assert (FRONTEND_DIST / "sw.js").is_file(), "dist/sw.js missing"

    # Service Worker must never be cached aggressively
    sw_resp = client.get("/sw.js")
    assert sw_resp.status_code == 200
    assert "javascript" in sw_resp.headers["content-type"]
    assert sw_resp.headers["cache-control"] == "no-cache, no-store, must-revalidate"
    assert sw_resp.headers["service-worker-allowed"] == "/"
    assert "__BUILD_HASH__" not in sw_resp.text
    assert "__PRECACHE_URLS__" not in sw_resp.text

    # Manifest must use manifest MIME type + no-cache + scope
    mf_resp = client.get("/manifest.webmanifest")
    assert mf_resp.status_code == 200
    assert "application/manifest+json" in mf_resp.headers["content-type"]
    assert mf_resp.headers["cache-control"] == "no-cache"
    assert mf_resp.json().get("scope") == "/"

    # Root and SPA routes serve index.html with no-cache
    for route in ("/", "/expenses", "/budgets", "/investments", "/loans", "/reports", "/statements", "/accounts"):
        r = client.get(route)
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-cache"
        assert "<!doctype html>" in r.text.lower()

    # Hashed static assets must be immutable
    assets = sorted((FRONTEND_DIST / "assets").glob("index-*.js"))
    assert assets, "Built JS bundle missing"
    asset_resp = client.get(f"/assets/{assets[0].name}")
    assert asset_resp.status_code == 200
    assert asset_resp.headers["cache-control"] == "public, max-age=31536000, immutable"

    # API health succeeds and unknown API paths return 404 (never SPA HTML)
    assert client.get("/api/health").json() == {"ok": True}
    missing_api = client.get("/api/does-not-exist")
    assert missing_api.status_code == 404


if __name__ == "__main__":
    test_pwa_and_cache_headers()
    print("Backend PWA cache-header checks passed")

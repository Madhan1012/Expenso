from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from .database import init_db
from .routers import accounts, transactions, recurring, deadlines, insights, settings, budgets, investments, loans

app = FastAPI(title="Expenso API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:6005",
        "http://127.0.0.1:6005",
        "http://localhost:6004",
        "http://127.0.0.1:6004",
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|100\.\d+\.\d+\.\d+|[a-zA-Z0-9-]+\.tail[a-zA-Z0-9]+\.ts\.net)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

init_db()

app.include_router(accounts.router, prefix="/api")
app.include_router(transactions.router, prefix="/api")
app.include_router(recurring.router, prefix="/api")
app.include_router(deadlines.router, prefix="/api")
app.include_router(insights.router, prefix="/api")
app.include_router(settings.router, prefix="/api")
app.include_router(budgets.router, prefix="/api")
app.include_router(investments.router, prefix="/api")
app.include_router(loans.router, prefix="/api")


@app.get("/api/health")
def health():
    return {"ok": True}


FRONTEND_DIST = (Path(__file__).resolve().parent.parent.parent / "frontend" / "dist").resolve()


class ImmutableStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", ImmutableStaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


def _shell_file_response(path: Path) -> FileResponse:
    name = path.name
    if name == "sw.js":
        return FileResponse(
            path,
            media_type="application/javascript; charset=utf-8",
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Service-Worker-Allowed": "/",
            },
        )
    if name in ("manifest.webmanifest", "manifest.json"):
        return FileResponse(
            path,
            media_type="application/manifest+json; charset=utf-8",
            headers={"Cache-Control": "no-cache"},
        )
    return FileResponse(path, headers={"Cache-Control": "no-cache"})


@app.api_route("/", methods=["GET", "HEAD"])
def root():
    index = FRONTEND_DIST / "index.html"
    if index.is_file():
        return _shell_file_response(index)
    return {"name": "Expenso API", "docs": "/docs"}


@app.api_route("/{full_path:path}", methods=["GET", "HEAD"])
def spa_fallback(full_path: str):
    if full_path.startswith("api/") or full_path == "api":
        raise HTTPException(status_code=404, detail="Not found")
    candidate = (FRONTEND_DIST / full_path).resolve()
    try:
        candidate.relative_to(FRONTEND_DIST)
    except ValueError:
        raise HTTPException(status_code=404, detail="Not found")
    if candidate.is_file():
        return _shell_file_response(candidate)
    index = FRONTEND_DIST / "index.html"
    if index.is_file():
        return _shell_file_response(index)
    raise HTTPException(status_code=404, detail="Frontend build not found")

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from starlette.middleware.sessions import SessionMiddleware

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.core.security import verify_password
from app.core.templates import templates
from app.i18n.catalog import reset_request_lang, resolve_lang, set_request_lang
from app.models import User

logger = logging.getLogger("ai_tribe")
settings = get_settings()


def _warn_default_credentials() -> None:
    """Print a clear console warning if the default admin/admin credential is active."""
    db = SessionLocal()
    try:
        admin = db.scalar(select(User).where(User.username == "admin"))
        if admin and verify_password("admin", admin.password_hash):
            logger.warning(
                "DEFAULT CREDENTIAL ACTIVE: username 'admin' / password 'admin'. "
                "Change this before any use beyond local lab demos."
            )
            print(
                "\n"
                "=" * 72 + "\n"
                "  WARNING: Default credential admin/admin is still active.\n"
                "  Change this password before anything resembling production use.\n"
                + "=" * 72
                + "\n"
            )
    except Exception as exc:
        # Tables may not exist yet on first boot before migrations.
        logger.debug("Could not check default credentials: %s", exc)
    finally:
        db.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    import os

    from app.core.config import REPO_ROOT

    logger.info("ML_MODE=%s", settings.ml_mode)
    print(f"\n  ML_MODE={settings.ml_mode} "
          f"({'pretrained models' if settings.ml_live else 'deterministic stubs, no torch'})\n")
    print(
        f"  CHAT_NLU_ENABLED={settings.chat_nlu_enabled} "
        f"root={settings.chat_nlu_path}\n"
    )

    if settings.chat_nlu_enabled and settings.chat_nlu_path.exists():
        try:
            from app.services.chat.nlu.service import classify_message

            classify_message("submit a claim")
            logger.info("Chat NLU warm-up complete")
            print("  Chat NLU warm-up complete\n")
        except Exception as exc:
            logger.warning("Chat NLU warm-up skipped: %s", exc)

    # Only configure HF/torch caches when live inference is enabled.
    if settings.ml_live:
        weights_root = REPO_ROOT / "backend" / "app" / "ml_weights"
        os.environ.setdefault("HF_HOME", str(weights_root / "huggingface"))
        os.environ.setdefault("TORCH_HOME", str(weights_root / "torch"))
        (weights_root / "huggingface").mkdir(parents=True, exist_ok=True)
        (weights_root / "torch").mkdir(parents=True, exist_ok=True)

    settings.upload_path.mkdir(parents=True, exist_ok=True)
    settings.profile_photos_path.mkdir(parents=True, exist_ok=True)
    settings.policy_docs_path.mkdir(parents=True, exist_ok=True)
    try:
        from app.db.seed import seed_admin, seed_parts_catalog

        db = SessionLocal()
        try:
            seed_admin(db)
            seed_parts_catalog(db)
        finally:
            db.close()
    except RuntimeError:
        # e.g. ADMIN_PASSWORD missing in production — fail the boot.
        raise
    except Exception as exc:
        logger.debug("Could not run seed on boot: %s", exc)

    _warn_default_credentials()
    yield


app = FastAPI(title=settings.app_name, lifespan=lifespan)

app.state.templates = templates

app.mount("/static", StaticFiles(directory=str(settings.static_dir)), name="static")

# Uploaded media served for thumbnails / estimate images
upload_dir = settings.upload_path
upload_dir.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(upload_dir)), name="uploads")


# Public paths that do not require a session
PUBLIC_PATHS = {
    "/login",
    "/auth/login",
    "/health",
    "/docs",
    "/openapi.json",
    "/redoc",
    "/api/i18n/smoke",
    "/playground/ai",
    "/playground/retention",
    "/bipul",
    "/bipul/",
}


@app.middleware("http")
async def resolve_ui_language(request: Request, call_next):
    """Resolve UI language from explicit ``atr_lang`` cookie only (default en)."""
    lang = resolve_lang(request.cookies.get("atr_lang"))
    request.state.lang = lang
    token = set_request_lang(lang)
    try:
        return await call_next(request)
    finally:
        reset_request_lang(token)


@app.middleware("http")
async def require_session(request: Request, call_next):
    path = request.url.path
    if (
        path in PUBLIC_PATHS
        or path.startswith("/static/")
        or path.startswith("/uploads/")
        or path.startswith("/api/v1/external/")
        or path.startswith("/lang/")
        or path.startswith("/playground/")
    ):
        return await call_next(request)

    user_id = request.session.get("user_id")
    if not user_id:
        accept = request.headers.get("accept", "")
        wants_json = path.startswith("/api/") or "application/json" in accept
        if wants_json:
            from fastapi.responses import JSONResponse

            return JSONResponse({"detail": "Not authenticated"}, status_code=401)
        return RedirectResponse(url="/login", status_code=303)

    # Invalidate session if the account was deactivated.
    db = SessionLocal()
    try:
        user = db.get(User, user_id)
        if not user or not user.is_active:
            request.session.clear()
            accept = request.headers.get("accept", "")
            wants_json = path.startswith("/api/") or "application/json" in accept
            if wants_json:
                from fastapi.responses import JSONResponse

                return JSONResponse({"detail": "Not authenticated"}, status_code=401)
            return RedirectResponse(url="/login", status_code=303)
    finally:
        db.close()

    return await call_next(request)


@app.middleware("http")
async def log_usage_events(request: Request, call_next):
    """Record lightweight feature usage after the response (never fails the request)."""
    response = await call_next(request)
    try:
        from app.services.usage_logging import (
            classify_route,
            extract_metadata,
            record_usage_event,
            should_skip_path,
        )

        path = request.url.path
        method = request.method
        if should_skip_path(path, method):
            return response

        user_id = request.session.get("user_id")
        username = request.session.get("username") or request.session.get("full_name")
        # Prefer email-like username when present
        event_type, feature_area = classify_route(method, path)
        # Successful login is POST /auth/login — session may already be set after handler
        if path.rstrip("/").endswith("/auth/login") and method.upper() == "POST":
            event_type, feature_area = "login", "auth"
            user_id = user_id or request.session.get("user_id")
            username = username or request.session.get("username")

        forwarded = request.headers.get("x-forwarded-for")
        ip = (
            forwarded.split(",")[0].strip()[:64]
            if forwarded
            else (request.client.host[:64] if request.client and request.client.host else None)
        )
        session_key = None
        try:
            # Opaque session cookie value is not available as id; use user+day bucket only via session user.
            session_key = str(user_id) if user_id else None
        except Exception:
            session_key = None

        db = SessionLocal()
        try:
            record_usage_event(
                db,
                user_id=int(user_id) if user_id else None,
                username_snapshot=str(username)[:128] if username else None,
                event_type=event_type,
                feature_area=feature_area,
                endpoint_or_route=f"{method.upper()} {path}"[:256],
                session_id=session_key,
                ip_address=ip,
                metadata=extract_metadata(path, request.query_params),
            )
            db.commit()
        except Exception as exc:
            db.rollback()
            logger.debug("usage event not recorded: %s", exc)
        finally:
            db.close()
    except Exception as exc:
        logger.debug("usage middleware skipped: %s", exc)
    return response


# SessionMiddleware must be added last so it is the outermost middleware
# (Starlette runs last-added middleware first on the request path).
app.add_middleware(
    SessionMiddleware,
    secret_key=settings.secret_key,
    session_cookie=settings.session_cookie_name,
    max_age=settings.session_max_age,
    same_site="lax",
    https_only=False,
)


@app.get("/health")
async def health():
    return {"status": "ok", "app": settings.app_name}


@app.get("/")
async def root():
    return RedirectResponse(url="/claims/new", status_code=303)


# Route modules are registered as milestones land.
# Milestone 1: health + skeleton only.
# Milestone 2+: auth, claims, pipeline, estimate.
try:
    from app.api import routes_auth, routes_claims, routes_estimate, routes_pipeline

    app.include_router(routes_auth.router)
    app.include_router(routes_claims.router)
    app.include_router(routes_pipeline.router)
    app.include_router(routes_estimate.router)
    from app.api import routes_admin

    app.include_router(routes_admin.router)
    from app.api import routes_i18n

    app.include_router(routes_i18n.router)
    from app.api import routes_lab_labeling

    app.include_router(routes_lab_labeling.router)
    from app.api import routes_profile

    app.include_router(routes_profile.router)
    from app.api import routes_llm_settings

    app.include_router(routes_llm_settings.router)
    from app.api import routes_admin_users

    app.include_router(routes_admin_users.router)
    from app.api import routes_chat

    app.include_router(routes_chat.router)
    from app.api import routes_usage_report

    app.include_router(routes_usage_report.router)
except ImportError:
    logger.exception("Core routers were not registered")

try:
    from app.api import routes_playground

    app.include_router(routes_playground.router)
except ImportError:
    pass

try:
    from app.api import routes_settings

    app.include_router(routes_settings.router)
except ImportError:
    pass

try:
    from app.api import routes_visiting_card

    app.include_router(routes_visiting_card.router)
except ImportError:
    logger.exception("Visiting card router was not registered")

try:
    from app.api_marketplace import routes_external, routes_marketplace

    app.include_router(routes_marketplace.router)
    app.include_router(routes_external.router)
except ImportError:
    logger.exception("API marketplace routers were not registered")

try:
    from app.api import (
        routes_policy,
        routes_policy_chat,
        routes_policy_issue,
        routes_policy_kyc,
        routes_policy_payment,
        routes_policy_quotes,
        routes_policy_settings,
        routes_policy_vehicle,
    )

    app.include_router(routes_policy.router)
    app.include_router(routes_policy_chat.router)
    app.include_router(routes_policy_vehicle.router)
    app.include_router(routes_policy_kyc.router)
    app.include_router(routes_policy_quotes.router)
    app.include_router(routes_policy_issue.router)
    app.include_router(routes_policy_payment.router)
    app.include_router(routes_policy_settings.router)
except ImportError:
    logger.exception("Policy routers were not registered")

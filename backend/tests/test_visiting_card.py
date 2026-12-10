"""Tests for the public digital visiting card route (/bipul)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app
from app.services.usage_logging import should_skip_path


def test_bipul_route_public_no_auth_redirect():
    client = TestClient(app, follow_redirects=False)
    resp = client.get("/bipul")
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "")


def test_bipul_trailing_slash_redirects_publicly():
    client = TestClient(app, follow_redirects=False)
    resp = client.get("/bipul/")
    assert resp.status_code == 308
    assert resp.headers.get("location") == "/bipul"


def test_bipul_usage_logging_skipped():
    assert should_skip_path("/bipul", "GET") is True
    assert should_skip_path("/bipul/", "GET") is True


def test_bipul_contains_exact_profile_seo_and_links():
    client = TestClient(app)
    resp = client.get("/bipul")
    assert resp.status_code == 200
    html = resp.text

    # Exact SEO & Open Graph
    assert (
        "<title>Bipul Sahay | Insurance Technology Consultant &amp; Co-Founder, Tradentical</title>"
        in html
    )
    assert (
        "Connect with Bipul Sahay, Insurance Technology Consultant and Co-Founder of Tradentical. "
        "Digital Transformation, InsurTech and AI. 30+ years of technology and digital leadership."
        in html
    )
    assert '<link rel="canonical" href="https://tribe.tradentical.com/bipul" />' in html
    assert '<meta property="og:url" content="https://tribe.tradentical.com/bipul" />' in html
    assert '<meta property="og:site_name" content="Tradentical" />' in html
    assert 'viewport-fit=cover' in html

    # Exact Personal & Professional Details
    for expected in [
        "Bipul Sahay",
        "Insurance Technology Consultant &amp; Co-Founder",
        "Tradentical – AI Insurance Tribe",
        "Digital Transformation | InsurTech | AI",
        "30+ Years of Technology &amp; Digital Leadership",
        "+91 7001732466",
        "tel:+917001732466",
        "https://wa.me/917001732466",
        "mailto:bipul@tradentical.com",
        "mailto:bipulsin@gmail.com",
        "https://www.linkedin.com/in/bipulsahay",
        "https://tribe.tradentical.com",
        "PRESENT MY CARD",
        "Save Contact",
        "Share My Card",
        "Show My QR Code",
        "Scan to Connect with Me",
        "/static/css/visiting_card.css",
        "/static/img/tradentical_logo.png",
        "/static/js/qrcode_local.js",
        "/static/js/visiting_card.js",
    ]:
        assert expected in html, f"Missing expected content: {expected}"

    # Must be standalone (no authenticated app chrome, no external QR API)
    assert "user_chrome.js" not in html
    assert "api.qrserver.com" not in html
    assert "chart.googleapis.com" not in html


def test_static_visiting_card_assets_served_publicly():
    client = TestClient(app, follow_redirects=False)
    for asset in (
        "/static/css/visiting_card.css",
        "/static/img/tradentical_logo.png",
        "/static/js/qrcode_local.js",
        "/static/js/visiting_card.js",
    ):
        resp = client.get(asset)
        assert resp.status_code == 200, f"Static asset failed: {asset}"


def test_existing_public_routes_unaffected():
    client = TestClient(app, follow_redirects=False)
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json().get("status") == "ok"

    # Protected route still requires session and redirects to /login
    protected = client.get("/claims/new")
    assert protected.status_code == 303
    assert protected.headers.get("location") == "/login"

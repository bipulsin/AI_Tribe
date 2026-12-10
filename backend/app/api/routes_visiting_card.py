"""Public (no-auth) digital visiting card route for Bipul Sahay."""

from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse

from app.core.templates import templates

router = APIRouter(tags=["visiting_card"])

CARD_PROFILE = {
    "full_name": "Bipul Sahay",
    "designation": "Insurance Technology Consultant & Co-Founder",
    "organisation": "Tradentical – AI Insurance Tribe",
    "positioning": "Digital Transformation | InsurTech | AI",
    "experience": "30+ Years of Technology & Digital Leadership",
    "mobile_display": "+91 7001732466",
    "mobile_tel": "+917001732466",
    "whatsapp_url": "https://wa.me/917001732466",
    "primary_email": "bipul@tradentical.com",
    "secondary_email": "bipulsin@gmail.com",
    "linkedin_url": "https://www.linkedin.com/in/bipulsahay",
    "website_url": "https://tribe.tradentical.com",
    "canonical_url": "https://tribe.tradentical.com/bipul",
    "page_title": "Bipul Sahay | Insurance Technology Consultant & Co-Founder, Tradentical",
    "meta_description": (
        "Connect with Bipul Sahay, Insurance Technology Consultant and Co-Founder of Tradentical. "
        "Digital Transformation, InsurTech and AI. 30+ years of technology and digital leadership."
    ),
    "site_name": "Tradentical",
}


@router.get("/bipul", response_class=HTMLResponse)
async def bipul_visiting_card(request: Request):
    return templates.TemplateResponse(
        "visiting_card.html",
        {
            "request": request,
            "card": CARD_PROFILE,
        },
    )


@router.get("/bipul/", include_in_schema=False)
async def bipul_visiting_card_trailing_slash():
    return RedirectResponse(url="/bipul", status_code=308)

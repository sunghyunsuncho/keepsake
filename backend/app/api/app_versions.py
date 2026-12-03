"""앱 시작 전에 읽는 플랫폼별 최소 버전 설정."""

import re
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from app.api.deps import DbSession
from app.models.cloud import AppVersionSettings

router = APIRouter(tags=["app"])

Platform = Literal["ios", "android"]
VERSION = re.compile(r"^\d+(?:\.\d+){0,2}$")


class MinimumVersions(BaseModel):
    ios: str | None = None
    android: str | None = None


def normalize_version(value: str | None) -> str | None:
    value = (value or "").strip()
    if not value:
        return None
    if len(value) > 32 or not VERSION.fullmatch(value):
        raise ValueError("version must use 1, 1.2, or 1.2.3 format")
    # 숫자 비교와 표시를 일관되게 한다 (01.02.003 → 1.2.3).
    return ".".join(str(int(part)) for part in value.split("."))


def minimum_versions(db: DbSession) -> MinimumVersions:
    settings = db.get(AppVersionSettings, 1)
    return MinimumVersions(
        ios=settings.minimum_ios_version if settings else None,
        android=settings.minimum_android_version if settings else None,
    )


class AppVersionResponse(BaseModel):
    minimum_version: str | None


@router.get("/app-version")
def app_version(platform: Platform, db: DbSession) -> AppVersionResponse:
    """로그인 전에도 현재 플랫폼의 강제 업데이트 기준을 읽는다."""
    versions = minimum_versions(db)
    return AppVersionResponse(minimum_version=getattr(versions, platform))

"""앱 시작 전에 읽는 플랫폼별 최소 버전 설정."""

import re
import secrets
from typing import Literal

from fastapi import APIRouter, Header, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.dialects.postgresql import insert

from app.api.deps import DbSession
from app.config import get_settings
from app.models.cloud import AppBuild, AppVersionSettings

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


class BuildReport(BaseModel):
    platform: Platform
    version: str


@router.post("/app-version/builds", status_code=status.HTTP_204_NO_CONTENT, include_in_schema=False)
def report_build(
    body: BuildReport,
    db: DbSession,
    x_build_token: str | None = Header(None),
) -> None:
    """EAS 빌드가 성공하면 mobile/scripts/report-build-version.js가 버전을 알린다.

    관리자 화면의 최소 버전 목록이 이 기록에서 나온다. 같은 버전은 처음 기록만 남긴다.
    """
    expected = (get_settings().build_report_token or "").strip()
    if not expected:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if not secrets.compare_digest(x_build_token or "", expected):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED)
    try:
        version = normalize_version(body.version)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    if version is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "version is required")
    db.execute(
        insert(AppBuild)
        .values(platform=body.platform, version=version)
        .on_conflict_do_nothing(constraint="uq_app_build_version")
    )
    db.commit()

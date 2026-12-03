import logging
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Literal

import jwt
from fastapi import APIRouter, HTTPException, status
from jwt import PyJWKClient
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.activity import record
from app.api.deps import CurrentUser, DbSession
from app.cloud import UserGone, lock_user
from app.config import get_settings
from app.models.cloud import (
    AuthIdentity,
    CloudObject,
    Entitlement,
    Moment,
    SharedAlbumMember,
    SyncRecord,
    Usage,
    User,
)

log = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])

PROVIDERS = {
    "apple": ("https://appleid.apple.com/auth/keys", ("https://appleid.apple.com",)),
    "google": (
        "https://www.googleapis.com/oauth2/v3/certs",
        ("https://accounts.google.com", "accounts.google.com"),
    ),
}


class SignInRequest(BaseModel):
    provider: Literal["apple", "google"]
    identity_token: str = Field(max_length=8192)
    # Apple은 처음 승인할 때만 이메일을 알려준다. 이후 로그인에서는 비어 있다.
    email: str | None = Field(default=None, max_length=320)
    device_model: str | None = Field(default=None, max_length=100)


class SessionResponse(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    user_id: str


@lru_cache
def _jwks(url: str) -> PyJWKClient:
    # 키 목록을 요청마다 받지 않도록 클라이언트(내부 캐시 포함)를 재사용한다.
    return PyJWKClient(url)


def _audiences(provider: str) -> list[str]:
    settings = get_settings()
    raw = settings.apple_client_id if provider == "apple" else settings.google_client_id
    return [value.strip() for value in (raw or "").split(",") if value.strip()]


def verify_identity_token(provider: str, token: str) -> dict[str, object]:
    audiences = _audiences(provider)
    if not audiences:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, f"{provider} sign-in is off")
    jwks_url, issuers = PROVIDERS[provider]
    try:
        key = _jwks(jwks_url).get_signing_key_from_jwt(token).key
        # 서버 시계가 발급자보다 몇 초만 늦어도 방금 받은 토큰의 iat가 미래가 된다.
        claims = jwt.decode(
            token, key, algorithms=["RS256"], audience=audiences, leeway=timedelta(seconds=60)
        )
    except jwt.PyJWTError as exc:
        # 이유가 없으면 401을 추적할 수 없다. 서명 확인 전 aud/iss만 함께 남긴다.
        unverified = _unverified_claims(token)
        log.warning(
            "%s identity token rejected: %s (aud=%s iss=%s, expected aud=%s)",
            provider,
            exc,
            unverified.get("aud"),
            unverified.get("iss"),
            audiences,
        )
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "identity token is invalid") from exc
    if claims.get("iss") not in issuers or not isinstance(claims.get("sub"), str):
        log.warning("%s identity token rejected: iss=%s", provider, claims.get("iss"))
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "identity token is invalid")
    return claims


def _unverified_claims(token: str) -> dict[str, object]:
    try:
        return jwt.decode(token, options={"verify_signature": False})
    except jwt.PyJWTError:
        return {}


def issue_access_token(user_id: str) -> str:
    settings = get_settings()
    return jwt.encode(
        {
            "sub": user_id,
            "iss": settings.jwt_issuer,
            "exp": datetime.now(UTC) + timedelta(minutes=settings.jwt_ttl_minutes),
        },
        settings.jwt_secret,
        algorithm="HS256",
    )


@router.post("/sign-in", response_model=SessionResponse)
def sign_in(payload: SignInRequest, db: DbSession) -> SessionResponse:
    claims = verify_identity_token(payload.provider, payload.identity_token)
    subject = str(claims["sub"])
    user = _find_user(db, payload.provider, subject)
    new_user = user is None
    if user is None:
        claim_email = claims.get("email")
        user = User(email=payload.email or (claim_email if isinstance(claim_email, str) else None))
        db.add(user)
        db.flush()
        db.add(AuthIdentity(user_id=user.id, provider=payload.provider, subject=subject))
        db.add(Entitlement(user_id=user.id))
        db.add(Usage(user_id=user.id))
        try:
            db.commit()
        except IntegrityError:
            # 같은 계정의 첫 로그인이 동시에 두 번 왔다. 먼저 만들어진 계정을 쓴다.
            db.rollback()
            user = _find_user(db, payload.provider, subject)
            if user is None:
                raise
            new_user = False
    if payload.device_model == "OnePlus8Pro":
        user.store_test_device = True
    record(db, user.id, "signed_in", properties={"provider": payload.provider, "new": new_user})
    db.commit()
    return SessionResponse(access_token=issue_access_token(user.id), user_id=user.id)


def _find_user(db: DbSession, provider: str, subject: str) -> User | None:
    identity = db.scalar(
        select(AuthIdentity).where(
            AuthIdentity.provider == provider, AuthIdentity.subject == subject
        )
    )
    user = db.get(User, identity.user_id) if identity is not None else None
    if user is not None and user.deleted_at is not None:
        # 삭제 중인 계정(R2 정리 대기). 같은 Apple/Google 계정으로 새로 시작할 수 없게 잠시 막는다.
        raise HTTPException(status.HTTP_409_CONFLICT, "account deletion is in progress")
    return user


Provider = Literal["apple", "google"]


class LinkRequest(BaseModel):
    provider: Provider
    identity_token: str = Field(max_length=8192)


class SignInMethods(BaseModel):
    # 이 계정에 로그인할 수 있는 방법. 기기를 바꿔도(iOS ↔ Android) 같은 계정에 들어오려고 더한다.
    providers: list[Provider]


def sign_in_methods(db: DbSession, user_id: str) -> list[Provider]:
    found = set(db.scalars(select(AuthIdentity.provider).where(AuthIdentity.user_id == user_id)))
    return [provider for provider in ("apple", "google") if provider in found]  # type: ignore[misc]


def _is_empty(db: DbSession, user_id: str) -> bool:
    """처음 로그인만 해 보고 쓰지 않은 계정인지. 기록·앨범·고르기 이력·Cloud 파일·공유 앨범·구독이
    하나도 없어야 한다. 이런 계정만 지우고 로그인 방법을 옮긴다
    (기록이 있는 계정끼리는 합치지 않는다)."""
    for model in (Moment, SyncRecord, CloudObject, SharedAlbumMember):
        if db.scalar(select(model.user_id).where(model.user_id == user_id).limit(1)) is not None:
            return False
    entitlement = db.get(Entitlement, user_id)
    return entitlement is None or (
        entitlement.status == "none" and entitlement.access_override is None
    )


@router.post("/link", response_model=SignInMethods)
def link(payload: LinkRequest, user: CurrentUser, db: DbSession) -> SignInMethods:
    """지금 계정에 로그인 방법을 더한다. Apple로 쓰던 계정에 Google을 더해 두면 Android에서도 같은
    계정에 들어온다.

    그 Apple/Google 계정이 이미 다른 Keepsake 계정에 쓰이고 있으면, 그 계정이 비어 있을 때만
    지우고 옮긴다 (예: Android에서 Google로 먼저 들어가 봤다). 기록이 있으면 409로 거절한다.
    이메일이 같다고 자동으로 잇지 않는다 (Apple 이메일 가리기, 남의 계정이 붙는 위험).
    """
    claims = verify_identity_token(payload.provider, payload.identity_token)
    subject = str(claims["sub"])
    existing = db.scalar(
        select(AuthIdentity).where(
            AuthIdentity.provider == payload.provider, AuthIdentity.subject == subject
        )
    )
    if existing is not None and existing.user_id == user.id:
        return SignInMethods(providers=sign_in_methods(db, user.id))
    if payload.provider in sign_in_methods(db, user.id):
        # 같은 종류는 하나만 둔다. 다른 Google 계정으로 바꾸려면 먼저 연결을 끊는다.
        raise HTTPException(status.HTTP_409_CONFLICT, "this provider is already linked")
    other_id = existing.user_id if existing is not None else None
    # 두 계정을 늘 같은 순서로 잠근다 (서로 상대를 연결하는 요청이 겹쳐도 교착하지 않게).
    try:
        for user_id in sorted({user.id, *([other_id] if other_id else [])}):
            lock_user(db, user_id)
    except UserGone as exc:
        # 동시에 다른 요청이 빈 계정을 없앤 경우다. 오래 읽어 둔 identity를 계속 써서
        # 500을 내지 않고, 다시 로그인 방법 목록을 받은 뒤 재시도하도록 충돌로 돌려준다.
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "linked to another account") from exc
    if other_id is not None:
        other = db.get(User, other_id)
        if other is None or other.deleted_at is not None or not _is_empty(db, other_id):
            db.rollback()
            raise HTTPException(status.HTTP_409_CONFLICT, "linked to another account with data")
        # 빈 계정은 지운다 (로그인 방법·기기·사용량 행은 FK cascade). R2에는 그 계정의 파일이 없다.
        db.delete(other)
        db.flush()
    db.add(AuthIdentity(user_id=user.id, provider=payload.provider, subject=subject))
    if user.email is None and isinstance(claims.get("email"), str):
        user.email = str(claims["email"])
    record(
        db,
        user.id,
        "sign_in_linked",
        properties={"provider": payload.provider, "replaced_empty": other_id is not None},
    )
    try:
        db.commit()
    except IntegrityError as exc:
        # 그 사이 같은 Apple/Google 계정으로 새 계정이 만들어졌다.
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "linked to another account") from exc
    return SignInMethods(providers=sign_in_methods(db, user.id))


@router.delete("/link/{provider}", response_model=SignInMethods)
def unlink(provider: Provider, user: CurrentUser, db: DbSession) -> SignInMethods:
    """로그인 방법을 뺀다. 마지막 하나는 뺄 수 없다 (그 계정에 다시 들어올 방법이 없어진다)."""
    lock_user(db, user.id)
    methods = sign_in_methods(db, user.id)
    if provider not in methods:
        return SignInMethods(providers=methods)
    if len(methods) <= 1:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "the last sign-in method cannot be removed")
    db.execute(
        AuthIdentity.__table__.delete().where(
            AuthIdentity.user_id == user.id, AuthIdentity.provider == provider
        )
    )
    record(db, user.id, "sign_in_unlinked", properties={"provider": provider})
    db.commit()
    return SignInMethods(providers=sign_in_methods(db, user.id))

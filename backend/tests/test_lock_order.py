"""동시에 온 요청이 서로의 잠금을 기다리다 멈추지 않는지 (잠그는 순서: app/shared.py 맨 위).

먼저 온 요청을 정한 SQL 직후에 세워 두고, 나중 요청이 잠금에 걸리거나 끝난 뒤에 이어서 돌린다.
순서가 어긋나면 Postgres가 둘 중 하나를 DeadlockDetected로 끊는다.
"""

import hashlib
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

import httpx
from sqlalchemy import event, text

from app import jobs
from app.models.cloud import SharedAlbum
from tests.test_shared_albums import (  # noqa: F401
    add,
    invite_and_join,
    items,
    new_album,
    push_moment,
    small_plan,
    store,
    subscriber,
    usage,
)

WAITING = text(
    "SELECT count(*) FROM pg_stat_activity"
    " WHERE datname = current_database() AND wait_event_type = 'Lock'"
)


def overlap(engine, first: Callable, second: Callable, *pause_after: str):
    """first가 pause_after로 시작하는 SQL을 (여럿이면 차례로 모두) 실행한 직후 second를 겹쳐
    돌린다."""
    waiting_for = list(pause_after)
    paused = threading.Event()
    futures = []

    def pause(_conn, _cursor, statement, *_):
        if not waiting_for or not " ".join(statement.split()).startswith(waiting_for[0]):
            return
        waiting_for.pop(0)
        if waiting_for:
            return
        paused.set()
        futures.append(pool.submit(second))
        deadline = time.monotonic() + 5
        with engine.connect() as watcher:
            while time.monotonic() < deadline and not futures[0].done():
                if watcher.scalar(WAITING):
                    return
                watcher.rollback()  # 트랜잭션 안에서는 pg_stat_activity가 바뀌지 않는다.
                time.sleep(0.01)

    with ThreadPoolExecutor(2) as pool:
        event.listen(engine, "after_cursor_execute", pause)
        try:
            response = pool.submit(first).result(timeout=20)
            assert paused.is_set(), f"{waiting_for} was not executed"
            return response, futures[0].result(timeout=20)
        finally:
            event.remove(engine, "after_cursor_execute", pause)


def uploaded(client, headers, moment_id: str, variant: str, body: bytes) -> Callable:
    """파일까지 올리고, 완료 요청만 남긴다."""
    info = client.post(
        "/uploads",
        headers=headers,
        json={
            "moment_id": moment_id,
            "variant": variant,
            "size": len(body),
            "content_type": "image/jpeg",
            "md5": hashlib.md5(body).hexdigest(),
        },
    ).json()
    assert httpx.put(info["upload_url"], content=body, headers=info["headers"]).status_code == 200
    return lambda: client.post(f"/uploads/{info['id']}/complete", headers=headers)


def assert_usage_is_exact(client, db, *people: dict) -> None:
    def snapshot():
        db.expire_all()
        albums = {row.id: row.bytes_total for row in db.query(SharedAlbum)}
        return albums, [usage(client, headers) for headers in people]

    before = snapshot()
    db.rollback()
    jobs.reconcile_shared_usage(db)
    assert snapshot() == before


def test_writing_a_caption_while_the_upload_completes(client, db, engine):
    # Sentry KEEPSAKE-BACKEND-7. 글 쓰기는 항목 → 사용자(활동 기록의 FK),
    # 업로드 완료는 사용자 → 항목 순으로 잠갔다.
    _, a = subscriber(client)
    album_id = new_album(client, a)["id"]
    moment_id = push_moment(client, a)
    add(client, a, album_id, moment_id)
    [item] = items(client, a, album_id)
    complete = uploaded(client, a, moment_id, "display", b"12345")

    caption, completed = overlap(
        engine,
        lambda: client.patch(
            f"/shared-albums/{album_id}/items/{item['id']}", headers=a, json={"caption": "바다"}
        ),
        complete,
        "UPDATE shared_album_items SET caption",
    )

    assert (caption.status_code, completed.status_code) == (204, 204)
    assert items(client, a, album_id)[0]["caption"] == "바다"
    assert_usage_is_exact(client, db, a)


def test_adding_items_while_another_upload_to_the_album_completes(client, db, engine):
    # 담기는 앨범 → 사용자(활동 기록의 FK), 업로드 완료는 사용자 → 앨범.
    _, a = subscriber(client)
    album_id = new_album(client, a)["id"]
    uploading, other = push_moment(client, a), push_moment(client, a)
    add(client, a, album_id, uploading)
    complete = uploaded(client, a, uploading, "display", b"12345")

    added, completed = overlap(
        engine,
        lambda: add(client, a, album_id, other),
        complete,
        "SELECT shared_albums.id",
    )

    assert (added.status_code, completed.status_code) == (200, 204)
    assert_usage_is_exact(client, db, a)


def test_removing_my_photo_everywhere_while_an_admin_removes_it(client, db, engine):
    # 여러 앨범에서 뺄 때는 앨범을 모두 잠근 뒤에 shared_moments를 잠근다.
    _, admin = subscriber(client)
    _, a = subscriber(client)
    moment_id = push_moment(client, a)
    store(client, a, moment_id, "display", b"12345")
    album_ids = sorted(new_album(client, admin, allocated=20)["id"] for _ in range(2))
    for album_id in album_ids:
        invite_and_join(client, admin, album_id, a, "A")
        add(client, a, album_id, moment_id)
    [item] = items(client, admin, album_ids[1])

    mine, removed = overlap(
        engine,
        lambda: client.post(
            "/shared-albums/my-items/remove", headers=a, json={"moment_ids": [moment_id]}
        ),
        lambda: client.delete(f"/shared-albums/{album_ids[1]}/items/{item['id']}", headers=admin),
        "SELECT shared_moments.user_id",
    )

    assert (mine.status_code, removed.status_code) == (200, 204)
    assert_usage_is_exact(client, db, a, admin)

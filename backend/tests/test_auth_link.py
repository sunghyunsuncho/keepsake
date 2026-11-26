"""로그인 방법 연결 (Apple 계정에 Google을 더해 Android에서도 같은 계정에 들어온다).

test_cloud.py와 같이 토큰 검증을 바꿔 두어 identity_token이 곧 subject다.
"""

from uuid import uuid4

from fastapi.testclient import TestClient

from tests.test_cloud import moment, sign_in, webhook


def google_sign_in(client: TestClient, subject: str) -> tuple[str, dict[str, str]]:
    response = client.post("/auth/sign-in", json={"provider": "google", "identity_token": subject})
    assert response.status_code == 200, response.text
    body = response.json()
    return body["user_id"], {"Authorization": f"Bearer {body['access_token']}"}


def link(client: TestClient, headers: dict, provider: str, subject: str):
    return client.post(
        "/auth/link", headers=headers, json={"provider": provider, "identity_token": subject}
    )


def methods(client: TestClient, headers: dict) -> list[str]:
    return client.get("/account", headers=headers).json()["sign_in_methods"]


def test_linking_google_lets_the_same_account_sign_in_on_android(client):
    user_id, apple = sign_in(client)
    assert methods(client, apple) == ["apple"]
    google = str(uuid4())
    linked = link(client, apple, "google", google)
    assert linked.status_code == 200, linked.text
    assert linked.json()["providers"] == ["apple", "google"]
    # 다시 연결해도 그대로다.
    assert link(client, apple, "google", google).json()["providers"] == ["apple", "google"]
    # Android에서 Google로 들어가면 같은 계정이다.
    same_id, _ = google_sign_in(client, google)
    assert same_id == user_id


def test_an_empty_account_is_replaced_but_one_with_records_is_not(client, db):
    _, apple = sign_in(client)
    # Android에서 Google로 먼저 들어가 봤지만 아무것도 하지 않은 계정
    google = str(uuid4())
    empty_id, empty = google_sign_in(client, google)
    assert link(client, apple, "google", google).status_code == 200
    # 빈 계정은 지워져 그 세션은 더 쓸 수 없다.
    assert client.get("/account", headers=empty).status_code == 401

    _, other_apple = sign_in(client)
    used = str(uuid4())
    used_id, used_headers = google_sign_in(client, used)
    pushed = client.post(
        "/sync/push",
        headers=used_headers,
        json={"moments": [moment(str(uuid4()), "2026-10-01T00:00:00Z")]},
    )
    assert pushed.status_code == 200
    refused = link(client, other_apple, "google", used)
    assert refused.status_code == 409
    assert refused.json()["detail"] == "linked to another account with data"
    assert client.get("/account", headers=used_headers).json()["user_id"] == used_id

    # 구독 중인 계정도 비어 있다고 보지 않는다.
    _, third = sign_in(client)
    paid = str(uuid4())
    paid_id, _ = google_sign_in(client, paid)
    webhook(client, paid_id, "INITIAL_PURCHASE")
    assert link(client, third, "google", paid).status_code == 409


def test_one_account_per_provider_and_the_last_method_stays(client):
    _, apple = sign_in(client)
    assert link(client, apple, "google", str(uuid4())).status_code == 200
    # 다른 Google 계정으로 바꾸려면 먼저 끊는다.
    assert link(client, apple, "google", str(uuid4())).status_code == 409
    unlinked = client.delete("/auth/link/google", headers=apple)
    assert unlinked.json()["providers"] == ["apple"]
    last = client.delete("/auth/link/apple", headers=apple)
    assert last.status_code == 409
    assert methods(client, apple) == ["apple"]

from datetime import datetime, timedelta, timezone
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.main import create_app


@pytest.fixture
def api(tmp_path):
    database = tmp_path / "test.sqlite3"
    application = create_app(database)
    with TestClient(application) as client:
        yield client, database


def register(client, email="guest@example.com"):
    response = client.post(
        "/api/auth/register",
        json={"name": "Guest", "email": email, "password": "correct horse battery"},
    )
    assert response.status_code == 201
    return response.json()["access_token"]


def event_payload(**overrides):
    payload = {
        "code": "EVT-100",
        "name": "Future Sounds",
        "venue": "Main Hall",
        "category": "concert",
        "starts_at": (datetime.now(timezone.utc) + timedelta(days=30)).isoformat(),
        "ticket_price": 24.5,
        "seats_available": 10,
    }
    return payload | overrides


def create_admin(client, database):
    register(client, "admin@example.com")
    with sqlite3.connect(database) as connection:
        connection.execute("UPDATE users SET role = 'admin' WHERE email = ?", ("admin@example.com",))
    response = client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "correct horse battery"},
    )
    return response.json()["access_token"]


def test_registration_login_and_admin_only_event_creation(api):
    client, database = api
    user_token = register(client)
    denied = client.post(
        "/api/events",
        json=event_payload(),
        headers={"Authorization": f"Bearer {user_token}"},
    )
    assert denied.status_code == 403

    admin_token = create_admin(client, database)
    created = client.post(
        "/api/events",
        json=event_payload(),
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert created.status_code == 201
    assert created.json()["code"] == "EVT-100"


def test_duplicate_registration_is_rejected_and_password_can_be_used_to_log_in(api):
    client, _ = api
    register(client)
    duplicate = client.post(
        "/api/auth/register",
        json={"name": "Guest", "email": "GUEST@example.com", "password": "correct horse battery"},
    )
    assert duplicate.status_code == 409
    login = client.post(
        "/api/auth/login",
        json={"email": "guest@example.com", "password": "correct horse battery"},
    )
    assert login.status_code == 200
    assert login.json()["user"]["email"] == "guest@example.com"


def test_duplicate_event_code_is_rejected_on_create_and_update(api):
    client, database = api
    token = create_admin(client, database)
    headers = {"Authorization": f"Bearer {token}"}
    first = client.post("/api/events", json=event_payload(), headers=headers)
    duplicate_create = client.post(
        "/api/events",
        json=event_payload(code="evt-100"),
        headers=headers,
    )
    duplicate = client.post(
        "/api/events",
        json=event_payload(code="EVT-200"),
        headers=headers,
    )
    assert first.status_code == duplicate.status_code == 201
    assert duplicate_create.status_code == 409
    assert "code" in duplicate_create.json()["detail"].lower()
    rejected = client.put(
        f"/api/events/{duplicate.json()['id']}",
        json=event_payload(code="EVT-100"),
        headers=headers,
    )
    assert rejected.status_code == 409
    assert "code" in rejected.json()["detail"].lower()


def test_admin_can_update_and_delete_an_event(api):
    client, database = api
    headers = {"Authorization": f"Bearer {create_admin(client, database)}"}
    created = client.post("/api/events", json=event_payload(), headers=headers).json()
    updated = client.put(
        f"/api/events/{created['id']}",
        json=event_payload(code="EVT-UPDATED", name="New Sounds"),
        headers=headers,
    )
    assert updated.status_code == 200
    assert updated.json()["code"] == "EVT-UPDATED"
    assert updated.json()["name"] == "New Sounds"
    deleted = client.delete(f"/api/events/{created['id']}", headers=headers)
    assert deleted.status_code == 204
    assert client.get("/api/events").json() == []


@pytest.mark.parametrize("tickets", [0, -1, 1.5, 11])
def test_invalid_booking_does_not_consume_seats(api, tickets):
    client, database = api
    admin_token = create_admin(client, database)
    event = client.post(
        "/api/events",
        json=event_payload(),
        headers={"Authorization": f"Bearer {admin_token}"},
    ).json()
    user_token = register(client)
    response = client.post(
        f"/api/events/{event['id']}/book",
        json={"tickets": tickets},
        headers={"Authorization": f"Bearer {user_token}"},
    )
    expected_status = 409 if tickets == 11 else 422
    assert response.status_code == expected_status
    current = client.get("/api/events").json()
    assert current[0]["seats_available"] == 10


def test_booking_snapshots_price_and_cancellation_restores_seats_once(api):
    client, database = api
    admin_token = create_admin(client, database)
    headers = {"Authorization": f"Bearer {admin_token}"}
    event = client.post("/api/events", json=event_payload(), headers=headers).json()
    user_token = register(client)
    user_headers = {"Authorization": f"Bearer {user_token}"}
    booking = client.post(
        f"/api/events/{event['id']}/book",
        json={"tickets": 2},
        headers=user_headers,
    )
    assert booking.status_code == 201
    assert booking.json()["total_price"] == 49.0
    assert client.get("/api/events").json()[0]["seats_available"] == 8

    cancelled = client.post(f"/api/bookings/{booking.json()['id']}/cancel", headers=user_headers)
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"
    assert client.get("/api/events").json()[0]["seats_available"] == 10
    assert client.post(
        f"/api/bookings/{booking.json()['id']}/cancel",
        headers=user_headers,
    ).status_code == 409


def test_cannot_book_past_event_or_cancel_another_users_booking(api):
    client, database = api
    admin_token = create_admin(client, database)
    event = client.post(
        "/api/events",
        json=event_payload(
            starts_at=(datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        ),
        headers={"Authorization": f"Bearer {admin_token}"},
    ).json()
    first_user = register(client)
    booking = client.post(
        f"/api/events/{event['id']}/book",
        json={"tickets": 1},
        headers={"Authorization": f"Bearer {first_user}"},
    )
    assert booking.status_code == 409
    assert client.get("/api/events").json() == []

    future_event = client.post(
        "/api/events",
        json=event_payload(code="EVT-300"),
        headers={"Authorization": f"Bearer {admin_token}"},
    ).json()
    booking = client.post(
        f"/api/events/{future_event['id']}/book",
        json={"tickets": 1},
        headers={"Authorization": f"Bearer {first_user}"},
    )
    second_user = register(client, "other@example.com")
    denied = client.post(
        f"/api/bookings/{booking.json()['id']}/cancel",
        headers={"Authorization": f"Bearer {second_user}"},
    )
    assert denied.status_code == 403


def test_search_filters_events_by_name_venue_category_and_price(api):
    client, database = api
    token = create_admin(client, database)
    headers = {"Authorization": f"Bearer {token}"}
    client.post("/api/events", json=event_payload(), headers=headers)
    client.post(
        "/api/events",
        json=event_payload(code="EVT-200", name="Design Summit", venue="North Center",
                           category="conference", ticket_price=80),
        headers=headers,
    )
    response = client.get("/api/events/search?venue=main&category=concert&max_price=30")
    assert [item["name"] for item in response.json()] == ["Future Sounds"]
    event_day = event_payload()["starts_at"][:10]
    date_range = client.get(
        "/api/events/search",
        params={"start_date": event_day, "end_date": event_day},
    )
    assert [item["name"] for item in date_range.json()] == ["Future Sounds", "Design Summit"]


def test_admin_can_add_seats_and_bookings_cannot_be_cancelled_after_event_starts(api):
    client, database = api
    admin_token = create_admin(client, database)
    admin_headers = {"Authorization": f"Bearer {admin_token}"}
    event = client.post(
        "/api/events",
        json=event_payload(seats_available=1),
        headers=admin_headers,
    ).json()
    updated = client.post(
        f"/api/events/{event['id']}/add-seats",
        json={"seats": 3},
        headers=admin_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["seats_available"] == 4

    user_token = register(client)
    booking = client.post(
        f"/api/events/{event['id']}/book",
        json={"tickets": 1},
        headers={"Authorization": f"Bearer {user_token}"},
    ).json()
    with sqlite3.connect(database) as connection:
        connection.execute(
            "UPDATE events SET starts_at = ? WHERE id = ?",
            ((datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat(), event["id"]),
        )
    cancelled = client.post(
        f"/api/bookings/{booking['id']}/cancel",
        headers={"Authorization": f"Bearer {user_token}"},
    )
    assert cancelled.status_code == 409
    bookings = client.get(
        "/api/bookings/me", headers={"Authorization": f"Bearer {user_token}"}
    ).json()
    assert bookings[0]["status"] == "confirmed"

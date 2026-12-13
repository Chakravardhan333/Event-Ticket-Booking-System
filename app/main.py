from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
from contextlib import asynccontextmanager, closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Any
from uuid import uuid4

import jwt
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

DATABASE_PATH = Path(os.getenv("DATABASE_PATH", "data/tickets.sqlite3"))
JWT_SECRET = os.getenv("JWT_SECRET", "development-only-change-me-replace-before-deploy")
JWT_ALGORITHM = "HS256"
PASSWORD_ITERATIONS = 310_000


class RegisterInput(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    password: str = Field(min_length=10, max_length=128)


class LoginInput(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class EventInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    code: str = Field(min_length=2, max_length=40)
    name: str = Field(min_length=2, max_length=160)
    venue: str = Field(min_length=2, max_length=160)
    category: str = Field(min_length=2, max_length=60)
    starts_at: datetime
    ticket_price: Decimal = Field(ge=0, max_digits=10, decimal_places=2)
    seats_available: int = Field(strict=True, ge=0)

    @field_validator("starts_at")
    @classmethod
    def normalize_start_time(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class BookingInput(BaseModel):
    tickets: int = Field(strict=True, ge=1)


class SeatsInput(BaseModel):
    seats: int = Field(strict=True, ge=1)


def _connect(database: Path) -> sqlite3.Connection:
    database.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(database, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def _initialize(database: Path) -> None:
    with closing(_connect(database)) as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (
                id TEXT PRIMARY KEY,
                code TEXT NOT NULL UNIQUE COLLATE NOCASE,
                name TEXT NOT NULL,
                venue TEXT NOT NULL,
                category TEXT NOT NULL,
                starts_at TEXT NOT NULL,
                ticket_price REAL NOT NULL CHECK (ticket_price >= 0),
                seats_available INTEGER NOT NULL CHECK (seats_available >= 0),
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS bookings (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id),
                event_id TEXT NOT NULL REFERENCES events(id),
                tickets INTEGER NOT NULL CHECK (tickets >= 1),
                total_price REAL NOT NULL CHECK (total_price >= 0),
                booked_at TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('confirmed', 'cancelled'))
            );
            CREATE INDEX IF NOT EXISTS idx_events_starts_at ON events(starts_at);
            CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id, booked_at);
            """
        )
        connection.commit()
        admin_email = os.getenv("KATA_ADMIN_EMAIL")
        admin_password = os.getenv("KATA_ADMIN_PASSWORD")
        if admin_email and admin_password:
            existing = connection.execute(
                "SELECT id FROM users WHERE email = ?", (admin_email,)
            ).fetchone()
            if existing is None:
                connection.execute(
                    """INSERT INTO users (id, name, email, password_hash, role, created_at)
                       VALUES (?, ?, ?, ?, 'admin', ?)""",
                    (
                        str(uuid4()),
                        "Event Admin",
                        admin_email,
                        _hash_password(admin_password),
                        _now(),
                    ),
                )
                connection.commit()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )
    return f"{salt.hex()}:{digest.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt_hex, digest_hex = stored_hash.split(":", maxsplit=1)
        digest = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            bytes.fromhex(salt_hex),
            PASSWORD_ITERATIONS,
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except ValueError:
        return False


def _issue_token(user: sqlite3.Row) -> str:
    return jwt.encode(
        {
            "sub": user["id"],
            "role": user["role"],
            "exp": datetime.now(timezone.utc) + timedelta(hours=12),
        },
        JWT_SECRET,
        algorithm=JWT_ALGORITHM,
    )


def _event_dict(row: sqlite3.Row) -> dict[str, Any]:
    return dict(row)


def _booking_dict(row: sqlite3.Row) -> dict[str, Any]:
    return dict(row)


def _is_past(starts_at: str) -> bool:
    event_time = datetime.fromisoformat(starts_at)
    if event_time.tzinfo is None:
        event_time = event_time.replace(tzinfo=timezone.utc)
    return event_time <= datetime.now(timezone.utc)


def create_app(database_path: str | Path = DATABASE_PATH) -> FastAPI:
    database = Path(database_path)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        _initialize(database)
        yield

    application = FastAPI(
        title="Event Ticket Booking API", version="1.0.0", lifespan=lifespan
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=os.getenv(
            "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
        ).split(","),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def current_user(
        authorization: str | None = Header(default=None),
    ) -> dict[str, str]:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="A bearer token is required")
        token = authorization.removeprefix("Bearer ")
        try:
            claims = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        except jwt.InvalidTokenError as error:
            raise HTTPException(status_code=401, detail="Invalid or expired token") from error
        with closing(_connect(database)) as connection:
            user = connection.execute(
                "SELECT id, name, email, role FROM users WHERE id = ?",
                (claims.get("sub"),),
            ).fetchone()
        if user is None:
            raise HTTPException(status_code=401, detail="User no longer exists")
        return dict(user)

    def admin_user(
        user: dict[str, str] = Depends(current_user),
    ) -> dict[str, str]:
        if user["role"] != "admin":
            raise HTTPException(status_code=403, detail="Administrator access required")
        return user

    @application.post("/api/auth/register", status_code=201)
    def register(payload: RegisterInput) -> dict[str, Any]:
        user_id = str(uuid4())
        with closing(_connect(database)) as connection:
            try:
                connection.execute(
                    """INSERT INTO users (id, name, email, password_hash, created_at)
                       VALUES (?, ?, ?, ?, ?)""",
                    (
                        user_id,
                        payload.name,
                        payload.email.lower(),
                        _hash_password(payload.password),
                        _now(),
                    ),
                )
                connection.commit()
            except sqlite3.IntegrityError as error:
                raise HTTPException(status_code=409, detail="An account with this email already exists") from error
            user = connection.execute(
                "SELECT id, name, email, role FROM users WHERE id = ?", (user_id,)
            ).fetchone()
        return {"access_token": _issue_token(user), "token_type": "bearer", "user": dict(user)}

    @application.post("/api/auth/login")
    def login(payload: LoginInput) -> dict[str, Any]:
        with closing(_connect(database)) as connection:
            user = connection.execute(
                "SELECT * FROM users WHERE email = ?", (payload.email.lower(),)
            ).fetchone()
        if user is None or not _verify_password(payload.password, user["password_hash"]):
            raise HTTPException(status_code=401, detail="Email or password is incorrect")
        public_user = {key: user[key] for key in ("id", "name", "email", "role")}
        return {
            "access_token": _issue_token(user),
            "token_type": "bearer",
            "user": public_user,
        }

    def find_events(
        name: str | None,
        venue: str | None,
        category: str | None,
        start_date: datetime | None,
        end_date: datetime | None,
        min_price: Decimal | None,
        max_price: Decimal | None,
    ) -> list[dict[str, Any]]:
        clauses = ["starts_at > ?"]
        values: list[Any] = [_now()]
        for column, value in (("name", name), ("venue", venue), ("category", category)):
            if value:
                clauses.append(f"{column} LIKE ? COLLATE NOCASE")
                values.append(f"%{value}%")
        if start_date:
            if start_date.tzinfo is None:
                start_date = start_date.replace(tzinfo=timezone.utc)
            else:
                start_date = start_date.astimezone(timezone.utc)
            clauses.append("starts_at >= ?")
            values.append(start_date.isoformat())
        if end_date:
            if end_date.tzinfo is None:
                end_date = end_date.replace(tzinfo=timezone.utc)
            else:
                end_date = end_date.astimezone(timezone.utc)
            if end_date.hour == end_date.minute == end_date.second == end_date.microsecond == 0:
                clauses.append("starts_at < ?")
                values.append((end_date + timedelta(days=1)).isoformat())
            else:
                clauses.append("starts_at <= ?")
                values.append(end_date.isoformat())
        if min_price is not None:
            clauses.append("ticket_price >= ?")
            values.append(float(min_price))
        if max_price is not None:
            clauses.append("ticket_price <= ?")
            values.append(float(max_price))
        with closing(_connect(database)) as connection:
            rows = connection.execute(
                f"SELECT * FROM events WHERE {' AND '.join(clauses)} ORDER BY starts_at",
                values,
            ).fetchall()
        return [_event_dict(row) for row in rows]

    def event_filters(
        name: Annotated[str | None, Query(max_length=160)] = None,
        venue: Annotated[str | None, Query(max_length=160)] = None,
        category: Annotated[str | None, Query(max_length=60)] = None,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
        min_price: Annotated[Decimal | None, Query(ge=0)] = None,
        max_price: Annotated[Decimal | None, Query(ge=0)] = None,
    ) -> dict[str, Any]:
        if start_date and end_date and start_date > end_date:
            raise HTTPException(status_code=422, detail="start_date must be before end_date")
        if min_price is not None and max_price is not None and min_price > max_price:
            raise HTTPException(status_code=422, detail="min_price must not exceed max_price")
        return {
            "name": name,
            "venue": venue,
            "category": category,
            "start_date": start_date,
            "end_date": end_date,
            "min_price": min_price,
            "max_price": max_price,
        }

    @application.get("/api/events")
    def list_events(    filters: dict[str, Any] = Depends(event_filters)) -> list[dict[str, Any]]:
        return find_events(**filters)

    @application.get("/api/events/search")
    def search_events(    filters: dict[str, Any] = Depends(event_filters)) -> list[dict[str, Any]]:
        return find_events(**filters)

    @application.post("/api/events", status_code=201)
    def create_event(
        payload: EventInput,
        _: dict[str, str] = Depends(admin_user),
    ) -> dict[str, Any]:
        event_id = str(uuid4())
        with closing(_connect(database)) as connection:
            try:
                connection.execute(
                    """INSERT INTO events
                       (id, code, name, venue, category, starts_at, ticket_price, seats_available, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        event_id,
                        payload.code,
                        payload.name,
                        payload.venue,
                        payload.category,
                        payload.starts_at.isoformat(),
                        float(payload.ticket_price),
                        payload.seats_available,
                        _now(),
                    ),
                )
                connection.commit()
            except sqlite3.IntegrityError as error:
                raise HTTPException(status_code=409, detail="An event with this code already exists") from error
            row = connection.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
        return _event_dict(row)

    @application.put("/api/events/{event_id}")
    def update_event(
        event_id: str,
        payload: EventInput,
        _: dict[str, str] = Depends(admin_user),
    ) -> dict[str, Any]:
        with closing(_connect(database)) as connection:
            try:
                cursor = connection.execute(
                    """UPDATE events SET code = ?, name = ?, venue = ?, category = ?,
                       starts_at = ?, ticket_price = ?, seats_available = ? WHERE id = ?""",
                    (
                        payload.code,
                        payload.name,
                        payload.venue,
                        payload.category,
                        payload.starts_at.isoformat(),
                        float(payload.ticket_price),
                        payload.seats_available,
                        event_id,
                    ),
                )
                if cursor.rowcount == 0:
                    raise HTTPException(status_code=404, detail="Event not found")
                connection.commit()
            except sqlite3.IntegrityError as error:
                raise HTTPException(status_code=409, detail="An event with this code already exists") from error
            row = connection.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
        return _event_dict(row)

    @application.delete("/api/events/{event_id}", status_code=204)
    def delete_event(
        event_id: str,
        _: dict[str, str] = Depends(admin_user),
    ) -> None:
        with closing(_connect(database)) as connection:
            try:
                cursor = connection.execute("DELETE FROM events WHERE id = ?", (event_id,))
                if cursor.rowcount == 0:
                    raise HTTPException(status_code=404, detail="Event not found")
                connection.commit()
            except sqlite3.IntegrityError as error:
                raise HTTPException(
                    status_code=409,
                    detail="Events with existing bookings cannot be deleted",
                ) from error

    @application.post("/api/events/{event_id}/book", status_code=201)
    def book_event(
        event_id: str,
        payload: BookingInput,
        user: dict[str, str] = Depends(current_user),
    ) -> dict[str, Any]:
        with closing(_connect(database)) as connection:
            try:
                connection.execute("BEGIN IMMEDIATE")
                event = connection.execute(
                    "SELECT * FROM events WHERE id = ?", (event_id,)
                ).fetchone()
                if event is None:
                    raise HTTPException(status_code=404, detail="Event not found")
                if _is_past(event["starts_at"]):
                    raise HTTPException(status_code=409, detail="This event has already started")
                if payload.tickets > event["seats_available"]:
                    raise HTTPException(status_code=409, detail="Not enough seats are available")
                connection.execute(
                    "UPDATE events SET seats_available = seats_available - ? WHERE id = ?",
                    (payload.tickets, event_id),
                )
                booking_id = str(uuid4())
                total_price = float(Decimal(str(event["ticket_price"])) * payload.tickets)
                connection.execute(
                    """INSERT INTO bookings
                       (id, user_id, event_id, tickets, total_price, booked_at, status)
                       VALUES (?, ?, ?, ?, ?, ?, 'confirmed')""",
                    (booking_id, user["id"], event_id, payload.tickets, total_price, _now()),
                )
                connection.commit()
            except HTTPException:
                connection.rollback()
                raise
            row = connection.execute(
                "SELECT * FROM bookings WHERE id = ?", (booking_id,)
            ).fetchone()
        return _booking_dict(row)

    @application.post("/api/events/{event_id}/add-seats")
    def add_seats(
        event_id: str,
        payload: SeatsInput,
        _: dict[str, str] = Depends(admin_user),
    ) -> dict[str, Any]:
        with closing(_connect(database)) as connection:
            cursor = connection.execute(
                "UPDATE events SET seats_available = seats_available + ? WHERE id = ?",
                (payload.seats, event_id),
            )
            if cursor.rowcount == 0:
                raise HTTPException(status_code=404, detail="Event not found")
            connection.commit()
            row = connection.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
        return _event_dict(row)

    @application.get("/api/bookings/me")
    def my_bookings(
        user: dict[str, str] = Depends(current_user),
    ) -> list[dict[str, Any]]:
        with closing(_connect(database)) as connection:
            rows = connection.execute(
                """SELECT b.*, e.code AS event_code, e.name AS event_name,
                          e.venue, e.starts_at
                   FROM bookings b JOIN events e ON e.id = b.event_id
                   WHERE b.user_id = ? ORDER BY b.booked_at DESC""",
                (user["id"],),
            ).fetchall()
        return [_booking_dict(row) for row in rows]

    @application.post("/api/bookings/{booking_id}/cancel")
    def cancel_booking(
        booking_id: str,
        user: dict[str, str] = Depends(current_user),
    ) -> dict[str, Any]:
        with closing(_connect(database)) as connection:
            try:
                connection.execute("BEGIN IMMEDIATE")
                booking = connection.execute(
                    """SELECT b.*, e.starts_at FROM bookings b
                       JOIN events e ON e.id = b.event_id WHERE b.id = ?""",
                    (booking_id,),
                ).fetchone()
                if booking is None:
                    raise HTTPException(status_code=404, detail="Booking not found")
                if booking["user_id"] != user["id"]:
                    raise HTTPException(status_code=403, detail="You can only cancel your own bookings")
                if booking["status"] == "cancelled":
                    raise HTTPException(status_code=409, detail="This booking has already been cancelled")
                if _is_past(booking["starts_at"]):
                    raise HTTPException(status_code=409, detail="Bookings cannot be cancelled after an event starts")
                connection.execute(
                    "UPDATE bookings SET status = 'cancelled' WHERE id = ?", (booking_id,)
                )
                connection.execute(
                    "UPDATE events SET seats_available = seats_available + ? WHERE id = ?",
                    (booking["tickets"], booking["event_id"]),
                )
                connection.commit()
            except HTTPException:
                connection.rollback()
                raise
            row = connection.execute(
                "SELECT * FROM bookings WHERE id = ?", (booking_id,)
            ).fetchone()
        return _booking_dict(row)

    return application


app = create_app()

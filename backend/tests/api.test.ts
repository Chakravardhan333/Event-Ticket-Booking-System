import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app";

const prisma = new PrismaClient();
const app = createApp(prisma);

function futureDate(days = 30): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function eventPayload(overrides: Record<string, unknown> = {}) {
  return {
    code: "EVT-100",
    name: "Future Sounds",
    venue: "Main Hall",
    category: "concert",
    starts_at: futureDate(),
    ticket_price: 24.5,
    seats_available: 10,
    ...overrides,
  };
}

async function register(email = "guest@example.com"): Promise<string> {
  const response = await request(app).post("/api/auth/register").send({
    name: "Guest",
    email,
    password: "correct horse battery",
  });
  expect(response.status).toBe(201);
  return response.body.access_token as string;
}

async function createAdmin(): Promise<string> {
  await register("admin@example.com");
  await prisma.user.update({
    where: { email: "admin@example.com" },
    data: { role: "admin" },
  });
  const response = await request(app).post("/api/auth/login").send({
    email: "admin@example.com",
    password: "correct horse battery",
  });
  return response.body.access_token as string;
}

async function createEvent(token: string, payload = eventPayload()) {
  return request(app)
    .post("/api/events")
    .set("Authorization", `Bearer ${token}`)
    .send(payload);
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await prisma.booking.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("authentication and event administration", () => {
  it("preserves password whitespace and rejects values beyond bcrypt's byte limit", async () => {
    const password = "  a password with spaces  ";
    const registered = await request(app).post("/api/auth/register").send({
      name: "Guest",
      email: "spaces@example.com",
      password,
    });
    expect(registered.status).toBe(201);
    const login = await request(app).post("/api/auth/login").send({
      email: "spaces@example.com",
      password,
    });
    expect(login.status).toBe(200);

    const tooLong = await request(app).post("/api/auth/register").send({
      name: "Guest",
      email: "long-password@example.com",
      password: "x".repeat(73),
    });
    expect(tooLong.status).toBe(422);
  });

  it("rejects duplicate email addresses and signs in with the original credentials", async () => {
    await register();
    const duplicate = await request(app).post("/api/auth/register").send({
      name: "Another Guest",
      email: "GUEST@example.com",
      password: "different password",
    });
    expect(duplicate.status).toBe(409);

    const login = await request(app).post("/api/auth/login").send({
      email: "guest@example.com",
      password: "correct horse battery",
    });
    expect(login.status).toBe(200);
  });

  it("registers and logs users in, and restricts event creation to admins", async () => {
    const userToken = await register();
    const denied = await createEvent(userToken);
    expect(denied.status).toBe(403);

    const adminToken = await createAdmin();
    const created = await createEvent(adminToken);
    expect(created.status).toBe(201);
    expect(created.body.code).toBe("EVT-100");
  });

  it("rejects duplicate event codes during creation and update", async () => {
    const token = await createAdmin();
    const first = await createEvent(token);
    const duplicateCreate = await createEvent(token, eventPayload({ code: "evt-100" }));
    const second = await createEvent(token, eventPayload({ code: "EVT-200" }));
    const duplicateUpdate = await request(app)
      .put(`/api/events/${second.body.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send(eventPayload({ code: "EVT-100" }));

    expect(first.status).toBe(201);
    expect(duplicateCreate.status).toBe(409);
    expect(duplicateCreate.body.detail).toMatch(/code/i);
    expect(duplicateUpdate.status).toBe(409);
    expect(duplicateUpdate.body.detail).toMatch(/code/i);
  });

  it("allows administrators to add seats, update, and delete events", async () => {
    const token = await createAdmin();
    const created = await createEvent(token);
    const added = await request(app)
      .post(`/api/events/${created.body.id}/add-seats`)
      .set("Authorization", `Bearer ${token}`)
      .send({ seats: 5 });
    expect(added.status).toBe(200);
    expect(added.body.seats_available).toBe(15);

    const updated = await request(app)
      .put(`/api/events/${created.body.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send(eventPayload({ code: "EVT-101", name: "New Sounds" }));
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe("New Sounds");

    const deleted = await request(app)
      .delete(`/api/events/${created.body.id}`)
      .set("Authorization", `Bearer ${token}`);
    expect(deleted.status).toBe(204);
  });
});

describe("booking inventory and cancellation", () => {
  it("stores the purchase-time total and restores seats on owner cancellation once", async () => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken);
    const userToken = await register();
    const booking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${userToken}`)
      .send({ tickets: 2 });

    expect(booking.status).toBe(201);
    expect(booking.body.total_price).toBe(49);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(8);

    const cancelled = await request(app)
      .post(`/api/bookings/${booking.body.id}/cancel`)
      .set("Authorization", `Bearer ${userToken}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(10);

    const duplicateCancel = await request(app)
      .post(`/api/bookings/${booking.body.id}/cancel`)
      .set("Authorization", `Bearer ${userToken}`);
    expect(duplicateCancel.status).toBe(409);
  });

  it.each([0, -1, 1.5, 11])("rejects invalid booking quantity %s without changing seats", async (tickets) => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken);
    const userToken = await register();
    const response = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${userToken}`)
      .send({ tickets });

    expect(response.status).toBe(tickets === 11 ? 409 : 422);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(10);
  });

  it("prevents booking past events and cancellation after an event starts", async () => {
    const adminToken = await createAdmin();
    const pastEvent = await createEvent(
      adminToken,
      eventPayload({ starts_at: new Date(Date.now() - 60_000).toISOString() }),
    );
    const userToken = await register();
    const pastBooking = await request(app)
      .post(`/api/events/${pastEvent.body.id}/book`)
      .set("Authorization", `Bearer ${userToken}`)
      .send({ tickets: 1 });
    expect(pastBooking.status).toBe(409);

    const futureEvent = await createEvent(adminToken, eventPayload({ code: "EVT-200" }));
    const booking = await request(app)
      .post(`/api/events/${futureEvent.body.id}/book`)
      .set("Authorization", `Bearer ${userToken}`)
      .send({ tickets: 1 });
    await prisma.event.update({
      where: { id: futureEvent.body.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    const lateCancellation = await request(app)
      .post(`/api/bookings/${booking.body.id}/cancel`)
      .set("Authorization", `Bearer ${userToken}`);
    expect(lateCancellation.status).toBe(409);
  });

  it("only lets the booking owner cancel", async () => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken);
    const ownerToken = await register();
    const booking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ tickets: 1 });
    const otherToken = await register("other@example.com");
    const denied = await request(app)
      .post(`/api/bookings/${booking.body.id}/cancel`)
      .set("Authorization", `Bearer ${otherToken}`);
    expect(denied.status).toBe(403);
  });
});

it("searches upcoming events by venue, category, price, and inclusive date range", async () => {
  const adminToken = await createAdmin();
  const event = await createEvent(adminToken);
  await createEvent(
    adminToken,
    eventPayload({
      code: "EVT-200",
      name: "Design Summit",
      venue: "North Center",
      category: "conference",
      ticket_price: 80,
    }),
  );
  const eventDay = event.body.starts_at.slice(0, 10);
  const result = await request(app).get("/api/events/search").query({
    venue: "main",
    category: "concert",
    max_price: 30,
    start_date: eventDay,
    end_date: eventDay,
  });
  expect(result.status).toBe(200);
  expect(result.body.map((item: { id: string }) => item.id)).toEqual([event.body.id]);
});

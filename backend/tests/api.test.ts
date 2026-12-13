import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app";
import { seedEvents } from "../src/seedEvents";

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
    image_url: null,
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
  const token = response.body.access_token as string;
  expect(token.split(".")).toHaveLength(3);
  return token;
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

  it("lists admin-created upcoming events with their image URLs", async () => {
    const token = await createAdmin();
    const created = await createEvent(token, eventPayload({ image_url: "/images/events/music.svg" }));
    const response = await request(app).get("/api/events");

    expect(created.status).toBe(201);
    expect(created.body.image_url).toBe("/images/events/music.svg");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      expect.objectContaining({
        id: created.body.id,
        name: "Future Sounds",
        image_url: "/images/events/music.svg",
      }),
    ]);
    const musicFilter = await request(app).get("/api/events").query({ category: "music" });
    expect(musicFilter.body.map((event: { id: string }) => event.id)).toEqual([created.body.id]);
  });

  it("rejects unsafe event image URLs", async () => {
    const token = await createAdmin();
    const response = await createEvent(token, eventPayload({ image_url: "javascript:alert(1)" }));

    expect(response.status).toBe(422);
    expect(response.body.detail).toMatch(/image_url/i);
  });
});

describe("booking inventory and cancellation", () => {
  it("requires a valid JWT to book and access personal bookings", async () => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken);
    const anonymousBooking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .send({ tickets: 1 });
    const invalidTokenBooking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", "Bearer invalid-token")
      .send({ tickets: 1 });
    const anonymousBookings = await request(app).get("/api/bookings/me");

    await register("buyer@example.com");
    const login = await request(app).post("/api/auth/login").send({
      email: "buyer@example.com",
      password: "correct horse battery",
    });
    expect(login.body.access_token.split(".")).toHaveLength(3);
    const authenticatedBooking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${login.body.access_token}`)
      .send({ tickets: 1 });

    expect(anonymousBooking.status).toBe(401);
    expect(invalidTokenBooking.status).toBe(401);
    expect(anonymousBookings.status).toBe(401);
    expect(login.status).toBe(200);
    expect(authenticatedBooking.status).toBe(201);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(9);
  });

  it("stores the purchase-time total and restores seats on owner cancellation once", async () => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken);
    const userToken = await register();
    const booking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${userToken}`)
      .send({ tickets: 2 });

    expect(booking.status).toBe(201);
    expect(booking.body).toMatchObject({
      event_id: event.body.id,
      event_code: event.body.code,
      event_name: event.body.name,
      tickets: 2,
      total_price: 49,
      status: "confirmed",
      venue: event.body.venue,
    });
    expect(booking.body.starts_at).toBe(event.body.starts_at);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(8);

    const myBookings = await request(app)
      .get("/api/bookings/me")
      .set("Authorization", `Bearer ${userToken}`);
    expect(myBookings.status).toBe(200);
    expect(myBookings.body).toHaveLength(1);
    expect(myBookings.body[0]).toMatchObject({
      id: booking.body.id,
      event_name: "Future Sounds",
      tickets: 2,
      total_price: 49,
      status: "confirmed",
    });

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
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(10);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.body.id } })).status).toBe("cancelled");
  });

  it("limits the My Bookings response to the authenticated user", async () => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken);
    const firstUserToken = await register();
    const firstBooking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${firstUserToken}`)
      .send({ tickets: 1 });
    const secondUserToken = await register("second@example.com");
    const secondBooking = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${secondUserToken}`)
      .send({ tickets: 2 });

    const firstUserBookings = await request(app)
      .get("/api/bookings/me")
      .set("Authorization", `Bearer ${firstUserToken}`);
    const secondUserBookings = await request(app)
      .get("/api/bookings/me")
      .set("Authorization", `Bearer ${secondUserToken}`);

    expect(firstUserBookings.body.map((booking: { id: string }) => booking.id)).toEqual([firstBooking.body.id]);
    expect(secondUserBookings.body.map((booking: { id: string }) => booking.id)).toEqual([secondBooking.body.id]);
    expect(firstUserBookings.body[0].tickets).toBe(1);
    expect(secondUserBookings.body[0].tickets).toBe(2);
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
    expect(await prisma.booking.count({ where: { eventId: event.body.id } })).toBe(0);
  });

  it.each([null, "2"])("rejects a non-numeric ticket count %s without changing inventory", async (tickets) => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken);
    const userToken = await register();
    const response = await request(app)
      .post(`/api/events/${event.body.id}/book`)
      .set("Authorization", `Bearer ${userToken}`)
      .send({ tickets });

    expect(response.status).toBe(422);
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(10);
    expect(await prisma.booking.count({ where: { eventId: event.body.id } })).toBe(0);
  });

  it("keeps inventory consistent when the same user submits repeated bookings", async () => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken, eventPayload({ seats_available: 5 }));
    const userToken = await register();
    const bookingRequest = () =>
      request(app)
        .post(`/api/events/${event.body.id}/book`)
        .set("Authorization", `Bearer ${userToken}`)
        .send({ tickets: 2 });

    const first = await bookingRequest();
    const second = await bookingRequest();
    const remaining = await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } });
    const bookings = await prisma.booking.findMany({ where: { eventId: event.body.id } });
    const reservedTickets = bookings.reduce((total, booking) => total + booking.tickets, 0);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(bookings).toHaveLength(2);
    expect(remaining.seatsAvailable).toBe(1);
    expect(remaining.seatsAvailable + reservedTickets).toBe(5);
  });

  it("prevents concurrent requests from overselling the remaining seats", async () => {
    const adminToken = await createAdmin();
    const event = await createEvent(adminToken, eventPayload({ seats_available: 5 }));
    const userToken = await register();
    const submit = () =>
      request(app)
        .post(`/api/events/${event.body.id}/book`)
        .set("Authorization", `Bearer ${userToken}`)
        .send({ tickets: 3 });

    const responses = await Promise.all([submit(), submit()]);
    const remaining = await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } });
    const bookings = await prisma.booking.findMany({ where: { eventId: event.body.id } });
    const reservedTickets = bookings.reduce((total, booking) => total + booking.tickets, 0);

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(bookings).toHaveLength(1);
    expect(remaining.seatsAvailable).toBe(2);
    expect(remaining.seatsAvailable + reservedTickets).toBe(5);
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
    expect((await prisma.event.findUniqueOrThrow({ where: { id: event.body.id } })).seatsAvailable).toBe(9);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.body.id } })).status).toBe("confirmed");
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
  const result = await request(app).get("/api/events").query({
    name: "Sounds",
    venue: "main",
    category: "music",
    min_price: 20,
    max_price: 30,
    start_date: eventDay,
    end_date: eventDay,
  });
  expect(result.status).toBe(200);
  expect(result.body.map((item: { id: string }) => item.id)).toEqual([event.body.id]);
});

it("seeds future events for all discovery categories and refreshes expired samples idempotently", async () => {
  const seededAt = new Date();
  await seedEvents(prisma, seededAt);
  const codes = await prisma.event.findMany({ select: { code: true } });
  expect(codes).toHaveLength(10);

  const later = new Date(seededAt.getTime() + 90 * 24 * 60 * 60 * 1000);
  await seedEvents(prisma, later);
  const events = await prisma.event.findMany({ orderBy: { startsAt: "asc" } });

  expect(events).toHaveLength(10);
  expect(new Set(events.map((event) => event.category))).toEqual(
    new Set(["music", "ideas", "sports", "theatre", "festival"]),
  );
  expect(events.every((event) => event.startsAt > later)).toBe(true);
  expect(events.every((event) => event.imageUrl?.startsWith("/images/events/"))).toBe(true);
});

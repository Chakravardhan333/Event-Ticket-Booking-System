import bcrypt from "bcrypt";
import cors from "cors";
import express, { type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { Prisma, PrismaClient, type Booking, type Event, type User } from "@prisma/client";

type AuthUser = Pick<User, "id" | "name" | "email" | "role">;

interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
}

interface EventInput {
  code: string;
  name: string;
  venue: string;
  category: string;
  imageUrl: string | null;
  startsAt: Date;
  ticketPrice: number;
  seatsAvailable: number;
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new ApiError(422, message);
}

function readString(value: unknown, field: string, maximum = 160): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > maximum) {
    return invalid(`${field} must be a non-empty string of at most ${maximum} characters`);
  }
  return value.trim();
}

function readInteger(value: unknown, field: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    return invalid(`${field} must be a whole number of at least ${minimum}`);
  }
  return value;
}

function readPassword(value: unknown, minimumLength: number): string {
  if (typeof value !== "string") return invalid("password is required");
  if (value.length < minimumLength) {
    return invalid(minimumLength > 1 ? "password must be at least 10 characters" : "password is required");
  }
  if (Buffer.byteLength(value, "utf8") > 72) {
    return invalid("password must not exceed 72 UTF-8 bytes");
  }
  return value;
}

function readEventInput(value: unknown): EventInput {
  if (!isRecord(value)) return invalid("Event details are required");
  const startsAtValue = readString(value.starts_at, "starts_at");
  const startsAt = new Date(startsAtValue);
  if (Number.isNaN(startsAt.getTime())) return invalid("starts_at must be a valid date and time");
  const imageUrlValue = value.image_url;
  const imageUrl =
    imageUrlValue === undefined || imageUrlValue === null || imageUrlValue === ""
      ? null
      : readString(imageUrlValue, "image_url", 2048);
  if (
    imageUrl &&
    !imageUrl.startsWith("/") &&
    !/^https?:\/\/\S+$/i.test(imageUrl)
  ) {
    return invalid("image_url must be a relative path or an http(s) URL");
  }

  if (
    typeof value.ticket_price !== "number" ||
    !Number.isFinite(value.ticket_price) ||
    value.ticket_price < 0 ||
    Math.abs(value.ticket_price * 100 - Math.round(value.ticket_price * 100)) > 1e-8
  ) {
    return invalid("ticket_price must be a non-negative amount with at most two decimal places");
  }

  return {
    code: readString(value.code, "code", 40).toUpperCase(),
    name: readString(value.name, "name"),
    venue: readString(value.venue, "venue"),
    category: readString(value.category, "category", 60).toLowerCase(),
    imageUrl,
    startsAt,
    ticketPrice: value.ticket_price,
    seatsAvailable: readInteger(value.seats_available, "seats_available", 0),
  };
}

function eventDto(event: Event) {
  return {
    id: event.id,
    code: event.code,
    name: event.name,
    venue: event.venue,
    category: event.category,
    image_url: event.imageUrl,
    starts_at: event.startsAt.toISOString(),
    ticket_price: event.ticketPrice,
    seats_available: event.seatsAvailable,
    created_at: event.createdAt.toISOString(),
  };
}

function userDto(user: AuthUser) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

function bookingDto(
  booking: Booking & {
    event?: Pick<Event, "code" | "name" | "venue" | "startsAt">;
  },
) {
  return {
    id: booking.id,
    user_id: booking.userId,
    event_id: booking.eventId,
    tickets: booking.tickets,
    total_price: booking.totalPrice,
    booked_at: booking.bookedAt.toISOString(),
    status: booking.status,
    ...(booking.event
      ? {
          event_code: booking.event.code,
          event_name: booking.event.name,
          venue: booking.event.venue,
          starts_at: booking.event.startsAt.toISOString(),
        }
      : {}),
  };
}

function eventHasStarted(startsAt: Date): boolean {
  return startsAt.getTime() <= Date.now();
}

function currentUser(request: Request): AuthUser {
  const user = (request as AuthenticatedRequest).authUser;
  if (!user) throw new ApiError(401, "A valid bearer token is required");
  return user;
}

function queryValue(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return invalid(`${field} must be provided once`);
  return value.trim();
}

function searchDate(value: string | undefined, field: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return invalid(`${field} must be a valid date`);
  return parsed;
}

function parseSearch(request: Request): Prisma.EventWhereInput {
  const name = queryValue(request.query.name, "name");
  const venue = queryValue(request.query.venue, "venue");
  const category = queryValue(request.query.category, "category");
  const startValue = queryValue(request.query.start_date, "start_date");
  const endValue = queryValue(request.query.end_date, "end_date");
  const minPriceValue = queryValue(request.query.min_price, "min_price");
  const maxPriceValue = queryValue(request.query.max_price, "max_price");
  const startDate = searchDate(startValue, "start_date");
  let endDate = searchDate(endValue, "end_date");

  if (startDate && endDate && startDate > endDate) {
    return invalid("start_date must be before end_date");
  }
  if (endDate && endValue && /^\d{4}-\d{2}-\d{2}$/.test(endValue)) {
    endDate = new Date(endDate.getTime() + 24 * 60 * 60 * 1000);
  }

  const minPrice = minPriceValue === undefined ? undefined : Number(minPriceValue);
  const maxPrice = maxPriceValue === undefined ? undefined : Number(maxPriceValue);
  if (
    (minPrice !== undefined && (!Number.isFinite(minPrice) || minPrice < 0)) ||
    (maxPrice !== undefined && (!Number.isFinite(maxPrice) || maxPrice < 0))
  ) {
    return invalid("Price filters must be non-negative numbers");
  }
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    return invalid("min_price must not exceed max_price");
  }

  const startsAt: Prisma.DateTimeFilter = { gt: new Date() };
  if (startDate) startsAt.gte = startDate;
  if (endDate) startsAt.lt = endDate;
  const normalizedCategory = category?.toLowerCase();
  const categoryAliases: Record<string, string[]> = {
    music: ["music", "concert"],
    concert: ["concert", "music"],
    ideas: ["ideas", "conference"],
    conference: ["conference", "ideas"],
    festival: ["festival", "festivals"],
    festivals: ["festivals", "festival"],
  };

  return {
    startsAt,
    ...(name ? { name: { contains: name } } : {}),
    ...(venue ? { venue: { contains: venue } } : {}),
    ...(normalizedCategory
      ? { category: { in: categoryAliases[normalizedCategory] ?? [normalizedCategory] } }
      : {}),
    ...(minPrice !== undefined || maxPrice !== undefined
      ? {
          ticketPrice: {
            ...(minPrice !== undefined ? { gte: minPrice } : {}),
            ...(maxPrice !== undefined ? { lte: maxPrice } : {}),
          },
        }
      : {}),
  };
}

export function createApp(
  prisma: PrismaClient,
  jwtSecret = process.env.JWT_SECRET,
): express.Express {
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(
    cors({
      origin: (process.env.CORS_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173")
        .split(",")
        .map((origin) => origin.trim()),
    }),
  );
  app.use(express.json({ limit: "32kb" }));

  const authenticate: RequestHandler = async (request, _response, next) => {
    const header = request.get("authorization");
    const token = header?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return next(new ApiError(401, "A bearer token is required"));

    let claims: JwtPayload;
    try {
      const verified = jwt.verify(token, jwtSecret);
      if (typeof verified === "string" || !verified.sub) {
        return next(new ApiError(401, "Invalid or expired token"));
      }
      claims = verified;
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) {
        return next(new ApiError(401, "Invalid or expired token"));
      }
      return next(error);
    }

    try {
      const user = await prisma.user.findUnique({
        where: { id: String(claims.sub) },
        select: { id: true, name: true, email: true, role: true },
      });
      if (!user) return next(new ApiError(401, "User no longer exists"));
      (request as AuthenticatedRequest).authUser = user;
      return next();
    } catch (error) {
      return next(error);
    }
  };

  const requireAdmin: RequestHandler = (request, _response, next) => {
    if (currentUser(request).role !== "admin") {
      return next(new ApiError(403, "Administrator access required"));
    }
    return next();
  };

  app.post("/api/auth/register", async (request, response) => {
    if (!isRecord(request.body)) return invalid("Registration details are required");
    const name = readString(request.body.name, "name", 100);
    const email = readString(request.body.email, "email", 254).toLowerCase();
    const password = readPassword(request.body.password, 10);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return invalid("email must be a valid email address");

    const user = await prisma.user.create({
      data: { name, email, passwordHash: await bcrypt.hash(password, 12) },
    });
    const token = jwt.sign({}, jwtSecret, { subject: user.id, expiresIn: "12h" });
    response.status(201).json({
      access_token: token,
      token_type: "bearer",
      user: userDto(user),
    });
  });

  app.post("/api/auth/login", async (request, response) => {
    if (!isRecord(request.body)) return invalid("Login details are required");
    const email = readString(request.body.email, "email", 254).toLowerCase();
    const password = readPassword(request.body.password, 1);
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new ApiError(401, "Email or password is incorrect");
    }
    const token = jwt.sign({}, jwtSecret, { subject: user.id, expiresIn: "12h" });
    response.json({
      access_token: token,
      token_type: "bearer",
      user: userDto(user),
    });
  });

  const listUpcomingEvents: RequestHandler = async (request, response) => {
    const events = await prisma.event.findMany({
      where: parseSearch(request),
      orderBy: { startsAt: "asc" },
    });
    response.json(events.map(eventDto));
  };

  app.get("/api/events/search", listUpcomingEvents);
  app.get("/api/events", listUpcomingEvents);

  app.post("/api/events", authenticate, requireAdmin, async (request, response) => {
    const input = readEventInput(request.body);
    const event = await prisma.event.create({ data: input });
    response.status(201).json(eventDto(event));
  });

  app.put("/api/events/:id", authenticate, requireAdmin, async (request, response) => {
    const input = readEventInput(request.body);
    const event = await prisma.event.update({
      where: { id: request.params.id },
      data: input,
    });
    response.json(eventDto(event));
  });

  app.delete("/api/events/:id", authenticate, requireAdmin, async (request, response) => {
    await prisma.event.delete({ where: { id: request.params.id } });
    response.status(204).end();
  });

  app.post("/api/events/:id/book", authenticate, async (request, response) => {
    const user = currentUser(request);
    if (!isRecord(request.body)) return invalid("Booking details are required");
    const tickets = readInteger(request.body.tickets, "tickets", 1);
    const booking = await prisma.$transaction(async (transaction) => {
      const event = await transaction.event.findUnique({ where: { id: request.params.id } });
      if (!event) throw new ApiError(404, "Event not found");
      if (eventHasStarted(event.startsAt)) {
        throw new ApiError(409, "This event has already started");
      }

      const reserved = await transaction.event.updateMany({
        where: { id: event.id, seatsAvailable: { gte: tickets } },
        data: { seatsAvailable: { decrement: tickets } },
      });
      if (reserved.count !== 1) throw new ApiError(409, "Not enough seats are available");

      return transaction.booking.create({
        data: {
          userId: user.id,
          eventId: event.id,
          tickets,
          totalPrice: Math.round(event.ticketPrice * tickets * 100) / 100,
        },
        include: { event: true },
      });
    });
    response.status(201).json(bookingDto(booking));
  });

  app.post("/api/events/:id/add-seats", authenticate, requireAdmin, async (request, response) => {
    if (!isRecord(request.body)) return invalid("Seat count is required");
    const seats = readInteger(request.body.seats, "seats", 1);
    const updated = await prisma.event.updateMany({
      where: { id: request.params.id },
      data: { seatsAvailable: { increment: seats } },
    });
    if (updated.count === 0) throw new ApiError(404, "Event not found");
    const event = await prisma.event.findUniqueOrThrow({ where: { id: request.params.id } });
    response.json(eventDto(event));
  });

  app.get("/api/bookings/me", authenticate, async (request, response) => {
    const bookings = await prisma.booking.findMany({
      where: { userId: currentUser(request).id },
      include: { event: true },
      orderBy: { bookedAt: "desc" },
    });
    response.json(bookings.map(bookingDto));
  });

  app.post("/api/bookings/:id/cancel", authenticate, async (request, response) => {
    const user = currentUser(request);
    const booking = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.booking.findUnique({
        where: { id: request.params.id },
        include: { event: true },
      });
      if (!existing) throw new ApiError(404, "Booking not found");
      if (existing.userId !== user.id) {
        throw new ApiError(403, "You can only cancel your own bookings");
      }
      if (existing.status !== "confirmed") {
        throw new ApiError(409, "This booking has already been cancelled");
      }
      if (eventHasStarted(existing.event.startsAt)) {
        throw new ApiError(409, "Bookings cannot be cancelled after an event starts");
      }

      const cancelled = await transaction.booking.updateMany({
        where: { id: existing.id, status: "confirmed" },
        data: { status: "cancelled" },
      });
      if (cancelled.count !== 1) {
        throw new ApiError(409, "This booking has already been cancelled");
      }
      await transaction.event.update({
        where: { id: existing.eventId },
        data: { seatsAvailable: { increment: existing.tickets } },
      });
      return transaction.booking.findUniqueOrThrow({
        where: { id: existing.id },
        include: { event: true },
      });
    });
    response.json(bookingDto(booking));
  });

  app.use((request, _response, next) => {
    next(new ApiError(404, `Route ${request.method} ${request.path} was not found`));
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof ApiError) {
      response.status(error.status).json({ detail: error.message });
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        const target = error.meta?.target;
        const fields = Array.isArray(target) ? target.map(String) : [String(target ?? "")];
        const field = fields.join(" ").toLowerCase();
        const detail = field.includes("code")
          ? "An event with this code already exists"
          : field.includes("email")
            ? "An account with this email already exists"
            : "A record with this unique value already exists";
        response.status(409).json({ detail });
        return;
      }
      if (error.code === "P2003" || error.code === "P2014") {
        response.status(409).json({ detail: "Events with existing bookings cannot be deleted" });
        return;
      }
      if (error.code === "P2025") {
        response.status(404).json({ detail: "The requested record was not found" });
        return;
      }
    }

    if (error instanceof SyntaxError && "body" in error) {
      response.status(400).json({ detail: "Request body must contain valid JSON" });
      return;
    }
    console.error("Unhandled API error", error);
    response.status(500).json({ detail: "An unexpected server error occurred" });
  };

  app.use(errorHandler);
  return app;
}

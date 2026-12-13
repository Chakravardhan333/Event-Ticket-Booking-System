# Test Report

## Node API

Command:

```powershell
npm --prefix backend test
```

Result: **22 passed**.

Coverage includes registration/login JWTs, authenticated-only booking, booking response event and price details, per-user booking lists, valid and invalid ticket quantities, inventory preservation on over-capacity requests, repeated and concurrent submissions, owner-only cancellation, duplicate-cancellation protection, seat restoration, and past-event restrictions. It also covers admin access and event CRUD, event-list images/category aliases, discovery filters, and repeatable future-event seeding.

Build command:

```powershell
npm --prefix backend run build
```

Result: **passed** with Prisma Client generation and TypeScript compilation.

Seed command:

```powershell
npm --prefix backend run db:seed
```

Result: **10 events seeded**; a repeat run retained 10 records, all in the future with local artwork and all five requested categories.

Runtime dependency audit (`npm --prefix backend audit --omit=dev`): **0 vulnerabilities**.

## React frontend

Command:

```powershell
npm run build
```

Result: **passed** with Vite production assets generated.

## Browser smoke check

The discovery page rendered all ten API events and their local images. Category, name, venue, and price filtering returned the expected event. Simulated empty and 503 API responses displayed their respective states and recovered on retry. The current Jest/Supertest suite verifies booking response totals and that admin-created events are returned by `GET /api/events`.

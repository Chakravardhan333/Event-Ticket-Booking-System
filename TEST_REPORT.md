# Test Report

## Node API

Command:

```powershell
npm --prefix backend test
```

Result: **13 passed**.

Coverage includes registration/login, duplicate accounts and event codes, admin access and event CRUD, ticket validation and inventory preservation, purchase-time totals, booking ownership, cancellation limits, seat restoration, past-event restrictions, and search filters.

Build command:

```powershell
npm --prefix backend run build
```

Result: **passed** with Prisma Client generation and TypeScript compilation.

Runtime dependency audit (`npm --prefix backend audit --omit=dev`): **0 vulnerabilities**.

## React frontend

Command:

```powershell
npm run build
```

Result: **passed** with Vite production assets generated.

## Browser smoke check

The SPA's registration, booking, My Tickets, and administrator event form were exercised against the replacement API. The Jest/Supertest suite validates cancellation and seat restoration against Express/Prisma.

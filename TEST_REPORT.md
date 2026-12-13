# Test Report

## Backend

Command:

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

Result: **12 passed**. pytest also reports one upstream Starlette/httpx deprecation warning from the TestClient compatibility layer; it does not affect the results.

Covered behaviors include authentication and admin authorization, unique event codes, ticket validation and inventory preservation, purchase-time total calculation, cancellation ownership and status transitions, past-event restrictions, seat addition, event searching, and date-range filtering.

## Frontend

Command:

```powershell
npm run build
```

Result: **passed** with Vite production assets generated.

## Browser smoke check

Local browser verification confirmed event discovery, registration, booking, the My Tickets view, and the administrator event-creation form. API integration tests additionally cover cancellation and seat restoration.

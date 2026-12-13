# Gather — Event Ticket Booking

Gather is a full-stack event discovery and ticket booking app. Browse upcoming events, filter by name, venue, category, dates, and price, reserve tickets, and manage bookings. Administrators can publish and maintain events and increase seat inventory.

## Stack

- **API:** Node.js 24+, TypeScript, Express 5, Prisma 6, SQLite, JWT bearer authentication
- **SPA:** React 19, Vite, Tailwind CSS 4
- **Tests:** Jest, Supertest, and a separate on-disk SQLite test database

SQLite is stored on disk at `backend/prisma/dev.db` by default. Booking and cancellation use Prisma transactions so booking state and seat inventory change together.

## Screenshots

The screenshots show upcoming events in the discovery page.

![Gather event discovery and booking cards](screenshots/discovery.png)
![Upcoming events and ticket booking cards](screenshots/events.png)

## Run locally

### 1. Configure and start the API

From the repository root, copy the example environment file and set a private JWT key and administrator credentials:

```powershell
Copy-Item backend\.env.example backend\.env
```

Edit `backend\.env` and set `JWT_SECRET` to a random value of at least 32 characters. To bootstrap an administrator, uncomment and set both `KATA_ADMIN_EMAIL` and `KATA_ADMIN_PASSWORD`. Alternatively, set those two variables in the terminal before starting the API.

Install dependencies, apply the checked-in SQLite migration, and start Express:

```powershell
Set-Location backend
npm install
npx prisma migrate deploy
npm run db:seed
npm run dev
```

The API listens on `http://localhost:8000`. The seed command idempotently adds ten upcoming sample events across Music, Ideas, Sports, Theatre, and Festivals. Their dates are calculated relative to the seed run, and the card artwork is served from the frontend's local `public/images/events/` assets. Public registration always creates a regular user; the configured administrator is created or promoted on startup.

### 2. Start the React app

In another terminal, from the repository root:

```powershell
npm install
npm run dev
```

Open `http://localhost:5173`. To use another API origin, set `VITE_API_URL` before starting Vite and update the API's `CORS_ORIGINS` accordingly.

### 3. Run tests and builds

From the repository root:

```powershell
npm --prefix backend test
npm --prefix backend run build
npm run build
```

The backend test script resets only `backend/prisma/test.db`; it does not touch the development database. See [TEST_REPORT.md](./TEST_REPORT.md) for the latest recorded results.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `file:./dev.db` | Prisma SQLite URL (resolved relative to `backend/prisma/schema.prisma`) |
| `JWT_SECRET` | Required | JWT signing secret; configure a private value of at least 32 characters |
| `PORT` | `8000` | API listening port |
| `KATA_ADMIN_EMAIL` | Unset | Email for the administrator bootstrapped at API startup |
| `KATA_ADMIN_PASSWORD` | Unset | Password for the bootstrapped administrator |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated browser origins |

## API overview

All routes are prefixed with `/api`.

| Method and route | Access | Purpose |
| --- | --- | --- |
| `POST /auth/register` | Public | Create a user and return a bearer token |
| `POST /auth/login` | Public | Authenticate and return a bearer token |
| `GET /events` | Public | List upcoming events |
| `GET /events/search` | Public | Filter events by name, venue, category, date range, and price range |
| `POST /events` | Admin | Create an event |
| `PUT /events/{id}` | Admin | Update an event |
| `DELETE /events/{id}` | Admin | Delete an event without bookings |
| `POST /events/{id}/book` | Signed-in user | Reserve a whole number of tickets |
| `POST /events/{id}/add-seats` | Admin | Increase available inventory |
| `GET /bookings/me` | Signed-in user | List the current user's bookings |
| `POST /bookings/{id}/cancel` | Booking owner | Cancel before the event starts |

Send protected requests with `Authorization: Bearer <access_token>`. Event records contain a unique ID and case-insensitive unique code, name, venue, category, optional image URL, start time, price, and available seat count. Booking records preserve the purchase-time total and include the booking time and `confirmed`/`cancelled` status. Discovery filters are accepted by `GET /events` using `name`, `venue`, `category`, `start_date`, `end_date`, `min_price`, and `max_price`.

The API rejects invalid ticket quantities without changing inventory, prevents booking past events or booking more seats than remain, and prevents duplicate event codes. Cancelling a booking is owner-only, can happen once and only before the event starts, and restores the reserved seats.

## My AI Usage

I used **GitHub Copilot SDK in VS Code** during this assessment. I used the assistant to turn the brief into an implementation checklist, scaffold the API and React UI, write and refine API tests, debug validation and integration issues, and review the local build and browser flows.

AI accelerated the initial implementation and helped surface edge cases such as duplicate event codes, date-range boundaries, invalid ticket quantities, and atomic inventory updates. I reviewed the generated changes, adjusted the tests and implementation when observed behavior did not match the requirements, and verified the API suite, production build, and key browser flows locally.

The required verbatim AI chat export is **not included yet**: this environment did not provide a complete chat-history export or a way to save one exactly as exported. Before submitting, export this assessment session from the AI tool and put the unedited export in `prompts/`. Do not treat this README as a substitute for that required archive.

## Before submission

- Replace local secrets and the preview admin credentials with private values; never commit them.
- Capture and review screenshots for the final application and keep them in `screenshots/`.
- Add the unedited AI conversation export(s) to `prompts/` as required by the assessment.
- Create a fresh repository and make the required first commit after receiving the assessment.

To prepare a private Git submission after committing all changes:

```powershell
git bundle create submission.bundle --all
git bundle verify submission.bundle
```

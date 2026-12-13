# Gather — Event Ticket Booking

Gather is a full-stack event discovery and ticket booking app. Browse upcoming events, filter by name, venue, category, dates, and price, reserve tickets, and manage bookings. Administrators can publish and maintain events and increase seat inventory.

## Stack

- **API:** Python 3.10+, FastAPI, SQLite, JWT bearer authentication
- **SPA:** React 19, Vite, Tailwind CSS 4
- **Tests:** pytest and FastAPI's TestClient

SQLite is stored on disk at `data/tickets.sqlite3` by default. Booking and cancellation use SQLite write transactions so seat inventory and booking state change together.

## Screenshots

The screenshots below show the local preview events. Start the API and frontend using the setup steps before capturing new screenshots.

![Gather event discovery and booking cards](screenshots/discovery.png)
![Upcoming events and ticket booking cards](screenshots/events.png)

## Run locally

### 1. Configure and start the API

From the repository root, create a Python environment and install the backend dependencies:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

Set a signing key and bootstrap an administrator. Configure a new strong signing key for any non-local deployment:

```powershell
$env:JWT_SECRET = "replace-this-with-a-long-random-secret"
$env:KATA_ADMIN_EMAIL = "admin@example.com"
$env:KATA_ADMIN_PASSWORD = "choose-a-strong-admin-password"
python -m uvicorn app.main:app --reload
```

The API listens on `http://localhost:8000`; its interactive API reference is at `http://localhost:8000/docs`. The administrator account is created the first time the database starts when both admin variables are set. Public registration always creates a regular user.

Optional configuration:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_PATH` | `data/tickets.sqlite3` | SQLite database location |
| `JWT_SECRET` | development-only value | JWT signing secret; set a unique secret outside local development |
| `KATA_ADMIN_EMAIL` | unset | Email for the first administrator |
| `KATA_ADMIN_PASSWORD` | unset | Password for the first administrator |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated allowed browser origins |

### 2. Start the React app

In a second terminal:

```powershell
npm install
npm run dev
```

Open `http://localhost:5173`. To point the frontend at another API origin, set `VITE_API_URL` before starting Vite. Restart the dev server after changing environment variables.

### 3. Run tests and build

```powershell
.\.venv\Scripts\python.exe -m pytest -q
npm run build
```

See [TEST_REPORT.md](./TEST_REPORT.md) for the latest recorded results.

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

Send protected requests with `Authorization: Bearer <access_token>`. Event records contain a unique ID and case-insensitive unique code, name, venue, category, start time, price, and available seat count. Booking records preserve the purchase-time total and include the booking time and `confirmed`/`cancelled` status.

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

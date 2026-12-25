# College Fest Ticketing & Rate-Limited Backend API

A concurrency-safe Node.js/Express ticketing backend engineered for high-traffic event pass drops—featuring atomic seat reservations, per-user idempotency keys, sliding-window rate limiting, HMAC-SHA256 signed tickets, and one-time gate check-in verification.

## Live Demo
- **Interactive Swagger Docs:** https://your-render-url.onrender.com/docs
- **Health Check:** https://your-render-url.onrender.com/api/health

*(Hosted on Render's free tier; the first request after inactivity can take ~50 seconds or more to wake up.)*

## Problems Solved & Engineering Decisions
- **Overselling (Race Conditions):** `POST /api/bookings` deducts inventory using MongoDB's atomic conditional update (`Event.findOneAndUpdate({ _id, availableSeats: { $gte: qty } }, { $inc: { availableSeats: -qty } })`) so concurrent buyers cannot claim the same seat twice. If saving the booking fails, seats are returned via a compensating rollback.
- **Duplicate Bookings (Retries / Double Clicks):** Clients send an `Idempotency-Key` header enforced by a compound unique index `{ user: 1, idempotencyKey: 1 }`. Replays with matching payloads return `200` with the original pass; reusing a key with a different event or quantity returns `422`.
- **Traffic Spikes & Hostel Wi-Fi Fairness:** Custom sliding-window log rate limiter emits `429 Too Many Requests` along with `Retry-After` and `X-RateLimit-*` headers. Auth and event listing are limited per IP (`30/15m` and `100/m`), while booking (`10/m`) and gate scanning (`60/m`) are keyed per authenticated user so one spammer does not block shared campus Wi-Fi.
  - *Scaling note:* The limiter currently uses an in-memory `Map` suited for a single Node process; multi-replica deployments would back the window with Redis.
- **Forged or Reused Gate Passes:** Ticket signatures use HMAC-SHA256 (`utils/ticketSigner.js`) verified with `crypto.timingSafeEqual()` to prevent timing attacks. Gate check-in (`POST /api/tickets/check-in`) flips `checkedIn` atomically from `false` to `true`, blocking reused screenshots with `409 Conflict`.
- **Server-Side Pricing & Ownership:** Booking totals are calculated from the event price stored in MongoDB, and organisers can only view bookings, delete events, or scan tickets for events they created.

## Tech Stack
- **Runtime & Framework:** Node.js, Express.js
- **Database:** MongoDB Atlas, Mongoose
- **Security & Auth:** JWT, `bcryptjs`, `helmet`, Node `crypto` (HMAC-SHA256)
- **API Docs:** OpenAPI 3.0 (`swagger-ui-express`)

## Stress-Test Proof
Run `node scripts/stressTest.js` against a live server to reproduce. Temporary test documents are cleaned up automatically afterwards.

```text
TEST 1: Firing 50 concurrent bookings for 5 seats...
  Duration: 2665 ms
  HTTP Status Breakdown: { '201': 5, '409': 45 }
  Final availableSeats in DB: 0
  Saved bookings in DB: 5
  Result: PASS

TEST 2: Firing 10 simultaneous requests with the SAME Idempotency-Key...
  HTTP Status Breakdown: { '200': 9, '201': 1 }
  Unique ticketCodes returned: 1
  Final availableSeats in DB: 9 (expected 9)
  Saved bookings in DB: 1 (expected 1)
  Result: PASS

TEST 3: Sending 12 rapid sequential booking calls from 1 user (limit: 10/min)...
  HTTP Status Breakdown: { '200': 9, '201': 1, '429': 2 }
  Sample Retry-After header on 429: 59s
  Result: PASS

OVERALL: ALL 3 STRESS TESTS PASSED
```

## API Endpoints

| Method | Endpoint | Access | Rate Limit | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Unthrottled | Server health check |
| `POST` | `/api/auth/register` | Public | 30 / 15 min (IP) | Register attendee or organizer |
| `POST` | `/api/auth/login` | Public | 30 / 15 min (IP) | Login and receive JWT |
| `GET` | `/api/auth/me` | Protected | 30 / 15 min (IP) | Get current user profile |
| `GET` | `/api/events` | Public | 100 / min (IP) | List fest events |
| `GET` | `/api/events/:id` | Public | 100 / min (IP) | Get event details |
| `POST` | `/api/events` | Organizer | 100 / min (IP) | Create a fest event |
| `DELETE` | `/api/events/:id` | Owning Organizer | 100 / min (IP) | Delete an event |
| `POST` | `/api/bookings` | Protected | 10 / min (User) | Atomic booking (`Idempotency-Key` required) |
| `GET` | `/api/bookings/my` | Protected | — | View own booked passes |
| `GET` | `/api/bookings/event/:eventId` | Owning Organizer | — | View event bookings |
| `POST` | `/api/tickets/verify` | Owning Organizer | 60 / min (Scanner) | Read-only HMAC pass check |
| `POST` | `/api/tickets/check-in` | Owning Organizer | 60 / min (Scanner) | Atomic one-time gate check-in |

## Run Locally

```bash
git clone [https://github.com/hemxngxni05/fest-ticketing-api.git](https://github.com/hemxngxni05/fest-ticketing-api.git)
cd fest-ticketing-api
npm install
```

Create `.env` in the root folder:

```env
PORT=5001
MONGO_URI=your_mongodb_atlas_uri
JWT_SECRET=your_jwt_secret
TICKET_SECRET=your_hmac_ticket_secret
```

Start the dev server and run the stress test in a second terminal:

```bash
npm run dev
# Second terminal:
node scripts/stressTest.js
```

Open `http://localhost:5001/docs` for interactive Swagger UI.
require('dotenv').config();
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Event = require('../models/Event');
const Booking = require('../models/Booking');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:5001';
const CONCURRENT_USERS = 50;
const EVENT_SEATS = 5;
const IDEMPOTENCY_CONCURRENCY = 10;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requestJson(path, { method = 'GET', token, headers = {}, body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  return {
    status: res.status,
    data,
    retryAfter: res.headers.get('retry-after'),
  };
}

async function main() {
  const runId = Date.now();
  const createdUserIds = [];
  const createdEventIds = [];

  try {
    const health = await requestJson('/api/health');
    if (health.status !== 200) {
      throw new Error(`Health check returned status ${health.status}`);
    }
  } catch (err) {
    console.error(
      `Cannot reach server at ${BASE_URL}. Start it first with "npm run dev" in another terminal.`
    );
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGO_URI, { dbName: 'fest_ticketing' });
  console.log('Connected to MongoDB (db: fest_ticketing)\n');

  try {
    const passwordHash = await bcrypt.hash('StressTest@123', 10);

    // Seed temporary organizer and 50 distinct attendees to simulate 50 students on campus Wi-Fi
    const organizer = await User.create({
      name: 'Stress Test Organizer',
      email: `stress-org-${runId}@test.local`,
      password: passwordHash,
      role: 'organizer',
    });
    createdUserIds.push(organizer._id);

    const attendees = await User.insertMany(
      Array.from({ length: CONCURRENT_USERS }, (_, i) => ({
        name: `Stress User ${i + 1}`,
        email: `stress-user-${runId}-${i + 1}@test.local`,
        password: passwordHash,
        role: 'attendee',
      }))
    );
    attendees.forEach((u) => createdUserIds.push(u._id));

    const tokens = attendees.map((u) =>
      jwt.sign({ id: u._id, role: u.role }, process.env.JWT_SECRET, {
        expiresIn: '10m',
      })
    );

    // TEST 1: 50 simultaneous requests competing for 5 seats
    const raceEvent = await Event.create({
      title: `Stress Race Event ${runId}`,
      venue: 'Test Arena',
      eventDate: new Date('2027-03-01T18:00:00Z'),
      price: 299,
      totalSeats: EVENT_SEATS,
      availableSeats: EVENT_SEATS,
      createdBy: organizer._id,
    });
    createdEventIds.push(raceEvent._id);

    console.log(
      `TEST 1: Firing ${CONCURRENT_USERS} concurrent bookings for ${EVENT_SEATS} seats...`
    );
    const raceStart = Date.now();
    const raceResults = await Promise.all(
      tokens.map((token, i) =>
        requestJson('/api/bookings', {
          method: 'POST',
          token,
          headers: { 'Idempotency-Key': `race-${runId}-${i}` },
          body: { eventId: raceEvent._id.toString(), quantity: 1 },
        })
      )
    );
    const raceDuration = Date.now() - raceStart;

    const statusCounts = raceResults.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});

    const refreshedRaceEvent = await Event.findById(raceEvent._id);
    const savedRaceBookings = await Booking.countDocuments({
      event: raceEvent._id,
    });

    console.log(`  Duration: ${raceDuration} ms`);
    console.log('  HTTP Status Breakdown:', statusCounts);
    console.log(`  Final availableSeats in DB: ${refreshedRaceEvent.availableSeats}`);
    console.log(`  Saved bookings in DB: ${savedRaceBookings}`);
    const test1Pass =
      statusCounts[201] === EVENT_SEATS &&
      statusCounts[409] === CONCURRENT_USERS - EVENT_SEATS &&
      refreshedRaceEvent.availableSeats === 0 &&
      savedRaceBookings === EVENT_SEATS;
    console.log(`  Result: ${test1Pass ? 'PASS' : 'FAIL'}\n`);

    // TEST 2: 10 simultaneous identical requests with the same Idempotency-Key
    const idemEvent = await Event.create({
      title: `Idempotency Test Event ${runId}`,
      venue: 'Test Hall',
      eventDate: new Date('2027-03-02T18:00:00Z'),
      price: 199,
      totalSeats: IDEMPOTENCY_CONCURRENCY,
      availableSeats: IDEMPOTENCY_CONCURRENCY,
      createdBy: organizer._id,
    });
    createdEventIds.push(idemEvent._id);

    const idemUser = await User.create({
      name: 'Idempotency User',
      email: `stress-idem-${runId}@test.local`,
      password: passwordHash,
      role: 'attendee',
    });
    createdUserIds.push(idemUser._id);
    const idemToken = jwt.sign(
      { id: idemUser._id, role: idemUser.role },
      process.env.JWT_SECRET,
      { expiresIn: '10m' }
    );
    const sharedKey = `shared-idem-${runId}`;

    console.log(
      `TEST 2: Firing ${IDEMPOTENCY_CONCURRENCY} simultaneous requests with the SAME Idempotency-Key...`
    );
    const idemResults = await Promise.all(
      Array.from({ length: IDEMPOTENCY_CONCURRENCY }, () =>
        requestJson('/api/bookings', {
          method: 'POST',
          token: idemToken,
          headers: { 'Idempotency-Key': sharedKey },
          body: { eventId: idemEvent._id.toString(), quantity: 1 },
        })
      )
    );

    const idemCounts = idemResults.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});
    const uniqueTicketCodes = new Set(
      idemResults.map((r) => r.data?.booking?.ticketCode).filter(Boolean)
    );
    const refreshedIdemEvent = await Event.findById(idemEvent._id);
    const savedIdemBookings = await Booking.countDocuments({
      event: idemEvent._id,
    });

    console.log('  HTTP Status Breakdown:', idemCounts);
    console.log(`  Unique ticketCodes returned: ${uniqueTicketCodes.size}`);
    console.log(
      `  Final availableSeats in DB: ${refreshedIdemEvent.availableSeats} (expected ${
        IDEMPOTENCY_CONCURRENCY - 1
      })`
    );
    console.log(`  Saved bookings in DB: ${savedIdemBookings} (expected 1)`);
    const test2Pass =
      idemCounts[201] === 1 &&
      idemCounts[200] === IDEMPOTENCY_CONCURRENCY - 1 &&
      uniqueTicketCodes.size === 1 &&
      savedIdemBookings === 1 &&
      refreshedIdemEvent.availableSeats === IDEMPOTENCY_CONCURRENCY - 1;
    console.log(`  Result: ${test2Pass ? 'PASS' : 'FAIL'}\n`);

    // TEST 3: Sliding-window rate limiter check (12 rapid calls by 1 user)
    const rlUser = await User.create({
      name: 'Rate Limit User',
      email: `stress-rl-${runId}@test.local`,
      password: passwordHash,
      role: 'attendee',
    });
    createdUserIds.push(rlUser._id);
    const rlToken = jwt.sign(
      { id: rlUser._id, role: rlUser.role },
      process.env.JWT_SECRET,
      { expiresIn: '10m' }
    );

    console.log(
      'TEST 3: Sending 12 rapid sequential booking calls from 1 user (limit: 10/min)...'
    );
    const rlResults = [];
    for (let i = 1; i <= 12; i++) {
      const res = await requestJson('/api/bookings', {
        method: 'POST',
        token: rlToken,
        headers: { 'Idempotency-Key': `rl-shared-${runId}` },
        body: { eventId: idemEvent._id.toString(), quantity: 1 },
      });
      rlResults.push(res);
      await sleep(10);
    }

    const rlCounts = rlResults.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});
    const first429 = rlResults.find((r) => r.status === 429);
    console.log('  HTTP Status Breakdown:', rlCounts);
    console.log(`  Sample Retry-After header on 429: ${first429?.retryAfter}s`);
    const test3Pass = rlCounts[429] === 2 && Boolean(first429?.retryAfter);
    console.log(`  Result: ${test3Pass ? 'PASS' : 'FAIL'}\n`);

    const allPassed = test1Pass && test2Pass && test3Pass;
    console.log(
      `OVERALL: ${allPassed ? 'ALL 3 STRESS TESTS PASSED' : 'SOME TESTS FAILED'}`
    );
  } finally {
    if (createdEventIds.length > 0) {
      await Booking.deleteMany({ event: { $in: createdEventIds } });
      await Event.deleteMany({ _id: { $in: createdEventIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await mongoose.disconnect();
    console.log('Cleaned up temporary test data and disconnected.');
  }
}

main().catch((err) => {
  console.error('Stress test crashed:', err);
  process.exit(1);
});
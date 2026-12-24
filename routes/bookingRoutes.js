const express = require('express');
const mongoose = require('mongoose');
const Event = require('../models/Event');
const Booking = require('../models/Booking');
const { protect, requireRole } = require('../middleware/authMiddleware');
const { createRateLimiter } = require('../middleware/rateLimiter');
const { generateTicketCode, signTicket } = require('../utils/ticketSigner');

const router = express.Router();

// Keyed per authenticated user so one student spamming won't block an entire hostel Wi-Fi IP
const bookingLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req) => `user:${req.user._id}`,
  message: 'Booking rate limit exceeded (max 10 attempts per minute).',
});

const respondWithExistingBooking = (res, existingBooking, eventId, qty) => {
  if (
    existingBooking.event.toString() !== eventId ||
    existingBooking.quantity !== qty
  ) {
    return res.status(422).json({
      message:
        'This Idempotency-Key was already used with a different event or quantity.',
    });
  }

  return res.status(200).json({
    message: 'Idempotent replay: returning existing booking',
    idempotentReplay: true,
    booking: existingBooking,
  });
};

// POST /api/bookings — atomic seat reservation with idempotency protection
router.post('/', protect, bookingLimiter, async (req, res) => {
  const rawKey = req.get('Idempotency-Key');
  if (!rawKey || !rawKey.trim() || rawKey.trim().length > 128) {
    return res.status(400).json({
      message:
        'A valid Idempotency-Key header is required (1 to 128 characters).',
    });
  }
  const idempotencyKey = rawKey.trim();

  const { eventId, quantity } = req.body || {};

  if (!eventId || !mongoose.Types.ObjectId.isValid(eventId)) {
    return res.status(400).json({ message: 'Valid eventId is required.' });
  }

  const numericQty = quantity === undefined ? 1 : Number(quantity);
  if (
    typeof quantity === 'boolean' ||
    quantity === '' ||
    quantity === null ||
    !Number.isInteger(numericQty) ||
    numericQty < 1 ||
    numericQty > 5
  ) {
    return res.status(400).json({
      message: 'quantity must be a whole number between 1 and 5.',
    });
  }

  try {
    // 1. Fast-path check for sequential retries
    const existing = await Booking.findOne({
      user: req.user._id,
      idempotencyKey,
    });
    if (existing) {
      return respondWithExistingBooking(res, existing, eventId, numericQty);
    }

    // 2. Atomic conditional seat deduction inside MongoDB (prevents overselling)
    const updatedEvent = await Event.findOneAndUpdate(
      {
        _id: eventId,
        availableSeats: { $gte: numericQty },
      },
      {
        $inc: { availableSeats: -numericQty },
      },
      { returnDocument: 'after' }
    );

    if (!updatedEvent) {
      // Handle rare case where an identical concurrent retry took the last seat just now
      const concurrentExisting = await Booking.findOne({
        user: req.user._id,
        idempotencyKey,
      });
      if (concurrentExisting) {
        return respondWithExistingBooking(
          res,
          concurrentExisting,
          eventId,
          numericQty
        );
      }

      const eventExists = await Event.exists({ _id: eventId });
      if (!eventExists) {
        return res.status(404).json({ message: 'Event not found.' });
      }

      return res
        .status(409)
        .json({ message: 'Not enough seats available for this event.' });
    }

    // 3. Generate HMAC-SHA256 signed ticket using the server-side event price
    const ticketCode = generateTicketCode();
    const ticketSignature = signTicket({
      ticketCode,
      eventId: updatedEvent._id.toString(),
      userId: req.user._id.toString(),
      quantity: numericQty,
    });

    try {
      const booking = await Booking.create({
        user: req.user._id,
        event: updatedEvent._id,
        quantity: numericQty,
        unitPrice: updatedEvent.price,
        totalAmount: updatedEvent.price * numericQty,
        idempotencyKey,
        ticketCode,
        ticketSignature,
      });

      return res.status(201).json({
        message: 'Booking confirmed',
        idempotentReplay: false,
        booking,
        remainingSeats: updatedEvent.availableSeats,
      });
    } catch (createError) {
      // Compensating rollback: return deducted seats if creating the booking fails
      try {
        await Event.updateOne(
          { _id: updatedEvent._id },
          { $inc: { availableSeats: numericQty } }
        );
      } catch (rollbackError) {
        console.error('Seat rollback failed:', rollbackError.message);
      }

      // If two identical requests raced through step 1 simultaneously, return the winner
      if (createError.code === 11000 && createError.keyPattern?.idempotencyKey) {
        const winner = await Booking.findOne({
          user: req.user._id,
          idempotencyKey,
        });
        if (winner) {
          return respondWithExistingBooking(res, winner, eventId, numericQty);
        }
      }

      throw createError;
    }
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
});

// GET /api/bookings/my — logged-in user's booked passes
router.get('/my', protect, async (req, res) => {
  try {
    const bookings = await Booking.find({ user: req.user._id })
      .populate('event', 'title venue eventDate price')
      .sort({ createdAt: -1 });
    res.json(bookings);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/bookings/event/:eventId — owning organizer's booking list
router.get(
  '/event/:eventId',
  protect,
  requireRole('organizer'),
  async (req, res) => {
    try {
      const { eventId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(eventId)) {
        return res.status(400).json({ message: 'Invalid event ID.' });
      }

      const event = await Event.findById(eventId);
      if (!event) {
        return res.status(404).json({ message: 'Event not found.' });
      }

      if (event.createdBy.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          message: 'You can only view bookings for events you created.',
        });
      }

      const bookings = await Booking.find({ event: eventId })
        .populate('user', 'name email')
        .sort({ createdAt: -1 });

      res.json({
        event: {
          id: event._id,
          title: event.title,
          totalSeats: event.totalSeats,
          availableSeats: event.availableSeats,
        },
        count: bookings.length,
        bookings,
      });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  }
);

module.exports = router;
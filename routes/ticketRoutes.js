const express = require('express');
const Booking = require('../models/Booking');
const { protect, requireRole } = require('../middleware/authMiddleware');
const { verifyTicketSignature } = require('../utils/ticketSigner');

const router = express.Router();

const validateTicketPayload = (body) => {
  const { ticketCode, ticketSignature } = body || {};
  if (
    typeof ticketCode !== 'string' ||
    !ticketCode.trim() ||
    typeof ticketSignature !== 'string' ||
    !ticketSignature.trim()
  ) {
    return null;
  }

  return {
    normalizedCode: ticketCode.trim().toUpperCase(),
    normalizedSignature: ticketSignature.trim().toLowerCase(),
  };
};

// POST /api/tickets/verify — organizer-only read-only pass verification
router.post('/verify', protect, requireRole('organizer'), async (req, res) => {
  const parsed = validateTicketPayload(req.body);
  if (!parsed) {
    return res.status(400).json({
      valid: false,
      message: 'ticketCode and ticketSignature are required strings.',
    });
  }

  try {
    const booking = await Booking.findOne({ ticketCode: parsed.normalizedCode })
      .populate('event', 'title venue eventDate createdBy')
      .populate('user', 'name email');

    if (!booking || !booking.event || !booking.user) {
      return res.status(404).json({
        valid: false,
        message: 'Ticket not found.',
      });
    }

    if (booking.event.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        valid: false,
        message: 'You can only verify tickets for events you created.',
      });
    }

    const isAuthentic = verifyTicketSignature({
      ticketCode: booking.ticketCode,
      eventId: booking.event._id.toString(),
      userId: booking.user._id.toString(),
      quantity: booking.quantity,
      signature: parsed.normalizedSignature,
    });

    if (!isAuthentic) {
      return res.status(403).json({
        valid: false,
        message: 'Invalid or tampered ticket signature.',
      });
    }

    if (booking.status !== 'confirmed') {
      return res.status(409).json({
        valid: false,
        message: `Ticket status is "${booking.status}" and is not valid for entry.`,
      });
    }

    return res.json({
      valid: true,
      checkedIn: booking.checkedIn,
      checkedInAt: booking.checkedInAt,
      ticket: {
        ticketCode: booking.ticketCode,
        quantity: booking.quantity,
        attendee: booking.user,
        event: {
          id: booking.event._id,
          title: booking.event.title,
          venue: booking.event.venue,
          eventDate: booking.event.eventDate,
        },
      },
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
});

// POST /api/tickets/check-in — verifies HMAC and atomically marks pass as used
router.post('/check-in', protect, requireRole('organizer'), async (req, res) => {
  const parsed = validateTicketPayload(req.body);
  if (!parsed) {
    return res.status(400).json({
      message: 'ticketCode and ticketSignature are required strings.',
    });
  }

  try {
    const booking = await Booking.findOne({ ticketCode: parsed.normalizedCode })
      .populate('event', 'title venue eventDate createdBy')
      .populate('user', 'name email');

    if (!booking || !booking.event || !booking.user) {
      return res.status(404).json({ message: 'Ticket not found.' });
    }

    if (booking.event.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        message: 'You can only check in tickets for events you created.',
      });
    }

    const isAuthentic = verifyTicketSignature({
      ticketCode: booking.ticketCode,
      eventId: booking.event._id.toString(),
      userId: booking.user._id.toString(),
      quantity: booking.quantity,
      signature: parsed.normalizedSignature,
    });

    if (!isAuthentic) {
      return res.status(403).json({
        message: 'Invalid or tampered ticket signature.',
      });
    }

    if (booking.status !== 'confirmed') {
      return res.status(409).json({
        message: `Ticket status is "${booking.status}" and cannot be checked in.`,
      });
    }

    // Atomic check-in guard: only one gate scanner can flip checkedIn from false -> true
    const checkedInBooking = await Booking.findOneAndUpdate(
      {
        _id: booking._id,
        status: 'confirmed',
        checkedIn: false,
      },
      {
        $set: { checkedIn: true, checkedInAt: new Date() },
      },
      { returnDocument: 'after' }
    )
      .populate('event', 'title venue eventDate')
      .populate('user', 'name email');

    if (!checkedInBooking) {
      const latest = await Booking.findById(booking._id).select('checkedInAt');
      return res.status(409).json({
        message: 'Ticket already checked in (duplicate entry blocked).',
        checkedInAt: latest?.checkedInAt || booking.checkedInAt,
      });
    }

    return res.json({
      message: 'Check-in successful. Allow entry.',
      ticket: {
        ticketCode: checkedInBooking.ticketCode,
        quantity: checkedInBooking.quantity,
        attendee: checkedInBooking.user,
        event: checkedInBooking.event,
        checkedIn: checkedInBooking.checkedIn,
        checkedInAt: checkedInBooking.checkedInAt,
      },
    });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
});

module.exports = router;
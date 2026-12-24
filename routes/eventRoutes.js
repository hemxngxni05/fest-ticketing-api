const express = require('express');
const mongoose = require('mongoose');
const Event = require('../models/Event');
const { protect, requireRole } = require('../middleware/authMiddleware');

const router = express.Router();

// GET /api/events — public list of events
router.get('/', async (req, res) => {
  try {
    const events = await Event.find()
      .populate('createdBy', 'name email')
      .sort({ eventDate: 1 });
    res.json(events);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// GET /api/events/:id — public single event details
router.get('/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid event ID' });
    }

    const event = await Event.findById(req.params.id).populate(
      'createdBy',
      'name email'
    );
    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    res.json(event);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// POST /api/events — organizer only
router.post('/', protect, requireRole('organizer'), async (req, res) => {
  try {
    const { title, description, venue, eventDate, price, totalSeats } =
      req.body || {};

    if (
      !title ||
      !venue ||
      !eventDate ||
      price === undefined ||
      totalSeats === undefined
    ) {
      return res.status(400).json({
        message: 'title, venue, eventDate, price, and totalSeats are required',
      });
    }

    const numericPrice = Number(price);
    const numericSeats = Number(totalSeats);

    if (Number.isNaN(numericPrice) || numericPrice < 0) {
      return res.status(400).json({ message: 'price must be 0 or greater' });
    }

    if (!Number.isInteger(numericSeats) || numericSeats < 1) {
      return res
        .status(400)
        .json({ message: 'totalSeats must be a whole number >= 1' });
    }

    const parsedDate = new Date(eventDate);
    if (Number.isNaN(parsedDate.getTime())) {
      return res.status(400).json({ message: 'Invalid eventDate format' });
    }

    const event = await Event.create({
      title: String(title).trim(),
      description: description ? String(description).trim() : '',
      venue: String(venue).trim(),
      eventDate: parsedDate,
      price: numericPrice,
      totalSeats: numericSeats,
      availableSeats: numericSeats,
      createdBy: req.user._id,
    });

    res.status(201).json(event);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// DELETE /api/events/:id — owning organizer only
router.delete('/:id', protect, requireRole('organizer'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid event ID' });
    }

    const event = await Event.findById(req.params.id);
    if (!event) {
      return res.status(404).json({ message: 'Event not found' });
    }

    if (event.createdBy.toString() !== req.user._id.toString()) {
      return res
        .status(403)
        .json({ message: 'You can only delete events you created' });
    }

    await event.deleteOne();
    res.json({ message: 'Event deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
require('dotenv').config();

const connectDB = require('./config/db');
const { createRateLimiter } = require('./middleware/rateLimiter');
const authRoutes = require('./routes/authRoutes');
const eventRoutes = require('./routes/eventRoutes');
const bookingRoutes = require('./routes/bookingRoutes');
const ticketRoutes = require('./routes/ticketRoutes');
const swaggerUi = require('swagger-ui-express');
const openApiSpec = require('./docs/openapi');

const app = express();

// Trust Render/reverse-proxy X-Forwarded-For header so IP rate limits see real clients
app.set('trust proxy', 1);

// Security headers & request parsing
app.use(helmet());
app.use(cors());
app.use(express.json());

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 30,
  message: 'Too many authentication attempts. Please try again in 15 minutes.',
});

const eventsLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 100,
  message: 'Too many event requests. Please slow down.',
});

const ticketsLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  message: 'Too many ticket scan requests. Please slow down.',
});

// Redirect root URL to interactive Swagger documentation
app.get('/', (req, res) => {
  res.redirect('/docs');
});

// Relax CSP strictly on /docs so Swagger UI assets load smoothly over HTTP & HTTPS
app.use(
  '/docs',
  (req, res, next) => {
    res.removeHeader('Content-Security-Policy');
    next();
  },
  swaggerUi.serve,
  swaggerUi.setup(openApiSpec, {
    customSiteTitle: 'Fest Ticketing API Docs',
  })
);

// Routes (keep /api/health unthrottled for uptime checks)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'College Fest Ticketing API',
    timestamp: new Date().toISOString(),
  });
});

app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/events', eventsLimiter, eventRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/tickets', ticketsLimiter, ticketRoutes);

// 404 handler for unknown routes
app.use((req, res) => {
  res
    .status(404)
    .json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Global error handler (catches malformed JSON, etc.)
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Invalid JSON payload' });
  }
  console.error(err.stack);
  res.status(500).json({ message: 'Internal server error' });
});

const PORT = process.env.PORT || 5001;

connectDB().then(() => {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
});
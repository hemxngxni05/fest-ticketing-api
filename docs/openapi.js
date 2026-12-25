const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'College Fest Ticketing & Rate-Limited Backend API',
    version: '1.0.0',
    description:
      'High-concurrency ticketing API featuring atomic MongoDB seat reservations, per-user idempotency keys, sliding-window rate limiting, and HMAC-SHA256 signed one-time gate passes.\n\n**Tip:** First call `/api/auth/register` or `/api/auth/login`, copy the JWT `token`, click **Authorize** above, and paste it in.',
  },
  servers: [
    {
      url: '/',
      description: 'Current server (works on both localhost and Render)',
    },
  ],
  tags: [
    { name: 'Health', description: 'Service uptime check' },
    { name: 'Auth', description: 'Registration, login, and current user' },
    { name: 'Events', description: 'Fest event listing and organizer management' },
    { name: 'Bookings', description: 'Atomic seat booking with idempotency keys' },
    { name: 'Tickets', description: 'HMAC signature verification and gate check-in' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
  paths: {
    '/api/health': {
      get: {
        tags: ['Health'],
        summary: 'Server health check (unthrottled)',
        responses: {
          200: { description: 'API is healthy and running' },
        },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register an attendee or organizer',
        description: 'Rate-limited to 30 requests per 15 minutes per IP.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string', example: 'Riya Verma' },
                  email: { type: 'string', format: 'email', example: 'student@fest.edu' },
                  password: { type: 'string', minLength: 6, example: 'password123' },
                  role: {
                    type: 'string',
                    enum: ['attendee', 'organizer'],
                    default: 'attendee',
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'User registered; returns JWT token and user profile' },
          400: { description: 'Validation error' },
          409: { description: 'Email already exists' },
          429: { description: 'Auth rate limit exceeded' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Login and obtain a JWT token',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email', example: 'student@fest.edu' },
                  password: { type: 'string', example: 'password123' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Login successful; returns JWT token' },
          401: { description: 'Invalid credentials' },
          429: { description: 'Auth rate limit exceeded' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get currently authenticated user',
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Authenticated user object' },
          401: { description: 'Missing or invalid token' },
        },
      },
    },
    '/api/events': {
      get: {
        tags: ['Events'],
        summary: 'List all fest events (public)',
        description: 'Rate-limited to 100 requests per minute per IP.',
        responses: {
          200: { description: 'Array of events ordered by date' },
          429: { description: 'Events rate limit exceeded' },
        },
      },
      post: {
        tags: ['Events'],
        summary: 'Create a new event (organizer only)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title', 'venue', 'eventDate', 'price', 'totalSeats'],
                properties: {
                  title: { type: 'string', example: 'Pro-Night Concert' },
                  description: { type: 'string', example: 'Main stage live show' },
                  venue: { type: 'string', example: 'Open Air Amphitheatre' },
                  eventDate: {
                    type: 'string',
                    format: 'date-time',
                    example: '2027-02-15T18:30:00Z',
                  },
                  price: { type: 'number', minimum: 0, example: 299 },
                  totalSeats: { type: 'integer', minimum: 1, example: 50 },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Event created' },
          400: { description: 'Invalid input' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden (organizer role required)' },
        },
      },
    },
    '/api/events/{id}': {
      get: {
        tags: ['Events'],
        summary: 'Get details for a single event',
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Event details' },
          400: { description: 'Invalid event ID' },
          404: { description: 'Event not found' },
        },
      },
      delete: {
        tags: ['Events'],
        summary: 'Delete an event (owning organizer only)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'id',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Event deleted' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden (not organizer or not event owner)' },
          404: { description: 'Event not found' },
        },
      },
    },
    '/api/bookings': {
      post: {
        tags: ['Bookings'],
        summary: 'Book tickets atomically (idempotent + rate-limited)',
        description:
          'Requires an `Idempotency-Key` header. Rate-limited to 10 attempts per minute per authenticated user. Replaying the same key and payload returns `200` with the original booking instead of deducting seats again.',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'header',
            name: 'Idempotency-Key',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 128 },
            example: 'booking-key-001',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['eventId'],
                properties: {
                  eventId: { type: 'string', example: '676c1a2b3c4d5e6f7a8b9c0d' },
                  quantity: {
                    type: 'integer',
                    minimum: 1,
                    maximum: 5,
                    default: 1,
                    example: 1,
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Booking confirmed with HMAC-signed ticket' },
          200: { description: 'Idempotent replay returning the existing booking' },
          400: { description: 'Missing Idempotency-Key or invalid eventId/quantity' },
          401: { description: 'Unauthorized' },
          404: { description: 'Event not found' },
          409: { description: 'Not enough seats available' },
          422: { description: 'Idempotency-Key reused with a different payload' },
          429: { description: 'Per-user booking rate limit exceeded (see Retry-After header)' },
        },
      },
    },
    '/api/bookings/my': {
      get: {
        tags: ['Bookings'],
        summary: 'List bookings belonging to the logged-in user',
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Array of user bookings including signed tickets' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/bookings/event/{eventId}': {
      get: {
        tags: ['Bookings'],
        summary: 'List all bookings for an event (owning organizer only)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'path',
            name: 'eventId',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'Event seat summary and attendee bookings' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden (not owning organizer)' },
          404: { description: 'Event not found' },
        },
      },
    },
    '/api/tickets/verify': {
      post: {
        tags: ['Tickets'],
        summary: 'Read-only HMAC verification of a ticket (owning organizer only)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['ticketCode', 'ticketSignature'],
                properties: {
                  ticketCode: { type: 'string', example: 'FEST-A1B2C3D4' },
                  ticketSignature: {
                    type: 'string',
                    example: '64-character-hex-hmac-signature',
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Signature valid; returns authenticity and check-in state' },
          400: { description: 'Missing ticketCode or ticketSignature' },
          403: { description: 'Invalid/tampered signature or not event owner' },
          404: { description: 'Ticket not found' },
          429: { description: 'Scanner rate limit exceeded (60/min per organizer)' },
        },
      },
    },
    '/api/tickets/check-in': {
      post: {
        tags: ['Tickets'],
        summary: 'Atomic one-time gate check-in (owning organizer only)',
        description:
          'Verifies the HMAC signature in constant time, then atomically flips `checkedIn` from `false` to `true`. Duplicate scans return `409 Conflict`.',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['ticketCode', 'ticketSignature'],
                properties: {
                  ticketCode: { type: 'string', example: 'FEST-A1B2C3D4' },
                  ticketSignature: {
                    type: 'string',
                    example: '64-character-hex-hmac-signature',
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Check-in successful' },
          400: { description: 'Missing ticketCode or ticketSignature' },
          403: { description: 'Invalid/tampered signature or not event owner' },
          404: { description: 'Ticket not found' },
          409: { description: 'Ticket already checked in or not confirmed' },
          429: { description: 'Scanner rate limit exceeded' },
        },
      },
    },
  },
};

module.exports = openApiSpec;
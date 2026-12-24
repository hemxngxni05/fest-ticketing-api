const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
require('dotenv').config();

const app = express();

// Security headers & request parsing
app.use(helmet());
app.use(cors());
app.use(express.json());

// Health-check route
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'College Fest Ticketing API',
    timestamp: new Date().toISOString(),
  });
});

const PORT = process.env.PORT || 5001;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
const createRateLimiter = ({
  windowMs,
  maxRequests,
  keyGenerator,
  message = 'Too many requests. Please try again later.',
}) => {
  const requestLog = new Map();

  // Periodically prune expired keys so memory stays bounded
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of requestLog.entries()) {
      const valid = timestamps.filter((ts) => now - ts < windowMs);
      if (valid.length === 0) {
        requestLog.delete(key);
      } else {
        requestLog.set(key, valid);
      }
    }
  }, windowMs);

  // Do not keep the Node process alive solely for this timer
  if (cleanupTimer.unref) {
    cleanupTimer.unref();
  }

  return (req, res, next) => {
    const now = Date.now();
    const key = keyGenerator ? keyGenerator(req) : req.ip;
    const windowStart = now - windowMs;

    const timestamps = (requestLog.get(key) || []).filter(
      (ts) => ts > windowStart
    );

    if (timestamps.length >= maxRequests) {
      const oldestActive = timestamps[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestActive + windowMs - now) / 1000)
      );

      res.set('Retry-After', String(retryAfterSeconds));
      res.set('X-RateLimit-Limit', String(maxRequests));
      res.set('X-RateLimit-Remaining', '0');
      res.set(
        'X-RateLimit-Reset',
        String(Math.ceil((oldestActive + windowMs) / 1000))
      );

      return res.status(429).json({
        message,
        retryAfterSeconds,
      });
    }

    timestamps.push(now);
    requestLog.set(key, timestamps);

    res.set('X-RateLimit-Limit', String(maxRequests));
    res.set('X-RateLimit-Remaining', String(maxRequests - timestamps.length));
    res.set(
      'X-RateLimit-Reset',
      String(Math.ceil((timestamps[0] + windowMs) / 1000))
    );

    next();
  };
};

module.exports = { createRateLimiter };
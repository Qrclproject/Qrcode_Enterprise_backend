const rateLimit = require('express-rate-limit');

// General API limiter – 100 requests per 15 minutes per IP
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests, please try again later.',
  },
});

// Stricter limiter for authentication endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: {
    success: false,
    message: 'Too many login attempts, please try again later.',
  },
});

// Health-check limiter – protects /whatsapp/health from polling floods.
// The route itself caches its response for 60 s, but this caps abuse per IP
// so a runaway client cannot even burn through the cached slot.
const healthLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20,             // 20 health checks per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'error',
    service: 'whatsapp',
    details: 'Too many health checks, slow down.',
  },
});

module.exports = { generalLimiter, authLimiter, healthLimiter };
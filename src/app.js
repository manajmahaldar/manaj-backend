const express      = require('express');
const cors         = require('cors');
const morgan       = require('morgan');
const cookieParser = require('cookie-parser');
const Sentry       = require('@sentry/node');
const { nodeProfilingIntegration } = require('@sentry/profiling-node');
const client       = require('prom-client');
const helmet       = require('helmet');
const rateLimit    = require('express-rate-limit');
const compression  = require('compression');
const app          = express();

// Initialize Sentry FIRST, and only when a real DSN is configured
const sentryEnabled = Boolean(process.env.SENTRY_DSN);
if (sentryEnabled) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    integrations: [
      Sentry.httpIntegration(),
      Sentry.expressIntegration(),
      nodeProfilingIntegration(),
    ],
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0.1),
    profilesSampleRate: Number(process.env.SENTRY_PROFILES_SAMPLE_RATE || 0.1),
  });
}

// Configure Prometheus Metrics Collection
const collectDefaultMetrics = client.collectDefaultMetrics;
collectDefaultMetrics({ prefix: 'monaj_core_' });

// --- Rate Limiters ---
const RedisStore = require('rate-limit-redis').default;
const { client: redisClient, isConnected } = require('./config/redisClient');

const getRedisStore = (prefix) => {
    if (isConnected()) {
        return new RedisStore({
            sendCommand: (...args) => redisClient.sendCommand(args),
            prefix: prefix
        });
    }
    return undefined; // fallback to memory
};

// General API limiter: 300 requests per minute per IP (override with RATE_LIMIT_API_MAX)
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: Number(process.env.RATE_LIMIT_API_MAX) || 300,
  store: getRedisStore('rl:api:'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { msg: 'Too many requests. Please try again in a minute.' },
});

// Auth routes: 30 requests per minute per IP (override with RATE_LIMIT_AUTH_MAX)
const authLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: Number(process.env.RATE_LIMIT_AUTH_MAX) || 30,
  store: getRedisStore('rl:global_auth:'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { msg: 'Too many login/register attempts. Please try again in a minute.' },
});

// --- Security Middleware ---
app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://accounts.google.com"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      imgSrc: ["'self'", "data:", "https://res.cloudinary.com", "https://lh3.googleusercontent.com"],
      connectSrc: ["'self'", "https://monaj-frontend.vercel.app", "https://manaj-backend.onrender.com", "https://accounts.google.com", "https://www.matsyalink.com"],
      frameSrc: ["'self'", "https://accounts.google.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: [],
    },
  },
  hsts: {
    maxAge: 31536000, // 1 year
    includeSubDomains: true,
    preload: true,
  },
  referrerPolicy: { policy: "no-referrer" },
  frameguard: { action: 'deny' }, // prevent Clickjacking
  noSniff: true, // enforce X-Content-Type-Options: nosniff
}));

// Extra HTTP Security Headers
app.use((_req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

const allowedOrigins = process.env.ALLOWED_ORIGINS 
  ? process.env.ALLOWED_ORIGINS.split(',') 
  : ['http://localhost:5173', 'http://127.0.0.1:5173', 'https://monaj-frontend.vercel.app', 'https://manaj-backend.onrender.com', 'https://www.matsyalink.com'];

app.use(cors({
  origin: (origin, callback) => {
    // Local development verification
    if (!origin) return callback(null, true);
    
    if (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
      return callback(null, true);
    }
    
    const normalizedOrigin = origin.replace(/\/$/, '');
    if (allowedOrigins.indexOf(normalizedOrigin) !== -1) {
      callback(null, true);
    } else {
      console.warn(`[CORS Blocked] Origin not allowed: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// --------------------------------------------------------------------------
// Custom XSS + NoSQL Injection sanitization (both xss-clean and
// express-mongo-sanitize crash on Express v5 because req.query became a
// read-only getter; we replicate their protection manually)
// --------------------------------------------------------------------------
const escapeHtml = (str) => {
  if (typeof str !== 'string') return str;
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
};

const sanitizeValue = (val) => {
  if (typeof val === 'string') return escapeHtml(val);
  if (Array.isArray(val)) return val.map(sanitizeValue);
  if (val && typeof val === 'object') return sanitizeObj(val);
  return val;
};

const sanitizeObj = (obj) => {
  if (!obj || typeof obj !== 'object') return obj;
  for (const key of Object.keys(obj)) {
    // Strip NoSQL injection operators (keys starting with '$' or containing '.')
    if (key.startsWith('$') || key.includes('.')) {
      delete obj[key];
    } else {
      obj[key] = sanitizeValue(obj[key]);
    }
  }
  return obj;
};

// Query strings: only strip NoSQL operators (no HTML escaping, so search text stays intact).
// Express 5 exposes req.query as a getter, so we replace it with a sanitized copy.
const stripOperators = (val) => {
  if (Array.isArray(val)) return val.map(stripOperators);
  if (!val || typeof val !== 'object') return val;
  const clean = {};
  for (const [key, inner] of Object.entries(val)) {
    if (key.startsWith('$') || key.includes('.')) continue;
    clean[key] = stripOperators(inner);
  }
  return clean;
};

app.use((req, _res, next) => {
  if (req.body) sanitizeObj(req.body);
  if (req.params) sanitizeObj(req.params);
  Object.defineProperty(req, 'query', {
    value: stripOperators({ ...req.query }),
    writable: true,
    configurable: true,
    enumerable: true,
  });
  next();
});

app.use(morgan('dev'));
app.use(compression()); // Compress all responses
app.use(cookieParser()); // Parse httpOnly refresh token cookies

// Performance Logging Middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (duration > 500) {
      console.warn(`[SLOW API] ${req.method} ${req.originalUrl} - ${duration}ms`);
    }
  });
  next();
});

// Apply rate limiters
app.use('/api/', apiLimiter);
app.use('/api/auth/', authLimiter);

const { isVerified, auth } = require('./middleware/auth.middleware');

// Routes
app.use('/api/auth', require('./routes/auth.routes.js'));
app.use('/api/users', require('./routes/user.routes.js'));
app.use('/api/feed', require('./routes/feed.routes.js'));
app.use('/api/listings', require('./routes/listing.routes.js'));
app.use('/api/posts', require('./routes/buying-post.routes.js'));
app.use('/api/orders', require('./routes/order.routes.js'));
app.use('/api/admin', require('./routes/admin.routes.js'));
app.use('/api/admin/media', require('./routes/media.routes.js'));
app.use('/api/knowledge', require('./routes/knowledge.routes.js'));
app.use('/api/learning', require('./routes/learning/index.js'));
app.use('/api/legal', require('./routes/legal.routes.js'));
app.use('/api/ai', require('./routes/ai.routes.js'));
app.use('/api/marketplace-ai', require('./routes/ai.routes.js'));
app.use('/api/farming-ai', require('./routes/farmingAI.routes.js'));
app.use('/api/admin/farming-ai', require('./routes/adminFarmingAI.routes.js'));
app.use('/api/contact-clicks', require('./routes/contactClick.routes.js'));

// Public hero settings endpoint
const { getHeroSettings } = require('./controllers/media.controller');
app.get('/api/hero-settings', getHeroSettings);

// Role-specific RBAC routes
app.use('/api/farmer', require('./routes/farmer.routes.js'));
app.use('/api/seller', require('./routes/seller.routes.js'));
app.use('/api/trader', require('./routes/trader.routes.js'));
app.use('/api/hatchery', require('./routes/hatchery.routes.js'));

// Health check endpoint
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Prometheus metrics: hidden (404) unless METRICS_TOKEN is set and sent as a Bearer token
app.get('/metrics', async (req, res) => {
  const token = process.env.METRICS_TOKEN;
  if (!token || req.get('authorization') !== `Bearer ${token}`) {
    return res.status(404).json({ msg: 'Not found' });
  }
  res.set('Content-Type', client.register.contentType);
  res.end(await client.register.metrics());
});

// Basic Route
app.get('/', (_req, res) => {
  res.send('Fish Marketplace API is running...');
});

// Sentry error handler must be before any other error middleware and after all controllers
if (sentryEnabled) Sentry.setupExpressErrorHandler(app);

const logger = require('./utils/logger');

// Global error handler
app.use((err, _req, res, _next) => {
  // Log full error internally with Winston
  logger.error(`${err.message}`, { stack: err.stack, method: _req.method, url: _req.originalUrl });

  // Return clean message to client
  const isProd = process.env.NODE_ENV === 'production';
  res.status(err.status || 500).json({ 
    msg: err.message || 'Internal Server Error',
    ...(isProd ? {} : { stack: err.stack }) // Hide stack in production
  });
});

module.exports = app;

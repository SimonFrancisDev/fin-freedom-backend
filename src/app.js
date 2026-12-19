import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import env from './config/env.js';

import healthRoutes from './routes/healthRoutes.js';
import indexerRoutes from './routes/indexerRoutes.js';
import freedomPlusRoutes from './routes/freedomPlusRoutes.js';
import receiptRoutes from './routes/receiptRoutes.js';
import orbitEventRoutes from './routes/orbitEventRoutes.js';
import orbitRoutes from './routes/orbitRoutes.js';
import communityRoutes from './routes/communityRoutes.js';
import adminCommunityRoutes from './routes/adminCommunityRoutes.js';
import supportRoutes from './routes/supportRoutes.js';
import referralRoutes from './routes/referralRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import adminNotificationRoutes from './routes/adminNotificationRoutes.js';
import telegramRoutes from './routes/telegramRoutes.js';
import profilePrivacyRoutes from './routes/profilePrivacyRoutes.js';
import taskRoutes from './routes/taskRoutes.js';
import { journeyRouter } from './routes/journey2026Routes.js';
import adminTaskRoutes from './routes/adminTaskRoutes.js';
import launchRoutes, { requireNewFeatureAccess } from './routes/launchRoutes.js';

const app = express();

app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

const allowedOrigins = [
  ...(env.NODE_ENV === 'production' ? [] : ['http://localhost:3000', 'http://127.0.0.1:3000']),
  env.FRONTEND_ORIGIN,
  ...(env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
].filter(Boolean);

const hasConfiguredCorsOrigins = Boolean(env.FRONTEND_ORIGIN || env.CORS_ALLOWED_ORIGINS);
if (env.NODE_ENV === 'production' && !hasConfiguredCorsOrigins) {
  throw new Error('FRONTEND_ORIGIN or CORS_ALLOWED_ORIGINS must be configured in production');
}

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);

      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      if (!hasConfiguredCorsOrigins && env.NODE_ENV !== 'production') {
        return callback(null, true);
      }

      return callback(new Error('Origin not allowed by CORS'));
    },
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Early-Access', 'X-Profile-Viewer-Address', 'X-File-Name', env.ADMIN_API_HEADER || 'x-admin-key'],
  })
);

// app.options('*', cors());
// app.options('/:any*', cors());

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

app.use(
  rateLimit({
    windowMs: env.API_RATE_LIMIT_WINDOW_MS,
    max: env.API_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      message: 'Too many requests. Please try again shortly.',
    },
    skip: (req) => req.path === '/api/health' || req.path === '/',
  })
);

app.use(morgan(env.NODE_ENV === 'production' ? 'combined' : 'dev'));

app.get('/', (req, res) => {
  res.status(200).json({
    ok: true,
    message: 'FinFreedom backend is running',
    indexerEnabled: env.RUN_INDEXER,
  });
});

app.use('/api/health', healthRoutes);
app.use('/api/indexer', indexerRoutes);
app.use('/api/launch', launchRoutes);
app.use('/api/freedom-plus', requireNewFeatureAccess, freedomPlusRoutes);
app.use('/api/receipts', receiptRoutes);
app.use('/api/orbit-events', orbitEventRoutes);
app.use('/api/orbits', orbitRoutes);
app.use('/api/community', communityRoutes);
app.use('/api/admin/community', adminCommunityRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/referral', referralRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin/notifications', adminNotificationRoutes);
app.use('/api/telegram', telegramRoutes);
app.use('/api/profile-privacy', profilePrivacyRoutes);
app.use('/api/tasks', requireNewFeatureAccess, taskRoutes);
app.use('/api/journey/2026', journeyRouter());
app.use('/api/admin/tasks', adminTaskRoutes);

app.use((req, res) => {
  res.status(404).json({
    ok: false,
    message: 'Route not found',
  });
});

app.use((err, req, res, next) => {
  console.error(err);

  const status = err.status || 500;
  const message =
    status >= 500 && env.NODE_ENV === 'production'
      ? 'Internal server error'
      : err.message || 'Internal server error';

  res.status(status).json({
    ok: false,
    message,
  });
});

export default app;














// import express from 'express';
// import cors from 'cors';
// import helmet from 'helmet';
// import morgan from 'morgan';
// import rateLimit from 'express-rate-limit';
// import env from './config/env.js';

// import healthRoutes from './routes/healthRoutes.js';
// import indexerRoutes from './routes/indexerRoutes.js';
// import receiptRoutes from './routes/receiptRoutes.js';
// import orbitEventRoutes from './routes/orbitEventRoutes.js';
// import orbitRoutes from './routes/orbitRoutes.js';
// import communityRoutes from './routes/communityRoutes.js';
// import adminCommunityRoutes from './routes/adminCommunityRoutes.js';
// import supportRoutes from './routes/supportRoutes.js';

// const app = express();

// app.set('trust proxy', 1);

// app.use(helmet());
// app.use(cors());
// app.use(express.json({ limit: '2mb' }));
// app.use(express.urlencoded({ extended: true }));

// app.use(
//   rateLimit({
//     windowMs: env.API_RATE_LIMIT_WINDOW_MS,
//     max: env.API_RATE_LIMIT_MAX,
//     standardHeaders: true,
//     legacyHeaders: false,
//     message: {
//       ok: false,
//       message: 'Too many requests. Please try again shortly.',
//     },
//   })
// );

// app.use(morgan(env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// app.get('/', (req, res) => {
//   res.status(200).json({
//     ok: true,
//     message: 'FinFreedom backend is running',
//     indexerEnabled: env.RUN_INDEXER,
//   });
// });

// app.use('/api/health', healthRoutes);
// app.use('/api/indexer', indexerRoutes);
// app.use('/api/receipts', receiptRoutes);
// app.use('/api/orbit-events', orbitEventRoutes);
// app.use('/api/orbits', orbitRoutes);
// app.use('/api/community', communityRoutes);
// app.use('/api/admin/community', adminCommunityRoutes);
// app.use('/api/support', supportRoutes);

// app.use((req, res) => {
//   res.status(404).json({
//     ok: false,
//     message: 'Route not found',
//   });
// });

// app.use((err, req, res, next) => {
//   console.error(err);

//   const status = err.status || 500;
//   const message =
//     status >= 500 && env.NODE_ENV === 'production'
//       ? 'Internal server error'
//       : err.message || 'Internal server error';

//   res.status(status).json({
//     ok: false,
//     message,
//   });
// });

// export default app;

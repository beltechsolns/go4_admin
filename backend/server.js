// import express from 'express';
// import cors from 'cors';
// import fs from 'fs';
// import path from 'path';
// import { fileURLToPath } from 'url';
// import dotenv from 'dotenv';

// import { pool } from './src/config/db.js';
// import { initFirebase } from './src/config/firebase.js';
// import errorHandler from './src/middleware/errorHandler.js';

// import authRoutes from './src/routes/auth.routes.js';
// import dashboardRoutes from './src/routes/dashboard.routes.js';
// import customersRoutes from './src/routes/customers.routes.js';
// import ridersRoutes from './src/routes/riders.routes.js';
// import deliveriesRoutes from './src/routes/deliveries.routes.js';
// import storesRoutes from './src/routes/stores.routes.js';
// import categoriesRoutes from './src/routes/categories.routes.js';
// import reportsRoutes from './src/routes/reports.routes.js';
// import pricingRoutes from './src/routes/pricing.routes.js';
// import settingsRoutes from './src/routes/settings.routes.js';
// import trackingRoutes from './src/routes/tracking.routes.js';
// import customerRoutes from './src/routes/customer.routes.js';
// import ordersRoutes from './src/routes/orders.routes.js';

// dotenv.config();

// const app = express();
// const PORT = process.env.PORT || 5000;

// // CORS configuration - allow admin frontend + Flutter app
// const allowedOrigins = [
//   process.env.FRONTEND_URL || 'http://localhost:5173',
//   'http://localhost:3000',
//   'http://localhost:5000',
// ];
// app.use(cors({
//   origin: function (origin, callback) {
//     // Allow requests with no origin (mobile apps, curl, Postman)
//     if (!origin || allowedOrigins.includes(origin)) {
//       callback(null, true);
//     } else {
//       callback(null, true); // Allow all origins for Flutter app
//     }
//   },
//   credentials: true,
//   methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
//   allowedHeaders: ['Content-Type', 'Authorization'],
// }));

// app.use(express.json());

// const __filename = fileURLToPath(import.meta.url);
// const __dirname = path.dirname(__filename);

// // Ensure the uploads directory exists (Render creates a fresh filesystem each deploy)
// const uploadsDir = path.join(__dirname, 'uploads');
// fs.mkdirSync(uploadsDir, { recursive: true });


// app.get('/', (req, res) => {
//   res.json({
//     success: true,
//     message: 'G4 Delivery API is running',
//     version: '1.0.0',
//     documentation: 'G4 Delivery API'
//   });
// });
// // Static files for uploads
// app.use('/uploads', express.static(uploadsDir));

// // Health check
// app.get('/api/health', async (req, res) => {
//   try {
//     await pool.query('SELECT 1');

//     res.json({
//       success: true,
//       message: 'G4 Delivery API is running',
//       database: 'connected',
//     });
//   } catch (error) {
//     res.status(503).json({
//       success: false,
//       message: 'Database connection failed',
//     });
//   }
// });
// // Mount routes
// app.use('/api/auth', authRoutes);
// app.use('/api/dashboard', dashboardRoutes);
// app.use('/api/customers', customersRoutes);
// app.use('/api/riders', ridersRoutes);
// app.use('/api/deliveries', deliveriesRoutes);
// app.use('/api/stores', storesRoutes);
// app.use('/api/categories', categoriesRoutes);
// app.use('/api/reports', reportsRoutes);
// app.use('/api/pricing', pricingRoutes);
// app.use('/api/settings', settingsRoutes);
// app.use('/api/tracking', trackingRoutes);
// app.use('/api/orders', ordersRoutes);

// // Customer-facing API (merged from Flutter app backend)
// app.use('/api/v1', customerRoutes);

// // 404 handler
// app.use((req, res) => {
//   res.status(404).json({ success: false, error: 'Route not found' });
// });

// // Global error handler
// app.use(errorHandler);

// // Connect to DB then start server
// async function startServer() {
//   try {
//     initFirebase();

//     const client = await pool.connect();
//     client.release();
//     console.log('✅ PostgreSQL connected');

//     app.listen(PORT, () => {
//       console.log(`🚀 G4 Delivery Backend running on port ${PORT}`);
//     });
//   } catch (err) {
//     console.error('❌ Failed to connect to PostgreSQL:', err.message);
//     process.exit(1);
//   }
// }

// startServer();



import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import swaggerUi from 'swagger-ui-express';

import { pool } from './src/config/db.js';
import { initFirebase } from './src/config/firebase.js';
import errorHandler from './src/middleware/errorHandler.js';

import authRoutes from './src/routes/auth.routes.js';
import dashboardRoutes from './src/routes/dashboard.routes.js';
import customersRoutes from './src/routes/customers.routes.js';
import ridersRoutes from './src/routes/riders.routes.js';
import deliveriesRoutes from './src/routes/deliveries.routes.js';
import storesRoutes from './src/routes/stores.routes.js';
import categoriesRoutes from './src/routes/categories.routes.js';
import reportsRoutes from './src/routes/reports.routes.js';
import pricingRoutes from './src/routes/pricing.routes.js';
import settingsRoutes from './src/routes/settings.routes.js';
import trackingRoutes from './src/routes/tracking.routes.js';
import customerRoutes from './src/routes/customer.routes.js';
import ordersRoutes from './src/routes/orders.routes.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ==========================================
// CORS CONFIGURATION
// ==========================================

const allowedOrigins = [
  process.env.FRONTEND_URL || 'http://localhost:5173',
  'http://localhost:3000',
  'http://localhost:5000',
];

app.use(cors({
  origin: function (origin, callback) {
    // Allow mobile apps, Postman and curl.
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      // Preserve existing Flutter app behavior.
      callback(null, true);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

app.use(express.json());

// ==========================================
// UPLOADS DIRECTORY
// ==========================================

const uploadsDir = path.join(__dirname, 'uploads');

fs.mkdirSync(uploadsDir, { recursive: true });

app.use('/uploads', express.static(uploadsDir));

// ==========================================
// ROOT ENDPOINT
// ==========================================

app.get('/', (req, res) => {
  res.json({
    success: true,
    message: 'G4 Delivery API is running',
    version: '1.0.0',
    documentation: '/api-docs',
  });
});

// ==========================================
// HEALTH CHECK
// ==========================================

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');

    res.json({
      success: true,
      message: 'G4 Delivery API is running',
      database: 'connected',
    });
  } catch (error) {
    res.status(503).json({
      success: false,
      message: 'Database connection failed',
    });
  }
});

// ==========================================
// ADMIN API ROUTES
// ==========================================

app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/riders', ridersRoutes);
app.use('/api/deliveries', deliveriesRoutes);
app.use('/api/stores', storesRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/pricing', pricingRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/tracking', trackingRoutes);
app.use('/api/orders', ordersRoutes);

// ==========================================
// CUSTOMER / FLUTTER API ROUTES
// ==========================================

app.use('/api/v1', customerRoutes);

// ==========================================
// SWAGGER DOCUMENTATION
// ==========================================

const swaggerFile = path.join(__dirname, 'swagger-output.json');

if (fs.existsSync(swaggerFile)) {
  try {
    const swaggerDocument = JSON.parse(
      fs.readFileSync(swaggerFile, 'utf8')
    );

    app.use(
      '/api-docs',
      swaggerUi.serve,
      swaggerUi.setup(swaggerDocument, {
        explorer: true,
        customSiteTitle: 'G4 Delivery API Documentation',
      })
    );

    console.log('📚 Swagger documentation enabled at /api-docs');
  } catch (error) {
    console.error('❌ Failed to load Swagger documentation:', error.message);
  }
} else {
  console.warn(
    '⚠️ Swagger file not found. Run npm run swagger to generate it.'
  );
}

// ==========================================
// 404 HANDLER
// ==========================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Route not found',
  });
});

// ==========================================
// GLOBAL ERROR HANDLER
// ==========================================

app.use(errorHandler);

// ==========================================
// START SERVER
// ==========================================

async function startServer() {
  try {
    initFirebase();

    const client = await pool.connect();
    client.release();

    console.log('✅ PostgreSQL connected');

    app.listen(PORT, () => {
      console.log(`🚀 G4 Delivery Backend running on port ${PORT}`);
      console.log(`📚 Swagger: http://localhost:${PORT}/api-docs`);
    });

  } catch (err) {
    console.error(
      '❌ Failed to connect to PostgreSQL:',
      err.message
    );

    process.exit(1);
  }
}

startServer();

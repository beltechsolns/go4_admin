
import swaggerAutogen from 'swagger-autogen';

const doc = {
  info: {
    title: 'G4 Delivery API',
    description: 'API documentation for the G4 Delivery backend',
    version: '1.0.0',
  },
  host: 'localhost:5000',
  schemes: ['http'],
  basePath: '/',
  tags: [
    {
      name: 'Authentication',
      description: 'Customer and rider authentication',
    },
    {
      name: 'Customers',
      description: 'Customer management',
    },
    {
      name: 'Orders',
      description: 'Order management',
    },
    {
      name: 'Riders',
      description: 'Rider management',
    },
    {
      name: 'Stores',
      description: 'Store management',
    },
  ],
};

const outputFile = './swagger-output.json';

// Start with the main server file.
// Add individual route files if needed.
const endpointsFiles = ['./server.js'];

swaggerAutogen()(outputFile, endpointsFiles, doc);

// Runs before every test file. Keeps tests independent of a real .env.
process.env.NODE_ENV = 'test';
process.env.DEMO_WEIGHT_KG ??= '70';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/gerak_in_test';

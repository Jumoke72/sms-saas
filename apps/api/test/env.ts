/** Connection settings for the test run, shared by vitest.config.ts and the global setup. */
const db = process.env.TEST_DATABASE_NAME ?? 'sms_test';
const host = process.env.TEST_DATABASE_HOST ?? '127.0.0.1:5432';

export const testEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: `postgres://sms_app:sms_app@${host}/${db}`,
  DATABASE_OWNER_URL: `postgres://sms_owner:sms_owner@${host}/${db}`,
  APP_DB_PASSWORD: 'sms_app',
  JWT_SECRET: 'test-secret-not-for-production',
  BASE_DOMAIN: 'schools.test',
};

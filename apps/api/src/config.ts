const DEV_SECRET = 'dev-only-secret-change-me';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  isProd: process.env.NODE_ENV === 'production',
  appDbUrl: process.env.DATABASE_URL ?? 'postgres://sms_app:sms_app@127.0.0.1:5432/sms_dev',
  ownerDbUrl: process.env.DATABASE_OWNER_URL ?? 'postgres://sms_owner:sms_owner@127.0.0.1:5432/sms_dev',
  appDbPassword: process.env.APP_DB_PASSWORD ?? 'sms_app',
  jwtSecret: process.env.JWT_SECRET ?? DEV_SECRET,
  baseDomain: (process.env.BASE_DOMAIN ?? 'localhost').toLowerCase(),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  accessTtlSeconds: 15 * 60,
  refreshTtlDays: 30,
  otpTtlMinutes: 5,
  otpMaxAttempts: 5,
  paystackSecret: process.env.PAYSTACK_SECRET_KEY ?? '',
  termiiKey: process.env.TERMII_API_KEY ?? '',
  termiiSender: process.env.TERMII_SENDER_ID ?? 'School',
};

if (config.isProd && (config.jwtSecret === DEV_SECRET || config.jwtSecret.length < 32)) {
  throw new Error('JWT_SECRET must be set to a random value of at least 32 characters in production');
}

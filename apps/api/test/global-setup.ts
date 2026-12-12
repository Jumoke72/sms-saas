import { migrate } from '../src/db/migrate.js';
import { testEnv } from './env.js';

/** Rebuilds the test database from the migrations before the suite runs. */
export default async function setup(): Promise<void> {
  await migrate({ ownerUrl: testEnv.DATABASE_OWNER_URL, reset: true });
}

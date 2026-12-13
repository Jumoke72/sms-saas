import { NestFactory } from '@nestjs/core';
import { AppModule, configureApp } from './app.module.js';
import { config } from './config.js';
import { OutboxRelay } from './modules/notifications/notifications.module.js';

const app = await NestFactory.create(AppModule);
configureApp(app);
await app.listen(config.port);
console.log(`API listening on port ${config.port}`);

// The outbox relay: one in-process loop, because the queue is PostgreSQL and the scale is one VPS.
const relay = app.get(OutboxRelay);
let draining = false;
setInterval(() => {
  if (draining) return;
  draining = true;
  relay
    .run()
    .catch((err: unknown) => console.error('outbox relay:', err))
    .finally(() => (draining = false));
}, 5000).unref();

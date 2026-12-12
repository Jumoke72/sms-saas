import { NestFactory } from '@nestjs/core';
import { AppModule, configureApp } from './app.module.js';
import { config } from './config.js';

const app = await NestFactory.create(AppModule);
configureApp(app);
await app.listen(config.port);
console.log(`API listening on port ${config.port}`);

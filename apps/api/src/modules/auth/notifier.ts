import { Injectable, Logger } from '@nestjs/common';
import { config } from '../../config.js';

/**
 * Sends messages to people. D1 only logs; the SMS and WhatsApp providers arrive with the
 * communication module (D3/D4) and replace this class without touching callers.
 */
@Injectable()
export class Notifier {
  private readonly log = new Logger('Notifier');

  async sendOtp(phone: string, code: string, schoolName: string): Promise<void> {
    // Never log the code in production.
    this.log.log(config.isProd ? `one-time code queued for ${mask(phone)}` : `one-time code for ${phone} at ${schoolName}: ${code}`);
  }
}

const mask = (phone: string): string => `${phone.slice(0, 4)}…${phone.slice(-2)}`;

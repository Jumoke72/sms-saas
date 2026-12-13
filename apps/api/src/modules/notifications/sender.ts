import { Logger } from '@nestjs/common';
import { config } from '../../config.js';

/**
 * Outbound SMS (and later WhatsApp) behind one seam. Termii is the first Nigerian provider wired up;
 * without a key, messages are logged so development and tests never touch the network.
 * Messages carry no grades, medical details or balances beyond what the fee texts state by design.
 */
export interface SmsSender {
  send(phone: string, text: string): Promise<void>;
}

export const SMS_SENDER = 'SMS_SENDER';

const log = new Logger('Sms');

class LogSender implements SmsSender {
  async send(phone: string, text: string): Promise<void> {
    log.log(`[sms-sim to ${phone}] ${text}`);
  }
}

class TermiiSender implements SmsSender {
  async send(phone: string, text: string): Promise<void> {
    try {
      const res = await fetch('https://api.ng.termii.com/api/sms/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ api_key: config.termiiKey, to: phone, from: config.termiiSender, sms: text, type: 'plain', channel: 'generic' }),
      });
      if (!res.ok) log.error(`Termii refused a message: ${res.status} ${await res.text()}`);
    } catch (err) {
      // Delivery is best-effort; the in-app notification is already written.
      log.error(`Termii unreachable: ${(err as Error).message}`);
    }
  }
}

export function createSmsSender(): SmsSender {
  return config.termiiKey ? new TermiiSender() : new LogSender();
}

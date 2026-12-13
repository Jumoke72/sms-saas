import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { safeEqual } from '../../common/security.js';
import { config } from '../../config.js';

export interface InitArgs {
  reference: string;
  amountKobo: number;
  email: string;
  /** Settlement subaccount for the school, so fees never pool with the platform. */
  subaccount: string | null;
  channels: ('card' | 'bank_transfer' | 'ussd')[];
}

export interface GatewayEvent {
  reference: string;
  success: boolean;
  amountKobo: number;
}

/**
 * The one seam between the finance module and a payment provider. Paystack is the launch provider;
 * a second provider is a second implementation of this interface, nothing else changes.
 */
export interface PaymentGateway {
  readonly name: 'paystack' | 'simulated';
  initialize(args: InitArgs): Promise<{ authorizationUrl: string }>;
  /** Verifies a webhook came from the provider; raw body, not parsed JSON. */
  verifySignature(rawBody: Buffer, signature: string | undefined): boolean;
  /** Pulls the reference and outcome out of a webhook body, or null for events we ignore. */
  parseEvent(body: unknown): GatewayEvent | null;
}

const log = new Logger('Payments');

export class PaystackGateway implements PaymentGateway {
  readonly name = 'paystack' as const;

  constructor(private readonly secretKey: string) {}

  async initialize(args: InitArgs): Promise<{ authorizationUrl: string }> {
    const res = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.secretKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        reference: args.reference,
        amount: args.amountKobo,
        email: args.email,
        channels: args.channels,
        ...(args.subaccount ? { subaccount: args.subaccount } : {}),
      }),
    });
    const data = (await res.json()) as { status: boolean; message?: string; data?: { authorization_url: string } };
    if (!res.ok || !data.status || !data.data) throw new Error(`Paystack refused the payment: ${data.message ?? res.status}`);
    return { authorizationUrl: data.data.authorization_url };
  }

  verifySignature(rawBody: Buffer, signature: string | undefined): boolean {
    if (!signature) return false;
    const expected = createHmac('sha512', this.secretKey).update(rawBody).digest('hex');
    return safeEqual(expected, signature);
  }

  parseEvent(body: unknown): GatewayEvent | null {
    const e = body as { event?: string; data?: { reference?: string; amount?: number; status?: string } };
    if (!e?.event?.startsWith('charge.') || !e.data?.reference) return null;
    return { reference: e.data.reference, success: e.event === 'charge.success' && e.data.status === 'success', amountKobo: e.data.amount ?? 0 };
  }
}

/** Development and tests: no network, a dev-only endpoint settles the payment in place of the provider's page. */
export class SimulatedGateway implements PaymentGateway {
  readonly name = 'simulated' as const;

  async initialize(args: InitArgs): Promise<{ authorizationUrl: string }> {
    log.log(`[pay-sim] ${args.reference} for ${args.amountKobo} kobo → POST /pay/simulate/${args.reference}`);
    return { authorizationUrl: `/pay/simulate/${args.reference}` };
  }

  verifySignature(): boolean {
    return true;
  }

  parseEvent(body: unknown): GatewayEvent | null {
    const e = body as { reference?: string; amountKobo?: number };
    return e?.reference ? { reference: e.reference, success: true, amountKobo: e.amountKobo ?? 0 } : null;
  }
}

export const GATEWAY = 'PAYMENT_GATEWAY';
export function createGateway(): PaymentGateway {
  if (config.paystackSecret) return new PaystackGateway(config.paystackSecret);
  if (config.isProd) throw new Error('PAYSTACK_SECRET_KEY must be set in production');
  return new SimulatedGateway();
}

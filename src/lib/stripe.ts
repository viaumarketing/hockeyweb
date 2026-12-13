// Stripe, for selling packages and game passes. Without STRIPE_SECRET_KEY the store runs in demo
// mode (see src/lib/commerce/checkout.ts): purchases are granted without payment, but only outside
// production or when DEMO_DATA is on, so a real site never gives access away by mistake.
import Stripe from 'stripe';
import { env } from '@/lib/env';

let client: { key: string; stripe: Stripe } | null = null;

export function stripe(): Stripe | null {
  const key = env.stripeSecretKey;
  if (!key) return null;
  if (client?.key !== key) {
    const base = env.stripeApiBase ? new URL(env.stripeApiBase) : null;
    client = {
      key,
      stripe: new Stripe(key, {
        maxNetworkRetries: 2,
        timeout: 20_000,
        appInfo: { name: 'HockeyWeb', version: '2.0.0' },
        ...(base ? { host: base.hostname, port: base.port || (base.protocol === 'https:' ? 443 : 80), protocol: base.protocol.replace(':', '') as 'http' | 'https' } : {}),
      }),
    };
  }
  return client.stripe;
}

/** test or live: Stripe objects made with one key don't exist for the other. */
export function stripeMode(): 'test' | 'live' | null {
  const key = env.stripeSecretKey;
  if (!key) return null;
  return /^(sk|rk)_live_/.test(key) ? 'live' : 'test';
}

/** Purchases without payment: only where no Stripe key is set and it can't be a real store. */
export function demoPayments(): boolean {
  return !env.stripeSecretKey && (!env.isProd || env.demoData);
}

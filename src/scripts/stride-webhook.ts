#!/usr/bin/env tsx
/**
 * Stride webhook setup (sign-in mode only).
 *
 * Domestique's Stride app has one webhook subscription, covering every
 * athlete who connected Stride. This script manages it with an app token
 * (the client credentials grant). Run with: npm run stride:webhook [command]
 *
 *   list              Show the subscriptions and their health (the default).
 *   create [url]      Subscribe. The URL defaults to {BETTER_AUTH_URL}/webhooks/stride.
 *                     The server must already be answering there: Stride checks
 *                     it first. Prints the signing secret, which Stride shows only
 *                     once: set it as STRIDE_WEBHOOK_SECRET.
 *   enable <id>       Turn a subscription Stride disabled back on (same secret).
 *   delete <id>       Unsubscribe.
 *
 * Requirements: INTERVALS_CLIENT_ID (sign-in mode), STRIDE_CLIENT_ID and
 * STRIDE_CLIENT_SECRET.
 */

import { isSignInMode } from '../auth/middleware.js';
import { requestStrideAppToken } from '../clients/stride-oauth.js';
import { StrideWebhooks, type StrideWebhookSubscription } from '../clients/stride-webhooks.js';

function describe(subscription: StrideWebhookSubscription): string {
  const lines = [
    `${subscription.id}  ${subscription.status}`,
    `  URL: ${subscription.url}`,
    `  Events: ${subscription.events.join(', ')}`,
  ];
  if (subscription.last_delivery_at) lines.push(`  Last delivery: ${subscription.last_delivery_at}`);
  if (subscription.consecutive_failures > 0) {
    lines.push(`  Failing since ${subscription.failing_since ?? '?'} (${subscription.consecutive_failures} failures in a row)`);
  }
  if (subscription.disabled_reason) lines.push(`  Disabled: ${subscription.disabled_reason}`);
  return lines.join('\n');
}

async function main() {
  if (!isSignInMode()) {
    console.error('❌ Stride webhooks need sign-in mode (INTERVALS_CLIENT_ID). Single-user mode reads Stride with a personal token and has no webhooks.');
    process.exit(1);
  }
  const clientId = process.env.STRIDE_CLIENT_ID;
  const clientSecret = process.env.STRIDE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error('❌ Set STRIDE_CLIENT_ID and STRIDE_CLIENT_SECRET first.');
    process.exit(1);
  }

  const [command = 'list', argument] = process.argv.slice(2);
  const webhooks = new StrideWebhooks(await requestStrideAppToken(clientId, clientSecret));

  switch (command) {
    case 'list': {
      const subscriptions = await webhooks.list();
      console.log(subscriptions.length ? subscriptions.map(describe).join('\n\n') : 'No Stride webhook subscriptions yet. Run: npm run stride:webhook create');
      break;
    }
    case 'create': {
      const base = process.env.BETTER_AUTH_URL;
      const url = argument ?? (base ? new URL('/webhooks/stride', base).toString() : null);
      if (!url) {
        console.error('❌ Give the URL, or set BETTER_AUTH_URL.');
        process.exit(1);
      }
      const created = await webhooks.create(url);
      console.log(`✅ Subscribed.\n\n${describe(created)}`);
      if (created.secret) {
        console.log('\nSet this as STRIDE_WEBHOOK_SECRET and restart the server. Stride won\'t show it again:\n');
        console.log(created.secret);
      }
      break;
    }
    case 'enable':
    case 'delete': {
      if (!argument) {
        console.error(`❌ Usage: npm run stride:webhook ${command} <subscription id>`);
        process.exit(1);
      }
      if (command === 'enable') console.log(`✅ Enabled.\n\n${describe(await webhooks.enable(argument))}`);
      else {
        await webhooks.delete(argument);
        console.log(`✅ Deleted ${argument}.`);
      }
      break;
    }
    default:
      console.error(`❌ Unknown command "${command}". Use list, create, enable or delete.`);
      process.exit(1);
  }
}

const isMainModule = process.argv[1]?.endsWith('stride-webhook.js') || process.argv[1]?.endsWith('stride-webhook.ts');

if (isMainModule) {
  main().catch((error) => {
    console.error('❌', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

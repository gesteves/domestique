#!/usr/bin/env tsx
/**
 * Whoop OAuth Setup Script
 *
 * This script helps you obtain initial Whoop OAuth tokens for the owner in
 * single-user mode. Run with: npm run whoop:auth
 * In sign-in mode (INTERVALS_CLIENT_ID set), athletes connect Whoop on
 * /settings instead, and this script refuses to run.
 *
 * Requirements:
 * - WHOOP_CLIENT_ID and WHOOP_CLIENT_SECRET in environment
 * - REDIS_URL for storing tokens
 *
 * Redirect URI is determined automatically, first match wins:
 * - WHOOP_REDIRECT_URI, if set (e.g. https://{your domain}/callback)
 * - https://{FLY_APP_NAME}.fly.dev/callback, if FLY_APP_NAME is set
 * - Otherwise: http://localhost:3000/callback
 */

import * as readline from 'readline';
import { isSignInMode } from '../auth/middleware.js';
import { storeWhoopTokens, getRedisClient, closeRedis } from '../utils/redis.js';
import { buildWhoopAuthorizationUrl, exchangeWhoopCode, generateOAuthState } from '../clients/whoop-oauth.js';

export function getRedirectUri(): string {
  // An explicit redirect URI always wins
  if (process.env.WHOOP_REDIRECT_URI) {
    return process.env.WHOOP_REDIRECT_URI;
  }

  // Fall back to the Fly.io hostname if deployed there
  const flyAppName = process.env.FLY_APP_NAME;
  if (flyAppName) {
    return `https://${flyAppName}.fly.dev/callback`;
  }

  // Default to localhost
  return 'http://localhost:3000/callback';
}

async function main() {
  console.log('\n🏋️  Whoop OAuth Setup\n');

  if (isSignInMode()) {
    console.error('❌ This server runs in sign-in mode (INTERVALS_CLIENT_ID is set).');
    console.error('   Connect Whoop on the /settings page instead.');
    process.exit(1);
  }

  // Check required environment variables
  const clientId = process.env.WHOOP_CLIENT_ID;
  const clientSecret = process.env.WHOOP_CLIENT_SECRET;
  const redirectUri = getRedirectUri();
  const redisUrl = process.env.REDIS_URL;

  if (!clientId || !clientSecret) {
    console.error('❌ Missing required environment variables:');
    if (!clientId) console.error('   - WHOOP_CLIENT_ID');
    if (!clientSecret) console.error('   - WHOOP_CLIENT_SECRET');
    console.error('\nSet these in your .env file and try again.');
    process.exit(1);
  }

  if (!redisUrl) {
    console.error('❌ REDIS_URL is required to store tokens.');
    console.error('   Start Redis and set REDIS_URL in your .env file.');
    process.exit(1);
  }

  // Verify Redis connection
  try {
    const client = await getRedisClient();
    if (!client) {
      throw new Error('Failed to connect to Redis');
    }
    console.log('✅ Connected to Redis\n');
  } catch (error) {
    console.error('❌ Failed to connect to Redis:', error);
    process.exit(1);
  }

  // Build authorization URL
  const state = generateOAuthState();
  const authUrl = buildWhoopAuthorizationUrl(clientId, redirectUri, state);

  console.log('Step 1: Open this URL in your browser to authorize:\n');
  console.log(`   ${authUrl}\n`);
  console.log('Step 2: After authorizing, you\'ll be redirected to:');
  console.log(`   ${redirectUri}?code=AUTHORIZATION_CODE&state=${state}\n`);
  console.log('Step 3: Copy the authorization code from the URL (the "code" parameter).\n');

  // Prompt for authorization code
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const code = await new Promise<string>((resolve) => {
    rl.question('Enter the authorization code: ', (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });

  if (!code) {
    console.error('❌ No authorization code provided.');
    await closeRedis();
    process.exit(1);
  }

  // Exchange code for tokens
  console.log('\n⏳ Exchanging code for tokens...');

  try {
    const tokens = await exchangeWhoopCode({ code, clientId, clientSecret, redirectUri });
    const stored = await storeWhoopTokens(tokens);

    if (!stored.success) {
      console.error('\n❌ Failed to store tokens in Redis');
      await closeRedis();
      process.exit(1);
    }

    console.log('\n✅ Success! Tokens have been stored in Redis.');
    console.log('\n   Access token expires in:', Math.round((tokens.expiresAt - Date.now()) / 60000), 'minutes');
    console.log('   Refresh token stored permanently.');
    console.log('\n   You can now start the server - it will use these tokens automatically.\n');
  } catch (error) {
    console.error('\n❌ Failed to exchange code for tokens:', error);
    await closeRedis();
    process.exit(1);
  }

  await closeRedis();
}

// Only run main() when executed directly, not when imported
const isMainModule = process.argv[1]?.endsWith('whoop-oauth.js') ||
                     process.argv[1]?.endsWith('whoop-oauth.ts');

if (isMainModule) {
  main().catch((error) => {
    console.error('Unexpected error:', error);
    process.exit(1);
  });
}

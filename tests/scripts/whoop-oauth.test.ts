import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getRedirectUri } from '../../src/scripts/whoop-oauth.js';

describe('getRedirectUri', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    // Reset environment before each test
    process.env = { ...originalEnv };
    delete process.env.FLY_APP_NAME;
    delete process.env.WHOOP_REDIRECT_URI;
    delete process.env.BETTER_AUTH_URL;
  });

  afterEach(() => {
    // Restore original environment
    process.env = originalEnv;
  });

  it('should use FLY_APP_NAME when set', () => {
    process.env.FLY_APP_NAME = 'my-app';

    const result = getRedirectUri();

    expect(result).toBe('https://my-app.fly.dev/callback');
  });

  it('should prioritize WHOOP_REDIRECT_URI over everything else', () => {
    process.env.FLY_APP_NAME = 'my-app';
    process.env.BETTER_AUTH_URL = 'https://domestique.example';
    process.env.WHOOP_REDIRECT_URI = 'https://custom.example.com/callback';

    const result = getRedirectUri();

    expect(result).toBe('https://custom.example.com/callback');
  });

  it('should use BETTER_AUTH_URL over FLY_APP_NAME', () => {
    process.env.FLY_APP_NAME = 'my-app';
    process.env.BETTER_AUTH_URL = 'https://domestique.example';

    const result = getRedirectUri();

    expect(result).toBe('https://domestique.example/callback');
  });

  it('should strip a trailing slash from BETTER_AUTH_URL', () => {
    process.env.BETTER_AUTH_URL = 'https://domestique.example/';

    const result = getRedirectUri();

    expect(result).toBe('https://domestique.example/callback');
  });

  it('should use WHOOP_REDIRECT_URI when FLY_APP_NAME is not set', () => {
    process.env.WHOOP_REDIRECT_URI = 'https://custom.example.com/callback';

    const result = getRedirectUri();

    expect(result).toBe('https://custom.example.com/callback');
  });

  it('should default to localhost when no environment variables are set', () => {
    const result = getRedirectUri();

    expect(result).toBe('http://localhost:3000/callback');
  });

  it('should handle FLY_APP_NAME with hyphens', () => {
    process.env.FLY_APP_NAME = 'my-cool-app-123';

    const result = getRedirectUri();

    expect(result).toBe('https://my-cool-app-123.fly.dev/callback');
  });
});

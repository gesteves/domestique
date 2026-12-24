import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import PrivacyPage from '../../src/app/privacy/page.js';
import { redirectHost } from '../../src/web/oauth-client.js';
import { signInErrorMessage } from '../../src/web/session.js';

describe('signInErrorMessage', () => {
  it('explains each sign-in failure without raw error codes', () => {
    expect(signInErrorMessage(undefined)).toBeNull();
    expect(signInErrorMessage('not_invited')).toContain("doesn't have an invite");
    expect(signInErrorMessage('access_denied')).toBe("Sign-in canceled. You didn't allow access in Intervals.icu.");
    expect(signInErrorMessage('state_mismatch')).toBe("Sign-in didn't work. Try again.");
  });
});

describe('redirectHost', () => {
  it('names where an authorization returns to', () => {
    expect(redirectHost('https://claude.ai/api/mcp/auth_callback')).toBe('claude.ai');
    expect(redirectHost('http://localhost:6274/oauth/callback')).toBe('localhost:6274');
    expect(redirectHost('com.example.app:/callback')).toBeNull();
    expect(redirectHost('not a url')).toBeNull();
    expect(redirectHost(undefined)).toBeNull();
  });
});

describe('privacy page', () => {
  it('renders the policy without loading anything from a CDN', () => {
    const html = renderToStaticMarkup(PrivacyPage());
    expect(html).toContain('Domestique Privacy Policy');
    expect(html).toContain('Last updated');
    expect(html).toContain('https://github.com/gesteves/domestique/issues');
    expect(html).not.toContain('cdn.tailwindcss.com');
  });

  it('covers every service an athlete can connect', () => {
    const html = renderToStaticMarkup(PrivacyPage());
    for (const service of ['Intervals.icu', 'Whoop', 'TrainerRoad', 'Garmin']) expect(html).toContain(`<strong>${service}</strong>`);
  });
});

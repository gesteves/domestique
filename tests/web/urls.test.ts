import { describe, it, expect } from 'vitest';
import { messageFor, param, routineSettingsUrl, safeReturnPath } from '../../src/web/urls.js';

describe('task page links', () => {
  it("builds a task's page URL from the server's URL", () => {
    expect(routineSettingsUrl('https://d.example/', 'abc-123')).toBe('https://d.example/settings/tasks/abc-123');
    expect(routineSettingsUrl('https://d.example', 'abc-123')).toBe('https://d.example/settings/tasks/abc-123');
  });

  it('returns after sign-in only to a path on this site', () => {
    expect(safeReturnPath('/settings/tasks/abc')).toBe('/settings/tasks/abc');
    for (const bad of [undefined, '', 'https://evil.example', '//evil.example/x', '/\\evil.example', 'settings', '/\t/evil.example', '/\n/evil.example', ['/settings', '//evil.example']]) {
      expect(safeReturnPath(bad)).toBeNull();
    }
  });

  it('takes the first of a repeated parameter', () => {
    expect(param(['a', 'b'])).toBe('a');
    expect(param('a')).toBe('a');
    expect(param(undefined)).toBeUndefined();
  });

  it("looks a message up only among the page's own", () => {
    const messages = { connected: 'Connected.' };
    expect(messageFor(messages, 'connected')).toBe('Connected.');
    expect(messageFor(messages, ['connected', 'x'])).toBe('Connected.');
    for (const key of ['constructor', 'toString', '__proto__', 'missing', undefined]) {
      expect(messageFor(messages, key)).toBeUndefined();
    }
  });
});

import { describe, it, expect } from 'vitest';
import { routineSettingsUrl, safeReturnPath } from '../../src/web/urls.js';

describe('task page links', () => {
  it("builds a task's page URL from the server's URL", () => {
    expect(routineSettingsUrl('https://d.example/', 'abc-123')).toBe('https://d.example/settings/tasks/abc-123');
    expect(routineSettingsUrl('https://d.example', 'abc-123')).toBe('https://d.example/settings/tasks/abc-123');
  });

  it('returns after sign-in only to a path on this site', () => {
    expect(safeReturnPath('/settings/tasks/abc')).toBe('/settings/tasks/abc');
    for (const bad of [undefined, '', 'https://evil.example', '//evil.example/x', '/\\evil.example', 'settings']) {
      expect(safeReturnPath(bad)).toBeNull();
    }
  });
});

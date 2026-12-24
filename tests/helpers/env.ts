/**
 * Put `process.env` back to a saved copy (`{ ...process.env }`), in place.
 * Test files share worker processes, and `vi.stubEnv` holds on to the real
 * object: assigning a copy to `process.env` would break it for later files.
 */
export function restoreEnv(saved: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in saved)) delete process.env[key];
  }
  Object.assign(process.env, saved);
}

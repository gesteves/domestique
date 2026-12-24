import { afterAll } from 'vitest';
import { _setRetryBaseForTesting } from '../src/clients/http.js';
import { restoreEnv } from './helpers/env.js';

// Retried requests wait no time in tests (src/clients/http.ts).
_setRetryBaseForTesting(0);

// Test files share worker processes (`pool` in vitest.config.ts), so no file
// may leave its environment variables to the next one.
const savedEnv = { ...process.env };
afterAll(() => restoreEnv(savedEnv));

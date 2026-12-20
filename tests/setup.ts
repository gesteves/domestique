import { _setRetryBaseForTesting } from '../src/clients/http.js';

// Retried requests wait no time in tests (src/clients/http.ts).
_setRetryBaseForTesting(0);

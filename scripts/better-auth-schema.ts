/**
 * Config the Better Auth CLI loads to generate `src/db/auth-schema.ts`
 * (`npm run db:generate`). Only the plugin set and options matter here; the
 * values are placeholders and nothing connects to anything.
 */
import { createAuth } from '../src/auth/better-auth.js';
import { createDatabase } from '../src/db/index.js';

export const auth = createAuth({
  baseUrl: 'http://localhost:3000',
  secret: 'schema-generation-only-placeholder-secret',
  db: createDatabase(':memory:'),
  intervals: { clientId: 'placeholder', clientSecret: 'placeholder' },
  ownerAthleteId: 'placeholder',
});

import { defineConfig } from 'drizzle-kit';

// `npm run db:generate` writes SQL migrations here from src/db/schema.ts;
// migrateDatabase (src/db/index.ts) applies them at startup.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
});

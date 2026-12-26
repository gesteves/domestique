import { defineConfig } from 'vitest/config';
import { zwiftTracks } from './src/views/zwift-tracks.mjs';

export default defineConfig({
  // What the Zwift routes view gets from its build.
  plugins: [zwiftTracks()],
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/app/**', 'src/instrumentation.ts'],
    },
    testTimeout: 10000,
    // Most of the run is imports. Each file still gets its own modules and
    // globals (a VM context), but the worker processes are reused, which is
    // about five times faster than a new process per file. VM contexts leak
    // memory, so a worker over the limit is replaced.
    pool: 'vmForks',
    vmMemoryLimit: '1GB',
  },
});

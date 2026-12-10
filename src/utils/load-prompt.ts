/**
 * Load a system-prompt markdown file from `src/prompts/`. All Anthropic-backed
 * utils read their system prompts through this helper so the prompt text lives
 * as version-controlled Markdown next to the code, not as escaped string
 * constants inside TypeScript.
 *
 * The relative path (`../prompts/<filename>`) resolves in tests and tsx, in
 * the Next.js server (which maps it to `src/prompts/` under the project root;
 * `next.config.ts` adds that folder to the standalone output), and in the
 * operator scripts compiled to `dist/` (`build:scripts` copies the prompts to
 * `dist/prompts/`).
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = join(__dirname, '..', 'prompts');

export function loadPrompt(filename: string): string {
  return readFileSync(join(PROMPTS_DIR, filename), 'utf8');
}

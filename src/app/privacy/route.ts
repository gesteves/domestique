import { getApp } from '../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return getApp().privacy();
}

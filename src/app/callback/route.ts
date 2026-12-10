import { getApp } from '../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: Request): Response {
  return getApp().callback(req);
}

import { getApp } from '../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(req: Request): Promise<Response> {
  return getApp().whoopWebhook(req);
}

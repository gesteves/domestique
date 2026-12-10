import { getApp } from '../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Intervals.icu webhook receiver. */
export function POST(req: Request): Promise<Response> {
  return getApp().intervalsWebhook(req);
}

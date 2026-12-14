import { getApp } from '../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: Request): Promise<Response> {
  return getApp().strideWebhook(req);
}

export function POST(req: Request): Promise<Response> {
  return getApp().strideWebhook(req);
}

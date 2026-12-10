import { getApp } from '../../../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whoop account linking from the settings page. */
export function GET(req: Request): Promise<Response> {
  return getApp().whoopConnectCallback(req);
}

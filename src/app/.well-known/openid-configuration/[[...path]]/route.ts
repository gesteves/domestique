import { getApp } from '../../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** OpenID Connect discovery, at the root or with the issuer's /api/auth path suffix. */
export function GET(req: Request): Promise<Response> {
  return getApp().openIdConfiguration(req);
}

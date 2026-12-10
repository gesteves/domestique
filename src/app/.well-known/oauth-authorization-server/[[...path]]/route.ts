import { getApp } from '../../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Authorization server metadata (RFC 8414), at the root or with the issuer's /api/auth path suffix. */
export function GET(req: Request): Promise<Response> {
  return getApp().authorizationServerMetadata(req);
}

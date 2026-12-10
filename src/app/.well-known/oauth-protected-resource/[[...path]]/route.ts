import { getApp } from '../../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Protected resource metadata for /mcp (RFC 9728), at the root or with the /mcp path suffix. */
export function GET(req: Request): Promise<Response> {
  return getApp().protectedResourceMetadata(req);
}

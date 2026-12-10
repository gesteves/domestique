import { getApp } from '../../../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Better Auth: Intervals.icu sign-in and the MCP OAuth server. */
function handle(req: Request): Promise<Response> {
  return getApp().auth(req);
}

export { handle as GET, handle as POST };

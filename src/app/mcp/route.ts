import { getApp } from '../../http/app.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Streamable HTTP MCP endpoint; the handler dispatches on method itself. */
function handle(req: Request): Promise<Response> {
  return getApp().mcp(req);
}

export { handle as GET, handle as POST, handle as DELETE };

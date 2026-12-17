import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

interface Env { GB_DRIVER: Fetcher }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== '/mcp') return new Response('Not found', { status: 404 });
    // A remote integration should connect server-to-server, not make cross-site browser calls.
    if (request.headers.has('Origin')) return new Response('Connect from a server-side MCP client', { status: 403 });
    const authorization = request.headers.get('Authorization');
    if (!authorization || !/^Bearer gbd_[a-f0-9]{64}$/i.test(authorization)) {
      return new Response('GB Driver API key required', { status: 401, headers: { 'WWW-Authenticate': 'Bearer', 'Cache-Control':'no-store' } });
    }
    let verify: Response;
    try {
      verify = await env.GB_DRIVER.fetch('https://gb-driver.com/api/ai/mcp/verify', { headers: { Authorization: authorization } });
    } catch {
      return new Response('GB Driver authentication unavailable', { status: 503 });
    }
    if (!verify.ok) {
      const status = verify.status === 401 ? 401 : 503;
      return new Response(status === 401 ? 'Invalid or revoked API key' : 'GB Driver authentication unavailable',
        { status, headers: { 'Cache-Control':'no-store', ...(status === 401 ? { 'WWW-Authenticate':'Bearer' } : {}) } });
    }

    const verified = await verify.json().catch(() => null) as { connected?: boolean } | null;
    if (verified?.connected !== true) return new Response('GB Driver authentication unavailable', { status: 503 });

    const server = new McpServer({ name: 'GB Driver', version: '0.1.0' });
    server.registerTool('connection_status', {
      title: 'GB Driver connection status',
      description: 'Verify the GB Driver connection. This phase does not read or write shifts or earnings.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }, () => ({ content: [{ type: 'text', text: 'GB Driver authenticated. Shift and trip tools are not enabled in this phase.' }] }));
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};

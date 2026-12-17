import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

interface Env { GB_DRIVER: Fetcher }
const issuer='https://gb-driver.com';
const origin='https://gb-driver-mcp.kotamaka.workers.dev';
const metadata=origin+'/.well-known/oauth-protected-resource/mcp';
const challenge=() => new Response('Authorization required', {status:401,
  headers:{'WWW-Authenticate': `Bearer resource_metadata="${metadata}", scope="gbd:connection"`, 'Cache-Control':'no-store'}});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method==='GET' && (path==='/.well-known/oauth-protected-resource' || path==='/.well-known/oauth-protected-resource/mcp')) {
      return Response.json({resource:origin+'/mcp',authorization_servers:[issuer],scopes_supported:['gbd:connection'],bearer_methods_supported:['header']});
    }
    if (path !== '/mcp') return new Response('Not found', { status: 404 });
    // A remote integration should connect server-to-server, not make cross-site browser calls.
    if (request.headers.has('Origin')) return new Response('Connect from a server-side MCP client', { status: 403 });
    const authorization = request.headers.get('Authorization');
    if (!authorization || !/^Bearer gb[do]_[a-f0-9]{64}$/i.test(authorization)) return challenge();
    let verify: Response;
    try {
      verify = await env.GB_DRIVER.fetch('https://gb-driver.com/api/ai/mcp/verify', { headers: { Authorization: authorization } });
    } catch {
      return new Response('GB Driver authentication unavailable', { status: 503 });
    }
    if (!verify.ok) {
      if(verify.status===401)return challenge();
      const status = 503;
      return new Response('GB Driver authentication unavailable', { status, headers: { 'Cache-Control':'no-store' } });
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

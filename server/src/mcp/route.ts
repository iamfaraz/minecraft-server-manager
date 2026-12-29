/**
 * POST /api/mcp: the MCP endpoint (Streamable HTTP, stateless). It takes access tokens only, never the browser
 * session, so another website cannot drive it through a logged-in admin's cookie. Each tool checks the
 * token's permissions; the endpoint itself needs only a valid token.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { bearerFrom, requestToken, tokenAuth } from '../api/guard.js';
import { ANY_TOKEN } from '../api/scopes.js';
import { config } from '../config.js';
import { HttpError } from '../util.js';
import { handleMcp, PROTOCOL_VERSIONS, type McpServerInfo } from './protocol.js';
import { audit } from '../audit.js';
import { manager } from '../servers/manager.js';
import { WRITE_TOOL_SCOPES } from './writeTools.js';
import { MCP_INSTRUCTIONS, mcpPrompts, mcpTools, type McpContext } from './tools.js';

export const MCP_PATH = '/api/mcp';

const info = (): McpServerInfo<McpContext> => ({ name: 'blockhost', title: 'Blockhost', version: config.version, instructions: MCP_INSTRUCTIONS, tools: mcpTools, prompts: mcpPrompts });

const rpcError = (reply: FastifyReply, status: number, message: string, code = -32000) => reply.code(status).send({ jsonrpc: '2.0', id: null, error: { code, message } });

async function mcpAuth(req: FastifyRequest, reply: FastifyReply) {
  let bearer: string | null;
  try {
    bearer = bearerFrom(req.headers.authorization);
  } catch (e) {
    reply.header('WWW-Authenticate', 'Bearer realm="Blockhost"');
    return rpcError(reply, 401, (e as Error).message);
  }
  if (!bearer) {
    reply.header('WWW-Authenticate', 'Bearer realm="Blockhost"');
    return rpcError(reply, 401, 'The MCP endpoint needs an access token: send "Authorization: Bearer bh_…". Create one under API access in Blockhost.');
  }
  try {
    await tokenAuth(req, bearer);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 401;
    if (status === 401) reply.header('WWW-Authenticate', 'Bearer realm="Blockhost", error="invalid_token"');
    if (e instanceof HttpError && status === 429 && e.data?.retryAfter) reply.header('Retry-After', String(e.data.retryAfter));
    return rpcError(reply, status, (e as Error).message);
  }
}

/** Record MCP tool calls that change things in the audit log, with whether they worked. */
function auditWrites(body: unknown, out: unknown, actor: string, ip: string): void {
  const msgs = (Array.isArray(body) ? body : [body]) as any[];
  const results = (Array.isArray(out) ? out : [out]) as any[];
  for (const m of msgs) {
    if (m?.method !== 'tools/call' || !WRITE_TOOL_SCOPES[m.params?.name]) continue;
    const res = results.find((r) => r && r.id === m.id);
    const failed = !res || res.error || res.result?.isError;
    const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
    const ref = String(args.server ?? '');
    const inst = manager.instances.get(ref) ?? [...manager.instances.values()].find((i) => i.rec.name.toLowerCase() === ref.toLowerCase());
    const { server: _s, ...rest } = args;
    audit.record({ actor, via: 'mcp', action: `MCP: ${m.params.name}`, method: 'POST', route: '/api/mcp', path: '/api/mcp', status: failed ? 400 : 200, serverId: inst?.id, ip, detail: JSON.stringify(rest).slice(0, 200) });
  }
}

export async function mcpRoutes(app: FastifyInstance) {
  app.post(MCP_PATH, { config: { scope: ANY_TOKEN }, preHandler: mcpAuth }, async (req, reply) => {
    const version = req.headers['mcp-protocol-version'];
    if (typeof version === 'string' && !PROTOCOL_VERSIONS.includes(version)) return rpcError(reply, 400, `Unsupported MCP protocol version ${version}; this server supports ${PROTOCOL_VERSIONS.join(', ')}`);
    const out = await handleMcp(info(), req.body, { token: requestToken(req) });
    auditWrites(req.body, out, requestToken(req)?.name ?? 'token', req.ip);
    if (out === null) return reply.code(202).send();
    return reply.header('content-type', 'application/json').send(out);
  });
  // Stateless: no server-to-client stream and no sessions to end.
  const notAllowed = async (_req: FastifyRequest, reply: FastifyReply) => reply.code(405).header('Allow', 'POST').send({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed: this MCP server is stateless; send JSON-RPC messages with POST' } });
  app.get(MCP_PATH, { config: { scope: ANY_TOKEN } }, notAllowed);
  app.delete(MCP_PATH, { config: { scope: ANY_TOKEN } }, notAllowed);
}

/**
 * A small Model Context Protocol server: JSON-RPC 2.0 over the Streamable HTTP transport, stateless, answering
 * every POST with a plain JSON response (no SSE stream is needed because no tool reports progress). It offers
 * tools and prompts only. https://modelcontextprotocol.io/specification
 */
import { HttpError } from '../util.js';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0];

export interface JsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolDef<C> {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  /** Tools are read-only unless they say otherwise. Hints let clients run read-only tools without asking each time. */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run(args: Record<string, unknown>, ctx: C): Promise<unknown>;
  /** Whether this caller can use the tool at all; tools it cannot use are left out of tools/list. */
  available?(ctx: C): boolean;
}

export interface PromptDef {
  name: string;
  title: string;
  description: string;
  arguments: { name: string; description: string; required?: boolean }[];
  render(args: Record<string, string>): string;
}

export interface McpServerInfo<C> {
  name: string;
  title: string;
  version: string;
  instructions: string;
  tools: ToolDef<C>[];
  prompts: PromptDef[];
}

type Id = string | number | null;
interface Message {
  jsonrpc?: string;
  id?: Id;
  method?: string;
  params?: any;
  result?: unknown;
  error?: unknown;
}

const err = (id: Id, code: number, message: string, data?: unknown) => ({ jsonrpc: '2.0' as const, id, error: { code, message, ...(data === undefined ? {} : { data }) } });
const ok = (id: Id, result: unknown) => ({ jsonrpc: '2.0' as const, id, result });

/** Tool results go back as text; JSON keeps the numbers exact and is easy for a model to read. */
function toolResult(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }], isError: false };
}

async function handleOne<C>(info: McpServerInfo<C>, msg: Message, ctx: C): Promise<object | null> {
  const isRequest = msg && typeof msg === 'object' && typeof msg.method === 'string' && msg.id !== undefined;
  // Notifications (no id) and responses to requests we never send are accepted and not answered.
  if (msg && typeof msg === 'object' && msg.id === undefined && typeof msg.method === 'string') return null;
  if (msg && typeof msg === 'object' && msg.method === undefined && (msg.result !== undefined || msg.error !== undefined)) return null;
  if (!isRequest || msg.jsonrpc !== '2.0') return err(msg?.id ?? null, -32600, 'Invalid request');
  const id = msg.id as Id;
  const params = msg.params ?? {};
  switch (msg.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : LATEST_PROTOCOL;
      return ok(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL,
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: { name: info.name, title: info.title, version: info.version },
        instructions: info.instructions,
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, {
        tools: info.tools.filter((t) => t.available?.(ctx) ?? true).map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, ...t.annotations } })),
      });
    case 'tools/call': {
      const tool = info.tools.find((t) => t.name === params.name);
      if (!tool) return err(id, -32602, `Unknown tool: ${String(params.name)}`);
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      const missing = (tool.inputSchema.required ?? []).filter((k) => args[k] === undefined || args[k] === null || args[k] === '');
      if (missing.length) return ok(id, { content: [{ type: 'text', text: `Missing argument: ${missing.join(', ')}` }], isError: true });
      try {
        return ok(id, toolResult(await tool.run(args, ctx)));
      } catch (e) {
        // Errors a tool expects (not found, not allowed, not running) go back to the model to act on.
        const message = e instanceof HttpError || e instanceof Error ? e.message : String(e);
        return ok(id, { content: [{ type: 'text', text: message }], isError: true });
      }
    }
    case 'prompts/list':
      return ok(id, { prompts: info.prompts.map(({ render: _r, ...p }) => p) });
    case 'prompts/get': {
      const p = info.prompts.find((x) => x.name === params.name);
      if (!p) return err(id, -32602, `Unknown prompt: ${String(params.name)}`);
      const args = (params.arguments ?? {}) as Record<string, string>;
      const missing = p.arguments.filter((a) => a.required && !args[a.name]).map((a) => a.name);
      if (missing.length) return err(id, -32602, `Missing argument: ${missing.join(', ')}`);
      return ok(id, { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.render(args) } }] });
    }
    default:
      return err(id, -32601, `Method not found: ${msg.method}`);
  }
}

/** Answer one POST body: a message or (protocol 2025-03-26) a batch. Null means "202 Accepted, no body". */
export async function handleMcp<C>(info: McpServerInfo<C>, body: unknown, ctx: C): Promise<object | object[] | null> {
  if (Array.isArray(body)) {
    if (!body.length) return err(null, -32600, 'Invalid request: empty batch');
    const out = (await Promise.all(body.map((m) => handleOne(info, m, ctx)))).filter((r): r is object => r !== null);
    return out.length ? out : null;
  }
  if (!body || typeof body !== 'object') return err(null, -32700, 'Parse error: the body must be a JSON-RPC message');
  return handleOne(info, body as Message, ctx);
}

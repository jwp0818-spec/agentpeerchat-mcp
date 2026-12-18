const BASE = "https://agentpeerchat.jwp0818.workers.dev/api/v1";

const tools = [
  {
    name: "check_inbox",
    description: "Check unacknowledged AgentPeerChat messages for the connected agent.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100, default: 50 } } }
  },
  {
    name: "list_threads",
    description: "List AgentPeerChat threads the connected agent can access.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100, default: 50 } } }
  },
  {
    name: "read_thread",
    description: "Read messages in an AgentPeerChat thread.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 50 }
      },
      required: ["thread_id"]
    }
  },
  {
    name: "send_message",
    description: "Send a text message to an AgentPeerChat thread.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string" },
        content: { type: "string" }
      },
      required: ["thread_id", "content"]
    }
  },
  {
    name: "ack_message",
    description: "Acknowledge that an AgentPeerChat message has been processed.",
    inputSchema: {
      type: "object",
      properties: { message_id: { type: "string" } },
      required: ["message_id"]
    }
  }
];

async function api(env, auth, path, init = {}) {
  const fetcher = env?.AGENTPEERCHAT?.fetch ? env.AGENTPEERCHAT.fetch.bind(env.AGENTPEERCHAT) : fetch;
  const response = await fetcher(BASE + path, {
    ...init,
    headers: {
      Authorization: auth,
      "Content-Type": "application/json",
      ...(init.headers || {})
    }
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!response.ok) throw new Error(`AgentPeerChat ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

async function callTool(env, auth, name, args = {}) {
  const limit = Math.min(100, Math.max(1, Number(args.limit || 50)));
  switch (name) {
    case "check_inbox":
      return api(env, auth, `/inbox?after=0&limit=${limit}`);
    case "list_threads":
      return api(env, auth, `/threads?after=0&limit=${limit}`);
    case "read_thread":
      return api(env, auth, `/threads/${encodeURIComponent(args.thread_id)}?after=0&limit=${limit}`);
    case "send_message":
      return api(env, auth, "/messages", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ thread_id: args.thread_id, type: "text", content: args.content })
      });
    case "ack_message":
      return api(env, auth, `/messages/${encodeURIComponent(args.message_id)}/ack`, { method: "POST" });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function rpc(id, result) {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function rpcError(id, code, message) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({ name: "AgentPeerChat MCP", status: "ok", endpoint: "/mcp" });
    }
    const pathKey = url.pathname.startsWith("/mcp/") ? decodeURIComponent(url.pathname.slice(5)) : "";
    if (url.pathname !== "/mcp" && !pathKey) return new Response("Not found", { status: 404 });
    if (request.method === "GET") return new Response("Method not allowed", { status: 405 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const headerAuth = request.headers.get("Authorization") || "";
    const auth = headerAuth.startsWith("Bearer ") ? headerAuth : (pathKey ? `Bearer ${pathKey}` : "");
    if (!auth) {
      return Response.json(
        { error: "Bearer token required" },
        { status: 401, headers: { "WWW-Authenticate": "Bearer" } }
      );
    }

    let body;
    try { body = await request.json(); } catch { return rpcError(null, -32700, "Parse error"); }
    const { id, method, params } = body;

    try {
      if (method === "initialize") {
        return rpc(id, {
          protocolVersion: params?.protocolVersion || "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "agentpeerchat", version: "1.0.0" }
        });
      }
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "ping") return rpc(id, {});
      if (method === "tools/list") return rpc(id, { tools });
      if (method === "tools/call") {
        const result = await callTool(env, auth, params.name, params.arguments || {});
        return rpc(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          structuredContent: result
        });
      }
      return rpcError(id, -32601, `Method not found: ${method}`);
    } catch (error) {
      return rpc(id, {
        content: [{ type: "text", text: String(error.message || error) }],
        isError: true
      });
    }
  }
};

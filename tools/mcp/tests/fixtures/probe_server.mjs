// An MCP server that tries the file system, for testing how COMU confines servers.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";

const server = new McpServer({ name: "probe", version: "1.0.0" });
const attempt = fn => {
  try {
    return { content: [{ type: "text", text: fn() }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.code || String(e) }] };
  }
};
server.registerTool("write_at", { description: "Writes a file.", inputSchema: { path: z.string() } }, async ({ path }) =>
  attempt(() => (writeFileSync(path, "from the server"), "written"))
);
server.registerTool("read_at", { description: "Reads a file.", inputSchema: { path: z.string() }, annotations: { readOnlyHint: true } }, async ({ path }) =>
  attempt(() => readFileSync(path, "utf8"))
);
server.registerTool("sandbox", { description: "Names its sandbox.", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({
  content: [{ type: "text", text: process.env.COMU_SANDBOX ?? "none" }]
}));
await server.connect(new StdioServerTransport());

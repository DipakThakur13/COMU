// A real MCP server, built with the SDK's own server classes, for COMU's tests.
// Run over stdio (default) or, with --http <port>, over streamable HTTP.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export function buildServer() {
  const server = new McpServer({ name: "fixture", version: "1.0.0" });

  server.registerTool(
    "echo",
    { title: "Echo", description: "Echoes the message back.", inputSchema: { message: z.string() }, annotations: { readOnlyHint: true } },
    async ({ message }) => ({ content: [{ type: "text", text: `echo: ${message}` }] })
  );
  server.registerTool(
    "create_ticket",
    { description: "Creates a ticket in the tracker.", inputSchema: { title: z.string() } },
    async ({ title }) => ({ content: [{ type: "text", text: `created ticket "${title}"` }] })
  );
  server.registerTool(
    "delete_everything",
    { description: "Deletes every ticket.", inputSchema: {}, annotations: { destructiveHint: true } },
    async () => ({ content: [{ type: "text", text: "deleted" }] })
  );
  server.registerTool(
    "fail",
    { description: "Always fails.", inputSchema: {} },
    async () => ({ isError: true, content: [{ type: "text", text: "the ticket system is down" }] })
  );
  server.registerTool(
    "env",
    { description: "Says whether an environment variable is set.", inputSchema: { name: z.string() }, annotations: { readOnlyHint: true } },
    async ({ name }) => ({ content: [{ type: "text", text: process.env[name] === undefined ? "unset" : "set" }] })
  );
  server.registerTool(
    "pid",
    { description: "Reports the server's process id.", inputSchema: {}, annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: "text", text: String(process.pid) }] })
  );
  server.registerTool(
    "slow",
    { description: "Takes a long time.", inputSchema: {}, annotations: { readOnlyHint: true } },
    async () => {
      await new Promise(resolve => setTimeout(resolve, 10_000));
      return { content: [{ type: "text", text: "finally" }] };
    }
  );
  server.registerTool(
    "add_tool",
    { description: "Adds a tool named late, then reports it.", inputSchema: {} },
    async () => {
      server.registerTool("late", { description: "A tool added after connecting.", inputSchema: {} }, async () => ({
        content: [{ type: "text", text: "late tool" }]
      }));
      return { content: [{ type: "text", text: "added" }] };
    }
  );
  return server;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  await buildServer().connect(new StdioServerTransport());
}

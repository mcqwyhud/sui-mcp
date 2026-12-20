#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

function createServer(): McpServer {
  return new McpServer({
    name: "sui-mcp",
    version: "0.1.0"
  });
}

serveStdio(createServer);

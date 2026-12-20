package com.mcqwy.suimcp;

import io.modelcontextprotocol.json.McpJsonDefaults;
import io.modelcontextprotocol.server.McpServer;
import io.modelcontextprotocol.server.transport.StdioServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema.ServerCapabilities;

/**
 * Sui MCP process entry point.
 *
 * <p>The first runtime milestone uses STDIO so no network listener is exposed
 * before inbound HTTP authentication and session binding are implemented.</p>
 */
public final class SuiMcpApplication {

    private SuiMcpApplication() {
    }

    public static void main(String[] args) {
        var transport = new StdioServerTransportProvider(McpJsonDefaults.getMapper());

        McpServer.sync(transport)
                .serverInfo("sui-mcp", "0.1.0")
                .capabilities(ServerCapabilities.builder()
                        .tools(true)
                        .build())
                .build();
    }
}

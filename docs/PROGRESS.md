# Progress

## Repository initialization

- [x] Confirm the private repository `mcqwyhud/sui-mcp` exists.
- [x] Confirm the repository is empty and its default branch is `main`.
- [x] Decide to work directly on `main` while the repository is new.
- [x] Define the initial purpose and boundaries.
- [x] Document the OpenAPI-to-MCP architecture.
- [x] Document the Master-authoritative security model.
- [x] Document development constraints and review discipline.
- [x] Inspect Sui Master Maven configuration and confirm its Java 21 baseline.
- [x] Review the official MCP Java SDK and select the 2.2.1 release baseline.
- [x] Choose a standalone Java/Maven adapter without Spring Boot for the initial implementation.
- [x] Add the Java 21 Maven project descriptor with the official MCP Java SDK 2.2.1 BOM.
- [x] Add the initial STDIO MCP server entry point.
- [x] Add ignore rules for build output, IDE files, and local secrets.

## Runtime decisions

- Java 21, aligned with Sui Master.
- Maven project.
- Official MCP Java SDK 2.2.1 (pinned; no floating version).
- No Spring Boot/Spring AI in the initial adapter.
- Initial transport: STDIO, so the first milestone does not expose a network listener.
- Remote Streamable HTTP is a later deployment mode and requires inbound authentication, Origin/Host validation, TLS/reverse-proxy assumptions, rate limits, and session-to-principal binding before exposure.
- Keep tool logic transport-independent; consider the newer stateless protocol when client compatibility requires it.

## Current implementation status

The initial Java application entry point now starts an MCP server over STDIO with the tools capability enabled. No Master API tools are registered yet. No build, test, package, deployment, or service-start command has been run.

## Architecture decisions

- Sui MCP adapts existing Sui Master HTTP APIs; it does not duplicate business logic.
- OpenAPI is the source for operation metadata and request schemas.
- The configured AI administrator account and JWT are used for Master API calls.
- Master is the sole authority for permissions and data scope.
- Eligible business operations are broadly adapted; only non-business/authentication-lifecycle categories are excluded by default.
- High-impact operations may require explicit confirmation as an accidental-action safeguard.
- The first functional milestone targets one configured Master and common JSON APIs.
- File transfer, binary responses, streaming, and uncommon schema constructs require dedicated support and must be reported unsupported until implemented.
- Master destinations are fixed by trusted configuration; tool callers cannot supply arbitrary URLs.

## Next steps

1. Design the safe Master registry and per-Master credential configuration.
2. Implement OpenAPI loading, operation filtering, schema conversion, and capability diagnostics.
3. Implement generic JSON request execution and response/error mapping.
4. Dynamically register generated tools with the MCP server.
5. Add high-impact confirmation and OpenAPI refresh behavior.
6. Add remote Streamable HTTP transport with inbound authentication and session binding.
7. Add dedicated multipart/binary support after the JSON API path is stable.

## Validation record

- Repository metadata and empty state were checked through the connected GitHub integration.
- Documentation content is reviewed as authored.
- Build/test/package/deploy validation: not run by instruction.

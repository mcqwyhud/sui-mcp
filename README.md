# Sui MCP

Sui MCP is a lightweight Model Context Protocol (MCP) server that exposes the business capabilities of one or more Sui Master instances to AI clients.

It adapts the existing Master HTTP APIs described by OpenAPI into MCP tools. Business rules, data access, and authorization remain in Sui Master; this project provides protocol adaptation, connection management, and AI-facing tool metadata.

## Goals

- Connect AI clients to Sui Master through the standard MCP protocol.
- Discover supported business APIs from each configured Master's OpenAPI document.
- Generate stable, descriptive MCP tools from OpenAPI operations and schemas.
- Authenticate to Master using a dedicated AI administrator account and its JWT.
- Let Master remain the sole authority for permissions and data access.
- Support multiple configured Master instances without allowing arbitrary target URLs.
- Make unsupported operations and adaptation limitations visible rather than silently omitting them.

## Non-goals

- Reimplementing Sui Master business logic or maintaining a second permission system.
- Building a general-purpose AI agent, model runtime, or chat interface.
- Exposing login, logout, token-refresh, health, page-routing, static-resource, or internal operational endpoints as ordinary business tools.
- Allowing callers to choose arbitrary Master URLs at tool invocation time.
- Automatically executing destructive or otherwise high-impact actions without an appropriate confirmation policy.

## Architecture

`AI Client → MCP Server → Master Client → Sui Master HTTP API`

The MCP server loads each configured Master's OpenAPI document, filters eligible operations, resolves input schemas, creates tool definitions, executes requests against the fixed Master base URL, and maps HTTP responses and errors to MCP results.

See [Architecture](docs/ARCHITECTURE.md), [Security](docs/SECURITY.md), [Development](docs/DEVELOPMENT.md), and [Progress](docs/PROGRESS.md).

## Technology baseline

- Java 21, matching the Java baseline used by Sui Master.
- Maven for dependency and project management.
- Official MCP Java SDK, pinned to the reviewed release version in the project POM.
- No Spring Boot or Spring AI dependency in the initial server: the service is a focused protocol adapter, not another Master application.
- Start with STDIO transport for the first functional milestone; add Streamable HTTP as a separate deployment mode after authentication, Origin/Host validation, and session-binding controls are designed. Keep tool handlers independent from transport so this does not affect Master API execution.

## Current status

The repository is being initialized. The first milestone is the documented architecture and a minimal, safe JSON-API adaptation path. File transfer and uncommon schema constructs will be handled in later phases and must be reported as unsupported until implemented.

## Development constraints

- Work directly on `main` while the repository is new and has no parallel development needs.
- Do not run build, test, package, or deployment commands unless explicitly authorized.
- Keep changes small and reviewable.
- Do not commit credentials, JWTs, real Master URLs containing secrets, or production configuration.

# Architecture

## 1. Purpose and boundaries

Sui MCP is a protocol adapter between MCP-capable AI clients and Sui Master HTTP APIs. It does not own business rules, business persistence, or authorization decisions.

The intended request path is:

`AI Client → MCP Server → configured Master → existing HTTP API → Master authorization and business services`

The Master remains authoritative. MCP tool availability is not an authorization grant: a tool may be visible while a particular AI account is not permitted to execute it.

## 2. Core principles

1. **OpenAPI-driven adaptation.** Discover API operations, parameters, request bodies, and schemas from the configured Master's OpenAPI document.
2. **Master is the authorization authority.** Send the AI administrator's JWT to Master and preserve its 401/403 decisions.
3. **No duplicated business logic.** Do not reimplement User, Node, VPS, Traffic, Dashboard, Cloud Provider, or other Master business services in this repository.
4. **Broad business coverage.** Adapt eligible business operations across modules instead of maintaining a hand-written per-module tool list.
5. **Small explicit exclusions.** Exclude authentication lifecycle endpoints, page/static-resource routes, health checks, and internal operational endpoints from ordinary business tools.
6. **Safe execution.** Use only a configured Master base URL; never accept an arbitrary target URL from an MCP tool caller.
7. **Stable tool identity.** Prefer OpenAPI `operationId`; qualify tools by configured Master identity and derive a stable, normalized tool name.
8. **Visible capability limits.** Report excluded, skipped, and unsupported operations with reasons.

## 3. Main components

### MasterRegistry

Holds configured Master instances. Each entry has a stable local identifier, a fixed base URL, and a credential reference. The registry is configuration-controlled, not caller-controlled.

### CredentialProvider / AuthManager

Resolves the AI-specific administrator credential for a configured Master and obtains or supplies its JWT. Secrets must come from a protected secret source or local protected configuration. They must never appear in logs, tool descriptions, errors, or capability reports.

### OpenApiDocumentLoader

Fetches the OpenAPI document from the configured Master endpoint using the configured connection and authentication policy. It must validate the response, enforce timeouts and response-size limits, and avoid following redirects to untrusted destinations.

### OpenApiParser and SchemaResolver

Parse operations and resolve schema references. Support common JSON Schema/OpenAPI constructs in stages, including `$ref`, object properties, arrays, required fields, enums, formats, nullable values, and common composition constructs (`allOf`, `oneOf`, `anyOf`). Detect recursive references and fail safely rather than looping.

### OperationFilter

Classifies operations as eligible, excluded, skipped, or unsupported.

- **Eligible:** a business operation that the generic executor can represent safely.
- **Excluded:** deliberately outside the MCP business-tool surface, with a policy reason.
- **Skipped:** not registered due to missing or invalid metadata, such as an absent/duplicate operation identity.
- **Unsupported:** recognized but not executable by the current adapter, such as an unimplemented binary or multipart pathway.

Filtering must not become a second business permission system. Do not filter ordinary business operations merely because they are write operations or belong to a particular module.

### ToolRegistry

Builds MCP tool definitions from eligible OpenAPI operations. Tool names must be deterministic, collision-checked, and namespaced by Master identity. Descriptions should combine the OpenAPI summary, description, tags, HTTP method/path context, and concise input semantics.

The tool input schema must be built only from request inputs: path parameters, query parameters, supported headers, and request body. Response schemas describe outputs and must not be incorrectly exposed as input properties.

### HttpRequestBuilder and HttpExecutor

Construct requests from validated tool arguments. Support path, query, approved header, and JSON request-body placement. The executor must use the selected registry entry's fixed base URL, attach the corresponding Bearer token, enforce timeouts and response-size limits, and avoid forwarding credentials across origins.

### ResponseMapper

Convert successful Master responses into MCP tool results. Preserve useful structured JSON when possible. Map HTTP failures into concise, actionable tool errors without leaking tokens, stack traces, internal host details, or sensitive response fields.

### RiskConfirmation

Apply an explicit confirmation policy to high-impact operations such as deleting users or VPS instances, changing administrator privileges, or restarting services. Confirmation is a safeguard against accidental execution, not a replacement for Master authorization.

A confirmation record should be bound to the configured Master, operation identity, and a canonical digest of the validated arguments. It must expire and must not be reusable with changed arguments.

### CapabilityReport

Expose an administrative diagnostic view of discovered operations and their state: registered, excluded, skipped, or unsupported, including a human-readable reason. Do not include credentials or sensitive runtime values.

## 4. OpenAPI discovery and tool generation

1. Load the OpenAPI document for a configured Master.
2. Validate document structure and supported OpenAPI version.
3. Enumerate HTTP operations.
4. Resolve operation identity and metadata.
5. Apply the small non-business exclusion policy.
6. Resolve input schemas and determine whether the executor supports the operation.
7. Generate a stable Master-qualified tool name and description.
8. Validate name uniqueness and JSON Schema correctness.
9. Publish a new tool snapshot atomically.

Use `operationId` as the primary operation identity. Missing or duplicate operation IDs must be diagnosed; do not silently generate unstable identities from ordering. A path-and-method fallback may be considered only as an explicit, deterministic compatibility policy.

## 5. Request and response support

### Initial implementation target

The first executable milestone should support common JSON business APIs:

- Path parameters
- Query parameters
- JSON request bodies
- Required/optional fields
- Primitive and nested object properties
- Arrays and enums
- Bearer JWT authentication
- JSON success and error responses

### Staged support

Multipart uploads, binary downloads/previews, streaming responses, and complex polymorphic schemas need dedicated handling. Do not route them through a generic JSON executor or pretend they are supported. Mark them unsupported until a correct adapter exists.

## 6. Error mapping

At minimum, distinguish:

- `401`: authentication failed or token expired
- `403`: Master denied the operation for this account
- `400` / `422`: invalid request or validation failure
- `404`: resource or endpoint not found
- `409`: state conflict
- `429`: rate limited
- `5xx`: Master or upstream service failure
- Network timeout/unreachable: connection failure

Return enough context for an AI client to correct inputs or explain the denial. Never convert a 401/403 into success, retry with a more privileged account, or infer permissions locally.

## 7. Cache and refresh

Cache the last known valid OpenAPI snapshot per Master, keyed by a content hash or validator such as ETag when available. Refresh should build and validate a complete replacement before atomically publishing it. If refresh fails, retain the last known valid snapshot and report the refresh failure.

Tool identity should remain stable across document refreshes unless the underlying operation identity or configured Master identity changes.

## 8. Multiple Masters

A Master entry is selected through a server-controlled identifier or an unambiguous tool namespace. The MCP caller must not provide a URL, host, scheme, or arbitrary path prefix to redirect requests.

Each Master has its own base URL, credential reference, OpenAPI snapshot, and tool namespace. Credentials must never be shared across Master entries implicitly.

## 9. Runtime and protocol baseline

- **Java 21**: align with the Java baseline already used by Sui Master while retaining a supported LTS runtime.
- **Maven**: use a conventional Maven project so the build remains familiar to the existing Java ecosystem.
- **Official MCP Java SDK**: use the upstream SDK rather than implementing MCP wire protocol, tool listing, or transport behavior ourselves. Pin a reviewed stable release and manage SDK artifacts consistently through its BOM where appropriate.
- **No Spring Boot in the initial server**: the MCP adapter is a small standalone service. Avoid inheriting the Master web application stack or adding Spring AI solely to expose MCP. Add a framework only if a concrete operational requirement justifies it.
- **Initial transport**: start with STDIO for the first functional milestone. It is process-based and avoids exposing a network listener before the server-side authentication boundary is implemented.
- **Remote transport**: add Streamable HTTP as a separate deployment mode after defining inbound client authentication, Origin/Host validation, TLS/reverse-proxy assumptions, rate limits, and session-to-principal binding. The SDK transport does not itself authenticate callers; session IDs must not be treated as credentials.
- **Protocol compatibility**: initially target the established session-based MCP protocol. Keep business tool handlers and Master HTTP execution independent from transport. The SDK also provides a newer stateless protocol implementation; add it when target clients require it.
- **SDK version review**: at initialization, the official Java SDK release 2.2.1 is available and supports Java 17+; use the exact pinned version in the POM and revisit it through deliberate dependency updates rather than floating versions.

## 10. Initial delivery milestones

1. Documentation and repository conventions.
2. Runtime skeleton and MCP server transport.
3. Master registry and secure credential configuration.
4. OpenAPI loading, parsing, filtering, and capability report.
5. Tool generation and generic JSON HTTP execution.
6. Error mapping, refresh behavior, and high-risk confirmation.
7. Dedicated file/binary support and broader schema compatibility.

The first functional milestone should prioritize one configured Master and a complete JSON API path over STDIO before expanding to remote transport and multiple-Master operational features.

# Development Guide

## 1. Repository workflow

The repository is new and currently uses `main` directly. Keep commits focused and reviewable. Create additional branches when parallel work, release stabilization, or review isolation makes them useful.

Do not run build, test, package, deployment, or service-start commands unless the user explicitly authorizes them. Static source inspection and documentation review are allowed.

## 2. Architecture boundaries

- This repository is an MCP adapter, not a replacement for Sui Master.
- Master HTTP APIs and their existing services remain the business implementation.
- Master remains the only authorization authority.
- OpenAPI is the source of API operation and schema metadata.
- MCP tool generation should be generic and data-driven, not duplicated by business module.

## 3. API adaptation rules

- Prefer stable OpenAPI `operationId` values for operation identity.
- Generate deterministic, Master-qualified tool names and detect collisions.
- Generate input schemas only from path/query/header/requestBody inputs.
- Do not expose response fields as input arguments.
- Do not register authentication lifecycle, health, page/static-resource, or internal operational endpoints as ordinary business tools.
- Do not exclude ordinary business endpoints merely because they are write operations.
- Keep unsupported operations visible in capability diagnostics.
- Do not claim support for multipart, binary, streaming, or complex schema cases until the corresponding executor exists.

## 4. HTTP execution rules

- Select Master only from the configured registry.
- Never accept arbitrary destination URLs from tool arguments.
- Attach the correct per-Master Bearer token.
- Protect Authorization and transport headers from caller override.
- Apply timeouts and request/response size limits.
- Map HTTP errors faithfully, especially 401 and 403.
- Avoid logging credentials or sensitive payloads.

## 5. Frontend coordination

This repository currently has no Vue frontend. If a future change modifies Master API contracts, DTOs, permissions, or response structures, inspect the corresponding Vue pages, API wrappers, stores, and permission directives in the `sui-master` repository. Record whether a frontend adjustment is required. Changes confined to this MCP repository or its documentation do not themselves require Vue changes.

## 6. Change discipline

For each meaningful change:
1. Inspect the existing repository state and relevant source.
2. Make the smallest coherent change.
3. Review the changed files and their interaction with the architecture.
4. Record decisions, limitations, and next steps in `docs/PROGRESS.md`.
5. Do not claim a build or test passed if it was not run.

## 7. Configuration and secrets

Commit only safe examples with placeholders. Keep actual Master addresses, account credentials, JWTs, and deployment secrets out of version control. Document required configuration without embedding real values.

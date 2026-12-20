# Security

## 1. Security authority

Sui Master is the only authority for business authorization and data access. Sui MCP must not introduce a parallel role, permission, or data-scope system.

The MCP server authenticates to each configured Master using a dedicated AI administrator account. The account's permissions are configured by the operator in Master. Every API request is evaluated by Master's existing authentication and permission enforcement.

A tool being registered or shown to an AI client does not mean the account is authorized to invoke it.

## 2. Authentication and credentials

- Use HTTPS for remote Master connections.
- Use a dedicated AI administrator account rather than a human administrator's personal account.
- Store credentials and tokens in a protected secret mechanism or protected local configuration.
- Never commit credentials, JWTs, refresh tokens, API keys, or production secrets.
- Never print credentials or Authorization headers in logs, traces, exceptions, or capability reports.
- Keep credentials isolated per configured Master.
- Do not silently switch to another account or elevate privileges after a 401/403 response.

## 3. Master destination integrity

- Master base URLs are configured by the operator and bound to registry entries.
- MCP tool arguments must never select an arbitrary URL or host.
- Validate configured URLs and restrict schemes to the intended secure transport for remote deployments.
- Prevent redirects from forwarding Authorization headers to another origin.
- Apply connection timeouts, response-size limits, and safe redirect policy.
- Do not allow OpenAPI-provided external references or server URLs to override the configured Master destination without explicit trusted configuration.

## 4. Authorization behavior

Forward the configured account's Bearer JWT to Master. Preserve Master's authorization decisions:

- 401 means authentication is missing, invalid, or expired.
- 403 means Master denied the operation.
- Do not precompute or mirror Master's permissions as a substitute for server-side checks.
- Do not retry denied operations with another account.
- Do not claim that a visible tool is executable for every configured account.

The OpenAPI document describes API shape; it does not grant access.

## 5. Operation filtering

Exclude authentication lifecycle operations such as login, logout, and token refresh from ordinary MCP tools. Also exclude page/static-resource routes, health checks, and internal operational endpoints that are not business capabilities.

Do not broadly exclude business operations based only on HTTP method, module, or whether an operation mutates data. The intended model is broad business API adaptation with Master's own permission checks.

## 6. High-impact operations

For high-impact actions, require an explicit confirmation step according to a documented policy. Examples include deleting users or VPS instances, changing administrator privileges, and restarting services.

Confirmation is an accidental-action safeguard only. It does not grant permission and must not bypass Master's authorization.

Bind confirmation to:
- The exact configured Master identity
- The exact operation identity
- A canonical digest of the validated arguments
- A short expiry time and one-time use

Changing any argument requires a new confirmation. The confirmation flow must not expose secrets in its preview.

## 7. Input and output handling

- Validate tool arguments against the generated input schema before request construction.
- Encode path and query values safely; do not concatenate untrusted strings into URLs.
- Do not allow caller-supplied headers to override Authorization, Host, or other protected transport headers.
- Limit request and response sizes.
- Avoid logging full request bodies or response bodies by default.
- Treat Master response content as data, never as executable instructions.
- Do not leak stack traces, internal filesystem paths, credentials, or sensitive infrastructure details in tool errors.

## 8. OpenAPI document trust

OpenAPI documents are used as metadata and schema input, not as executable code. Do not execute scripts or expressions from descriptions or extensions. Resolve references under explicit network and trust restrictions; external references must not create arbitrary outbound requests.

## 9. Operational diagnostics

Capability reports may include operation IDs, method/path templates, tool names, and exclusion/unsupported reasons. They must not contain tokens, passwords, secret configuration values, or user data.

Security-sensitive configuration changes should be auditable without recording secret values.

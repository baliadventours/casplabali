---
name: security-hardening
description: >-
  Application security hardening playbook inspired by awesome-claude-code-toolkit,
  agentic-awesome-skills, and OWASP Top 10. Enforces secrets isolation, strict
  Firebase/Express auth boundaries, SSRF/path-traversal protection, XSS/HTML
  sanitization, safe upload validation, and least-privilege rules across client
  and server code.
---

# Security Hardening Skill

Use this skill whenever adding or modifying backend routes (`server.ts`, `api/`, `worker/`), authentication, Firestore rules (`firestore.rules`), file uploads, external URL proxies, or rich HTML/JSON rendering.

## Core Security Checklist

1. **Secrets & Credential Boundaries**
   - Keep all private keys, SMTP/API tokens, and admin secrets in server-side `process.env` with empty placeholders in `.env.example`.
   - Never expose private keys via `VITE_*` variables or client bundles, and never log credentials or stack traces in HTTP responses.

2. **Authentication, Authorization & Least Privilege**
   - Every `/api/admin/*` route must verify a signed Bearer token via `verifyAdmin(idToken)` before reading diagnostics or performing mutations.
   - Enforce role separation in `firestore.rules` (default deny, strict RBAC helpers, immutable audit/journal collections, and non-escalatable user roles).

3. **Path Traversal & File Confinement**
   - Validate file/document IDs against a strict allowlist (`/^[a-zA-Z0-9_-]{1,128}$/`).
   - Resolve filesystem paths with `path.resolve(baseDir, id)` and verify `resolved.startsWith(baseDir + path.sep)` before reading or writing disk.

4. **SSRF & Outbound Request Protection**
   - For any proxy endpoint fetching user-supplied URLs (e.g. `/api/image-proxy`):
     - Allow only `http:` and `https:` protocols.
     - Block loopback (`localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`), private RFC1918 ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local / cloud metadata (`169.254.0.0/16`, `metadata.google.internal`, `*.internal`), and private IPv6 (`fc00::/7`, `fe80::/10`).
     - Cap response size and verify expected `Content-Type` (e.g. `image/*`).

5. **XSS, Rich HTML & SSR JSON Safety**
   - Never render untrusted HTML without sanitizing (`sanitizeRichHtml` in `src/lib/security.ts`): strip `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, inline `on*` handlers, and `javascript:`/`vbscript:`/`data:text/html` URIs.
   - Escape `<`, `>`, `&`, `\u2028`, and `\u2029` via `escapeJsonForHtmlScript` whenever embedding JSON into SSR `<script type="application/json">` tags.

6. **Uploads & HTTP Security Headers**
   - Restrict file uploads to safe image MIME types (`image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif`) — reject `text/html` and unsanitized `image/svg+xml`.
   - Disable `x-powered-by` and attach `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and restrictive `Permissions-Policy` headers without breaking iframe previews.

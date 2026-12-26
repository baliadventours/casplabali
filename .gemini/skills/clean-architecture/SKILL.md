---
name: clean-architecture
description: >-
  Clean Architecture, SOLID boundaries, and lean module hygiene playbook inspired
  by clean-architecture-skills and awesome-claude-code-toolkit. Enforces inward
  dependency direction, acyclic module structure, thin UI components, pure
  domain helpers, and continuous dead-code removal.
---

# Clean Architecture Skill

Use this skill when designing new modules, refactoring large files, auditing dependencies, or removing unused components and legacy adapters.

## Architectural Layers & Dependency Rule

Dependencies must point **inward** toward pure domain rules — never create circular imports between UI components, context providers, and helpers:

1. **Domain & Pure Core (`src/types.ts`, `src/lib/*Engine.ts`, `src/lib/security.ts`, `src/lib/rbac.ts`)**
   - Pure TypeScript types, pricing/commission/entitlement calculators, RBAC predicates, and security sanitizers.
   - Zero React/DOM imports; deterministic and easy to test.
2. **Application & Data Adapters (`src/lib/*Context.tsx`, `src/plugins/PluginContext.tsx`, `src/components/Admin/nfcHubHelpers.ts`)**
   - Orchestrates Firestore/API state, slot allocation, ledger sync, and caching.
   - Leaf helpers must not import back from context providers (keep imports strictly acyclic).
3. **Infrastructure & Server (`server.ts`, `src/services/`, `worker/`)**
   - Express routes, email/WhatsApp handlers, PDF generators, and database adapters.
   - Keep external transport, input validation, and auth guards at the boundary.
4. **Presentation / UI (`src/pages/`, `src/components/`)**
   - Thin, focused React views using progressive disclosure, consistent design tokens, and domain helpers rather than duplicating business logic inline.

## Codebase Hygiene & Refactoring Rules

- **Verify Reachability Before Deleting**: Trace imports from entry points (`src/main.tsx`, `server.ts`, `vite.config.ts`, `package.json`) before removing any file or package so live routes and build targets never break.
- **One Canonical Module Per Feature**: When a unified module replaces legacy views (e.g. `UnifiedCounterStation` replacing legacy POS/Top-Up/Redeem tabs), delete the orphaned files immediately so the bundle and repository stay light.
- **Remove Unused Backend Adapters**: Keep only active backend adapters (Firebase Firestore + optional Cloudflare D1 build path); remove orphaned third-party backend remnants (e.g. unused Convex/Supabase folders) and unused npm dependencies.
- **No Circular Imports & Type-Safe Contracts**: Run `npm run build` and `tsc --noEmit` after every cleanup or refactor to guarantee zero broken references.

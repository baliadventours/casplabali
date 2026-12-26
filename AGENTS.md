## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.

## ui-ux-pro-max

This project has the **UI/UX Pro Max** design intelligence skill installed at `.agents/skills/ui-ux-pro-max/` (and `.gemini/skills/ui-ux-pro-max/`, `.claude/skills/ui-ux-pro-max/`) with the project's persisted design system at `design-system/caspla-bali-ops/MASTER.md`.

Rules:
- For any UI/UX design, layout, component, styling, or usability task, consult `design-system/caspla-bali-ops/MASTER.md` and `.agents/skills/ui-ux-pro-max/SKILL.md`.
- Run `python3 .agents/skills/ui-ux-pro-max/scripts/search.py "<query>" --domain <domain>` (or `--stack react` / `--stack html-tailwind`) for targeted UX, layout, accessibility, chart, or component guidance.
- Maintain a single unified font family (`DM Sans`) with weights 400/500/600/700 and `tabular-nums`, zero horizontal scrolling on data tables, and progressive disclosure (simple list views with full details in the Details drawer).

## security-hardening

This project has the **Security Hardening** skill installed at `.agents/skills/security-hardening/` (and `.gemini/skills/security-hardening/`, `.claude/skills/security-hardening/`).

Rules:
- Consult `.agents/skills/security-hardening/SKILL.md` whenever modifying backend routes (`server.ts`, `api/`, `worker/`), auth, `firestore.rules`, file uploads, URL proxies, or rich HTML/JSON rendering.
- Keep private keys on the server, enforce `verifyAdmin` on `/api/admin/*`, validate file IDs and `path.sep` confinement, block SSRF on proxies, and use `src/lib/security.ts` (`sanitizeRichHtml`, `escapeJsonForHtmlScript`, `isSafeExternalHttpUrl`, `isSafeStorageId`).

## clean-architecture

This project has the **Clean Architecture** skill installed at `.agents/skills/clean-architecture/` (and `.gemini/skills/clean-architecture/`, `.claude/skills/clean-architecture/`).

Rules:
- Consult `.agents/skills/clean-architecture/SKILL.md` when refactoring, adding modules, or cleaning dead code.
- Keep dependencies flowing inward (Domain/Pure Core → Application/Adapters → Infrastructure → Presentation/UI) with zero circular imports and zero orphaned legacy components or unused backend adapters.



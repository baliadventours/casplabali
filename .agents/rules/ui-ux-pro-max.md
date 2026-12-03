---
trigger: always_on
description: Use the installed UI/UX Pro Max design intelligence skill (.agents/skills/ui-ux-pro-max) when designing, building, reviewing, or refining UI/UX components and pages.
---

## ui-ux-pro-max

This project includes the **UI/UX Pro Max** design intelligence skill at `.agents/skills/ui-ux-pro-max/` (also mirrored in `.gemini/skills/ui-ux-pro-max/` and `.claude/skills/ui-ux-pro-max/`) and persisted master design tokens at `design-system/caspla-bali-ops/MASTER.md`.

Rules:
- When designing, building, reviewing, or refactoring UI/UX pages or components, read `design-system/caspla-bali-ops/MASTER.md` and `.agents/skills/ui-ux-pro-max/SKILL.md`.
- Query the local UI/UX intelligence database when needed using:
  `python3 .agents/skills/ui-ux-pro-max/scripts/search.py "<query>" --domain <ux|style|color|typography|chart|icons|react>` or `--stack react` / `--stack html-tailwind`.
- Follow the core UI/UX Pro Max priorities:
  1. **Accessibility & Contrast**: Minimum 4.5:1 text contrast, visible focus states, accessible labels.
  2. **Layout & Responsive**: Zero horizontal scroll on tables/lists (`w-full`), clean spacing hierarchy, no overlapping controls.
  3. **Unified Typography**: Single font family (`DM Sans`) across the entire system with clear weight hierarchy (`400`, `500`, `600`, `700`) and `tabular-nums` for numeric/financial data.
  4. **Progressive Disclosure**: Keep primary list views simple and scannable; surface full details and secondary actions inside clean slide-over drawers or modals.

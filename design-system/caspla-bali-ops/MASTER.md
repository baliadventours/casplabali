# Design System Master File

> **LOGIC:** When building a specific page, first check `design-system/pages/[page-name].md`.
> If that file exists, its rules **override** this Master file.
> If not, strictly follow the rules below.

---

**Project:** Caspla Bali Ops
**Generated:** 2026-11-18 09:44:41
**Category:** Financial Dashboard
**Design Dials:** Variance 3/10 (Centered / Minimal) | Motion 3/10 (Subtle) | Density 8/10 (Dense / Dashboard)

---

## Global Rules

### Color Palette (Light & Dark Mode Tokens)

| Role | Light Hex | Dark Hex | CSS Variable | Tailwind Token |
|------|-----------|----------|--------------|----------------|
| Primary / Brand (Lagoon Teal) | `#0F766E` | `#14B8A6` | `--primary-color` | `--color-primary` |
| Primary Hover (Deep Lagoon) | `#115E59` | `#0D9488` | `--primary-hover` | `--color-primary-hover` |
| Brand Highlight (Amber Alert) | `#D97706` | `#F59E0B` | `--brand-amber` | `--color-brand-amber` |
| Brand Soft Tint | `#F0FDFA` | `#0F2928` | `--brand-soft` | `--color-brand-soft` |
| Brand Soft Border | `#99F6E4` | `#134E4A` | `--brand-border` | `--color-brand-border` |
| Secondary | `#0F172A` | `#F8FAFC` | `--secondary-color` | `--color-secondary` |
| Background Canvas | `#F8FAFC` | `#090D16` | `--bg-canvas` | `--color-background` |
| Surface | `#F1F5F9` | `#0F172A` | `--bg-surface` | `--color-surface` |
| Card | `#FFFFFF` | `#0F172A` | `--bg-card` | `--color-card` |
| Foreground | `#0F172A` | `#F8FAFC` | `--text-primary` | `--color-foreground` |
| Muted Surface | `#F1F5F9` | `#1E293B` | `--bg-muted` | `--color-muted` |
| Muted Foreground | `#64748B` | `#94A3B8` | `--text-muted` | `--color-muted-foreground` |
| Border Subtle (Whisper Hairline) | `#E2E8F0` | `#1E293B` | `--border-subtle` | `--color-border` |
| Border Strong | `#CBD5E1` | `#334155` | `--border-strong` | `--color-border-strong` |
| Destructive | `#E11D48` | `#F43F5E` | `--destructive-color` | `--color-destructive` |
| Success | `#059669` | `#10B981` | `--success-color` | `--color-success` |
| Warning | `#DC2626` | `#F87171` | `--warning-color` | `--color-warning` |
| Focus Ring | `#0F766E` | `#14B8A6` | `--focus-ring` | `outline-2` |

**Color Notes:** Refined Coastal Lagoon Teal (`#0F766E` primary, `#F0FDFA` soft surface, `#99F6E4` crisp accent border) paired with high-contrast Slate Ink (`#0F172A`) on `#F8FAFC` / `#FFFFFF` hairline-bordered surfaces. Red (`#DC2626` / `bg-red-50` / `text-red-700`) is used consistently for all warnings and attention alerts, and Emerald (`#059669`) for verified/ready states.

### Typography (Unified Single Font System)

- **Unified Font Family:** `Google Sans` (used across all headings, body text, buttons, inputs, and numeric tables)
- **Active Weights:** `400` (Regular), `500` (Medium), `600` (SemiBold), `700` (Bold)
- **Numeric Discipline:** `font-variant-numeric: tabular-nums` on all prices, IDs, dates, and financial tables
- **KPI Card Hierarchy:** `11px` uppercase `tracking-wider` micro-label (`#64748B`), `20px–24px` bold accent numeral (`#0F172A` / `#0F766E`) with crisp contrast, and `12px` quiet comparison caption (`#64748B`).

### Spacing & Radius Variables

| Token | Value | Usage |
|-------|-------|-------|
| `--space-unit` | `4px` / `0.25rem` | Base 4px grid unit |
| `--radius-xs` | `6px` / `0.375rem` | Compact badges, status tags |
| `--radius-sm` | `8px` / `0.5rem` | Table actions, compact controls |
| `--radius-md` | `10px` / `0.625rem` | Buttons, inputs |
| `--radius-lg` | `12px` / `0.75rem` | Active navigation pills, segmented tabs |
| `--radius-xl` | `14px` / `0.875rem` | Sub-panels, dropdowns |
| `--radius-2xl` | `16px` / `1rem` | Primary cards, KPI cards, analytics containers, modals |

### Shadow Depths

| Level | Value | Usage |
|-------|-------|-------|
| `--shadow-xs` | `0 1px 2px 0 rgb(15 23 42 / 0.03)` | Subtle hairline card lift |
| `--shadow-sm` | `0 2px 6px -1px rgb(15 23 42 / 0.04)` | Elevated cards, popovers |
| `--shadow-md` | `0 6px 16px -3px rgb(15 23 42 / 0.06)` | Modals, floating drawers |

---

## Component Specs

### Buttons

```css
/* Primary Brand Button */
.btn-primary {
  background: var(--primary-color);
  color: #FFFFFF;
  padding: 10px 20px;
  border-radius: var(--radius-md);
  font-weight: 600;
  transition: background-color 200ms var(--ease-swiss), color 200ms var(--ease-swiss);
  cursor: pointer;
}
.btn-primary:hover {
  background: var(--primary-hover);
}

/* Secondary Button */
.btn-secondary {
  background: var(--bg-canvas);
  color: var(--text-primary);
  border: 1px solid var(--border-subtle);
  padding: 10px 20px;
  border-radius: var(--radius-md);
  font-weight: 500;
  transition: border-color 200ms var(--ease-swiss), background-color 200ms var(--ease-swiss);
  cursor: pointer;
}
```

### Cards

```css
.card {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  padding: 20px;
  box-shadow: var(--shadow-xs);
  transition: border-color 200ms var(--ease-swiss), box-shadow 200ms var(--ease-swiss);
}
```

### Inputs

```css
.input {
  padding: 10px 14px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  font-size: 14px;
  color: var(--text-primary);
  background: var(--bg-canvas);
  transition: border-color 150ms var(--ease-swiss);
}

.input:focus-visible {
  border-color: var(--text-primary);
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}
```

### Modals

```css
.modal-overlay {
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(2px);
}

.modal {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-xl);
  padding: 24px;
  box-shadow: var(--shadow-md);
}
```

---

## Style Guidelines

**Style:** Minimalism & Swiss Style

**Keywords:** Clean, simple, spacious, functional, white space, high contrast, geometric, sans-serif, grid-based, essential

**Best For:** Enterprise apps, dashboards, documentation sites, SaaS platforms, professional tools

**Key Effects:** Subtle hover (200-250ms), smooth transitions, sharp shadows if any, clear type hierarchy, fast loading

### Page Pattern

**Pattern Name:** Enterprise Gateway

- **Conversion Strategy:** Path selection (I am a...). Mega menu navigation. Trust signals prominent. Provide pause/stop for video and rotating logos; stop on focus and reduced motion. Logo carousel controls must be keyboard operable; pause moving media offscreen/hidden and render a static final state under reduced motion.
- **CTA Placement:** Contact Sales (Primary) + Login (Secondary)
- **Section Order:** Hero (Video/Mission) > Solutions by Industry > Solutions by Role > Client Logos > Contact Sales

---

## Motion

**Scroll Reveal** (Subtle) — Trigger: scroll (viewport enter) | Duration: 300-400ms | Easing: `power1.out`

```js
gsap.from(el, { opacity: 0, y: 12, duration: 0.35, ease: 'power1.out', scrollTrigger: { trigger: el, start: 'top 90%', toggleActions: 'play none none reverse' } });
```

**Framework notes:** Requires the ScrollTrigger plugin registered once via gsap.registerPlugin(ScrollTrigger); Use matchMedia('(prefers-reduced-motion: reduce)') to skip non-essential motion and render the final state immediately

- ✅ Keep the y offset small (8-16px) so it reads as a fade, not a slide
- ❌ Don't reveal below-the-fold content needed for SEO/crawlers as invisible-by-default without a no-JS fallback
- ⚡ toggleActions 'play none none reverse' avoids re-triggering on every scroll direction change

---

## Anti-Patterns (Do NOT Use)

- ❌ Light mode default
- ❌ Slow rendering

### Additional Forbidden Patterns

- ❌ **Emojis as icons** — Use SVG icons (Heroicons, Lucide, Simple Icons)
- ❌ **Missing cursor:pointer** — All clickable elements must have cursor:pointer
- ❌ **Layout-shifting hovers** — Avoid scale transforms that shift layout
- ❌ **Low contrast text** — Maintain 4.5:1 minimum contrast ratio
- ❌ **Instant state changes** — Always use transitions (150-300ms)
- ❌ **Invisible focus states** — Focus states must be visible for a11y

---

## Pre-Delivery Checklist

Before delivering any UI code, verify:

- [ ] No emojis used as icons (use SVG instead)
- [ ] All icons from consistent icon set (Heroicons/Lucide)
- [ ] `cursor-pointer` on all clickable elements
- [ ] Hover states with smooth transitions (150-300ms)
- [ ] Light mode: text contrast 4.5:1 minimum
- [ ] Focus states visible for keyboard navigation
- [ ] `prefers-reduced-motion` respected
- [ ] Responsive: 375px, 768px, 1024px, 1440px
- [ ] No content hidden behind fixed navbars
- [ ] No horizontal scroll on mobile

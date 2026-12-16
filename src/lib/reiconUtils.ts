export interface SafeSvgNode {
  tag: 'g' | 'path' | 'circle' | 'rect' | 'line' | 'polyline' | 'polygon' | 'ellipse';
  attrs: Record<string, string>;
  children: SafeSvgNode[];
}

export interface ParsedSafeSvg {
  viewBox: string;
  nodes: SafeSvgNode[];
  rootFill?: string;
  rootStroke?: string;
  rootStrokeWidth?: string;
}

const ALLOWED_TAGS = new Set([
  'g',
  'path',
  'circle',
  'rect',
  'line',
  'polyline',
  'polygon',
  'ellipse',
]);

const ALLOWED_ATTRS = new Set([
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'width',
  'height',
  'points',
  'fill',
  'fill-rule',
  'clip-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'stroke-dasharray',
  'opacity',
  'transform',
]);

function normalizeColorAttr(val: string): string {
  const trimmed = val.trim();
  if (!trimmed || trimmed === 'none' || trimmed === 'currentColor') return trimmed;
  // Convert Reicon dark-theme default preview colors (#e4e4e7 / #ffffff) to currentColor so icon inherits UI text color
  if (/^#e4e4e7$/i.test(trimmed) || /^#fff(fff)?$/i.test(trimmed)) {
    return 'currentColor';
  }
  return trimmed;
}

function walkSvgElement(el: Element): SafeSvgNode[] {
  const results: SafeSvgNode[] = [];
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i];
    const tag = child.tagName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) continue;

    const attrs: Record<string, string> = {};
    for (let j = 0; j < child.attributes.length; j++) {
      const attr = child.attributes[j];
      const name = attr.name.toLowerCase();
      if (!ALLOWED_ATTRS.has(name)) continue;
      // Convert kebab-case SVG attributes into React camelCase props
      const reactKey = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      let value = attr.value;
      if (name === 'stroke' || name === 'fill') {
        value = normalizeColorAttr(value);
      }
      attrs[reactKey] = value;
    }

    const children = walkSvgElement(child);
    results.push({
      tag: tag as SafeSvgNode['tag'],
      attrs,
      children,
    });
  }
  return results;
}

/**
 * Safely parses raw SVG markup using DOMParser('image/svg+xml') and an explicit element/attribute allowlist.
 * Never executes scripts or uses dangerouslySetInnerHTML.
 */
export function parseSvgToSafeNodes(svgMarkup?: string | null): ParsedSafeSvg | null {
  if (!svgMarkup || typeof svgMarkup !== 'string') return null;
  const trimmed = svgMarkup.trim();
  if (!trimmed.toLowerCase().includes('<svg')) return null;

  if (typeof DOMParser === 'undefined') return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, 'image/svg+xml');
    const parseError = doc.querySelector('parsererror');
    if (parseError) return null;
    const svgEl = doc.querySelector('svg');
    if (!svgEl) return null;

    const viewBox = svgEl.getAttribute('viewBox') || '0 0 24 24';
    const rootFill = svgEl.getAttribute('fill') || undefined;
    const rootStroke = svgEl.getAttribute('stroke') || undefined;
    const rootStrokeWidth = svgEl.getAttribute('stroke-width') || undefined;
    const nodes = walkSvgElement(svgEl);
    if (nodes.length === 0) return null;

    return {
      viewBox,
      nodes,
      rootFill: rootFill ? normalizeColorAttr(rootFill) : undefined,
      rootStroke: rootStroke ? normalizeColorAttr(rootStroke) : undefined,
      rootStrokeWidth,
    };
  } catch {
    return null;
  }
}

export function sanitizeSvgString(svgMarkup: string): string | null {
  const parsed = parseSvgToSafeNodes(svgMarkup);
  if (!parsed) return null;

  const serializeNode = (n: SafeSvgNode): string => {
    const attrStr = Object.entries(n.attrs)
      .map(([k, v]) => {
        const kebab = k.replace(/([A-Z])/g, (m) => `-${m.toLowerCase()}`);
        const escaped = String(v).replace(/"/g, '&quot;');
        return `${kebab}="${escaped}"`;
      })
      .join(' ');
    const open = attrStr ? `<${n.tag} ${attrStr}` : `<${n.tag}`;
    if (n.children.length === 0) return `${open}/>`;
    return `${open}>${n.children.map(serializeNode).join('')}</${n.tag}>`;
  };

  const rootAttrs = [
    'xmlns="http://www.w3.org/2000/svg"',
    `viewBox="${parsed.viewBox}"`,
    parsed.rootFill ? `fill="${parsed.rootFill}"` : 'fill="none"',
    parsed.rootStroke ? `stroke="${parsed.rootStroke}"` : '',
    parsed.rootStrokeWidth ? `stroke-width="${parsed.rootStrokeWidth}"` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return `<svg ${rootAttrs}>${parsed.nodes.map(serializeNode).join('')}</svg>`;
}

const PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

export function isSafePngDataUrl(val?: string | null): boolean {
  if (!val || typeof val !== 'string') return false;
  return PNG_DATA_URL_RE.test(val.trim());
}

export async function readAndSanitizeSvgFile(file: File): Promise<string> {
  if (file.size > 512 * 1024) {
    throw new Error('SVG file is too large (max 512 KB).');
  }
  const text = await file.text();
  const sanitized = sanitizeSvgString(text);
  if (!sanitized) {
    throw new Error('Could not parse SVG shapes. Please upload a valid .svg icon.');
  }
  return sanitized;
}

function drawResizedPng(img: HTMLImageElement, maxSide: number): string {
  const scale = Math.min(1, maxSide / Math.max(img.width || maxSide, img.height || maxSide));
  const width = Math.max(1, Math.round((img.width || maxSide) * scale));
  const height = Math.max(1, Math.round((img.height || maxSide) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas is unavailable for PNG processing.');
  }
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/png');
}

export async function convertPngFileToIconDataUrl(file: File): Promise<string> {
  if (file.size > 3 * 1024 * 1024) {
    throw new Error('PNG file is too large (max 3 MB).');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid PNG image file.'));
      el.src = objectUrl;
    });

    let dataUrl = drawResizedPng(img, 96);
    if (dataUrl.length > 48000) {
      dataUrl = drawResizedPng(img, 64);
    }
    if (dataUrl.length > 60000) {
      dataUrl = drawResizedPng(img, 48);
    }
    if (!isSafePngDataUrl(dataUrl)) {
      throw new Error('Failed to encode PNG icon.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Extracts either raw SVG markup or a Reicon name/slug from a pasted URL (`https://reicon.dev/icons/ship`),
 * JSX snippet (`<Ship />`), or plain name (`Ship` / `hot-drink`).
 */
export function parseReiconImportInput(rawInput: string): {
  kind: 'svg' | 'name' | 'empty';
  svg?: string;
  nameOrSlug?: string;
} {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return { kind: 'empty' };

  if (trimmed.toLowerCase().includes('<svg')) {
    const safeSvg = sanitizeSvgString(trimmed);
    if (safeSvg) {
      return { kind: 'svg', svg: safeSvg };
    }
  }

  // Extract from URL: https://reicon.dev/icons/hot-drink or reicon.dev/icons/ship
  const urlMatch = trimmed.match(/reicon\.dev\/icons\/([a-z0-9-]+)/i);
  if (urlMatch?.[1]) {
    return { kind: 'name', nameOrSlug: urlMatch[1].toLowerCase() };
  }

  // Extract from JSX snippet: <HotDrink /> or import { HotDrink } from 'reicon-react'
  const jsxMatch = trimmed.match(/<\s*([A-Za-z][A-Za-z0-9]*)/);
  if (jsxMatch?.[1]) {
    return { kind: 'name', nameOrSlug: jsxMatch[1] };
  }
  const importMatch = trimmed.match(/import\s*\{?\s*([A-Za-z][A-Za-z0-9]*)/);
  if (importMatch?.[1]) {
    return { kind: 'name', nameOrSlug: importMatch[1] };
  }

  // Plain icon name or kebab slug
  const cleaned = trimmed.replace(/[^A-Za-z0-9-]/g, '');
  if (!cleaned) return { kind: 'empty' };
  return { kind: 'name', nameOrSlug: cleaned };
}

export interface BuiltinReiconPreset {
  name: string;
  label: string;
  category: 'package' | 'tour' | 'boat' | 'watersport' | 'fnb';
  svg: string;
}

/**
 * Offline-safe curated Reicon vector presets matching https://reicon.dev/icons so
 * the visual picker & saved products always work even without calling the API.
 */
export const BUILTIN_REICON_PRESETS: BuiltinReiconPreset[] = [
  {
    name: 'Box',
    label: 'Package Box',
    category: 'package',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M3.17 7.44L12 12.55L20.77 7.47"/><path d="M12 21.61V12.54"/><path d="M9.93 2.48L4.59 5.45C3.38 6.12 2.39 7.8 2.39 9.18V14.83C2.39 16.21 3.38 17.89 4.59 18.56L9.93 21.53C11.07 22.16 12.94 22.16 14.08 21.53L19.42 18.56C20.63 17.89 21.62 16.21 21.62 14.83V9.18C21.62 7.8 20.63 6.12 19.42 5.45L14.08 2.48C12.93 1.84 11.07 1.84 9.93 2.48Z"/></g></svg>`,
  },
  {
    name: 'Gift',
    label: 'Bundle Gift',
    category: 'package',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M19.97 10H3.97V18C3.97 21 4.97 22 7.97 22H15.97C18.97 22 19.97 21 19.97 18V10Z"/><path d="M21.5 7V8C21.5 9.1 20.97 10 19.5 10H4.5C2.97 10 2.5 9.1 2.5 8V7C2.5 5.9 2.97 5 4.5 5H19.5C20.97 5 21.5 5.9 21.5 7Z"/><path d="M11.64 5H6.12C5.78 4.63 5.79 4.06 6.16 3.7L7.58 2.28C7.95 1.91 8.56 1.91 8.93 2.28L11.64 5Z"/><path d="M17.87 5H12.35L15.06 2.28C15.43 1.91 16.04 1.91 16.41 2.28L17.83 3.7C18.2 4.06 18.21 4.63 17.87 5Z"/><path d="M12 10V22"/></g></svg>`,
  },
  {
    name: 'Compass',
    label: 'Compass Tour',
    category: 'tour',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><circle cx="12" cy="12" r="9.5"/><polygon points="15.8,8.2 13.7,13.7 8.2,15.8 10.3,10.3"/></g></svg>`,
  },
  {
    name: 'MapPoint',
    label: 'Destination Pin',
    category: 'tour',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M12 21s-7-5.8-7-11a7 7 0 1 1 14 0c0 5.2-7 11-7 11Z"/><circle cx="12" cy="10" r="2.7"/></g></svg>`,
  },
  {
    name: 'Car',
    label: 'Private Car',
    category: 'tour',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M15.51 2.83H8.49C6 2.83 5.45 4.07 5.13 5.59L4 11H20L18.87 5.59C18.55 4.07 18 2.83 15.51 2.83Z"/><path d="M21.99 19.82C22.1 20.99 21.16 22 19.96 22H18.08C17 22 16.85 21.54 16.66 20.97L16.46 20.37C16.18 19.55 16 19 14.56 19H9.44C8 19 7.79 19.62 7.54 20.37L7.34 20.97C7.15 21.54 7 22 5.92 22H4.04C2.84 22 1.9 20.99 2.01 19.82L2.57 13.73C2.71 12.23 3 11 5.62 11H18.38C21 11 21.29 12.23 21.43 13.73L21.99 19.82Z"/><path d="M6 15H9"/><path d="M15 15H18"/></g></svg>`,
  },
  {
    name: 'Ship',
    label: 'Fastboat / Ship',
    category: 'boat',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M20.42 12.37C21.29 12.72 21.83 13.75 21.63 14.66L21.22 16.52C20.51 19.72 18 22 14.38 22H9.62C6 22 3.49 19.72 2.78 16.52L2.37 14.66C2.17 13.75 2.71 12.72 3.58 12.37L5 11.8L10.51 9.59C11.47 9.21 12.53 9.21 13.49 9.59L19 11.8L20.42 12.37Z"/><path d="M12 22V10"/><path d="M19 8V11.8L13.49 9.59C12.53 9.21 11.47 9.21 10.51 9.59L5 11.8V8C5 6.35 6.35 5 8 5H16C17.65 5 19 6.35 19 8Z"/><path d="M14.5 5H9.5V3C9.5 2.45 9.95 2 10.5 2H13.5C14.05 2 14.5 2.45 14.5 3V5Z"/></g></svg>`,
  },
  {
    name: 'Anchor',
    label: 'Harbor Anchor',
    category: 'boat',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M21.67 14.04l-1.34-2.04c0 4.6-3.73 8.33-8.33 8.33-4.6 0-8.33-3.73-8.33-8.33l-1.34 2.04"/><line x1="12" y1="7" x2="12" y2="21.67"/><circle cx="12" cy="4.67" r="2.33"/><line x1="9.67" y1="11" x2="14.33" y2="11"/></g></svg>`,
  },
  {
    name: 'Jetski',
    label: 'Jetski / Ride',
    category: 'watersport',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M14 7l2.5 3H21l-1.8 4.2a2 2 0 0 1-1.85 1.2H5.5L3 12.5h5.5l2.5-3.5H14z"/><path d="M12.5 5.5h3"/><path d="M2 19c1.5-1 3-1 4.5 0s3 1 4.5 0 3-1 4.5 0 3 1 4.5 0"/></g></svg>`,
  },
  {
    name: 'Swimming',
    label: 'Snorkel / Swim',
    category: 'watersport',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><circle cx="16.5" cy="6.5" r="2"/><path d="M6 12l4-3 4 2 3-1.5"/><path d="M2 17c1.6-1 3.4-1 5 0s3.4 1 5 0 3.4-1 5 0 3.4 1 5 0"/><path d="M2 20.5c1.6-1 3.4-1 5 0s3.4 1 5 0 3.4-1 5 0 3.4 1 5 0"/></g></svg>`,
  },
  {
    name: 'FoodTray',
    label: 'Food / Buffet',
    category: 'fnb',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M4 16V14.5C4 10.09 7.58 6.5 12 6.5C16.42 6.5 20 10.09 20 14.5V16"/><circle cx="12" cy="4.5" r="1.5"/><path d="M2.5 16H21.5C22.05 16 22.5 16.45 22.5 17V18C22.5 19.1 21.6 20 20.5 20H3.5C2.4 20 1.5 19.1 1.5 18V17C1.5 16.45 1.95 16 2.5 16Z"/><path d="M15.2 10.2C16.2 10.8 17 11.8 17.3 13"/></g></svg>`,
  },
  {
    name: 'HotDrink',
    label: 'Drink / Cafe',
    category: 'fnb',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M11.67 1c-.03.84-.22 1.84-.9 2.67-.46.56-.85.67-1.29 1.23-.16.2-.32.45-.45.75"/><path d="M15.33 3.67c-.02.5-.15 1.1-.6 1.6-.17.18-.32.29-.47.4"/><path d="M5 9h14v4.67C19 17.35 16.01 20.33 12.33 20.33h-.66C7.99 20.33 5 17.35 5 13.67V9Z"/><line x1="20.33" y1="20.33" x2="3.67" y2="20.33"/><path d="M19 9h1.33A2.67 2.67 0 0 1 23 11.67a2.67 2.67 0 0 1-2.67 2.66H19"/></g></svg>`,
  },
  {
    name: 'TicketStar',
    label: 'Pass / Ticket',
    category: 'tour',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M19.5 12.5A2.5 2.5 0 0 1 22 10V7c0-1.1-.9-2-2-2H4c-1.1 0-2 .9-2 2v3a2.5 2.5 0 0 1 0 5v3c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2v-3a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M9 12h6"/><path d="M12 9v6"/></g></svg>`,
  },
];

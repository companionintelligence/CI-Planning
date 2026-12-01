import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';

// WCAG 2.2 AA contrast guard for the theme tokens in index.css (accessibility audit
// 29 Nov 2026, findings 1, 2 and 5). jsdom cannot measure rendered contrast, so this
// reads the tokens straight from the stylesheet, resolves each colorway on top of its
// Calm base for that mode, and checks the pairs the app actually draws:
//   • --brand-accent-ink (inline accent text and meaningful icons) ≥ 4.5:1 on every
//     surface, including the accent tints drawn under it;
//   • --muted-foreground (helper text, metadata, enabled icon controls) ≥ 4.5:1.
// A new colorway, or a token edit that drops below AA, fails here.

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
// The canon token layer (imported first by index.css) supplies values such as --teal-950.
const canonCss = stripComments(readFileSync(createRequire(import.meta.url).resolve('@companionintelligence/tokens/tokens.css'), 'utf8'));
const css = canonCss + '\n' + stripComments(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.css'), 'utf8'));

type RGB = [number, number, number];
type Vars = Record<string, string>;

/** Custom properties declared in every top-level rule whose selector is exactly `selector`. */
function declarations(selector: string): Vars {
  const out: Vars = {};
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  }
  return out;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function hex(h: string): RGB {
  let s = h.slice(1);
  if (s.length === 3) s = [...s].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255) as RGB;
}

function oklch(l: number, c: number, hDeg: number): RGB {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ].map((v) => clamp(toGamma(v))) as RGB;
}

function resolve(value: string, vars: Vars, depth = 0): RGB {
  expect(depth, `token cycle resolving ${value}`).toBeLessThan(20);
  const v = value.trim();
  if (v.startsWith('#')) return hex(v);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) {
    expect(vars[ref[1]], `${ref[1]} is not declared in index.css`).toBeDefined();
    return resolve(vars[ref[1]], vars, depth + 1);
  }
  const ok = v.match(/^oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)$/);
  if (ok) return oklch(+ok[1] / 100, +ok[2], +ok[3]);
  const mix = v.match(/^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*(.+?)\s+([\d.]+)%\s*\)$/);
  if (mix) return blend(resolve(mix[1], vars, depth + 1), resolve(mix[3], vars, depth + 1), +mix[2] / 100);
  throw new Error(`theme-contrast.test: cannot parse colour "${v}"`);
}

/** `fg` at opacity `alpha` over `bg`, as the browser composites it (sRGB). */
const blend = (fg: RGB, bg: RGB, alpha: number) => fg.map((c, i) => c * alpha + bg[i] * (1 - alpha)) as RGB;
const luminance = (c: RGB) => 0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);
function ratio(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const COLORWAYS = ['calm', 'cool', 'collected', 'colorful', 'grounding', 'void'] as const;
const lightBase = declarations(':root');
const darkBase = { ...lightBase, ...declarations('.dark') };

function theme(colorway: (typeof COLORWAYS)[number], mode: 'light' | 'dark'): Vars {
  const base = mode === 'light' ? lightBase : darkBase;
  if (colorway === 'calm') return base;
  const sel = mode === 'light' ? `html[data-colorway="${colorway}"]:not(.dark)` : `.dark[data-colorway="${colorway}"]`;
  const own = declarations(sel);
  expect(Object.keys(own).length, `missing ${sel} block`).toBeGreaterThan(0);
  return { ...base, ...own };
}

/** Surfaces text is drawn on, plus the accent tints the app layers under accent text. */
function surfaces(vars: Vars): Array<[string, RGB]> {
  const plain = ['--card', '--background', '--muted', '--popover', '--sidebar', '--sidebar-accent']
    .map((name) => [name, resolve(`var(${name})`, vars)] as [string, RGB]);
  const card = resolve('var(--card)', vars);
  const hi = resolve('var(--brand-accent-hi)', vars);
  const accent = resolve('var(--brand-accent)', vars);
  return [
    ...plain,
    ['--card + accent-hi/10', blend(hi, card, 0.1)],
    ['--card + accent-hi/15', blend(hi, card, 0.15)],
    ['--card + accent-hi/20', blend(hi, card, 0.2)],
    ['--card + accent/20', blend(accent, card, 0.2)],
  ];
}

describe('theme contrast (WCAG AA)', () => {
  for (const colorway of COLORWAYS) {
    for (const mode of ['light', 'dark'] as const) {
      describe(`${colorway} ${mode}`, () => {
        const vars = theme(colorway, mode);

        it('accent ink text clears 4.5:1 on every surface and accent tint', () => {
          const ink = resolve('var(--brand-accent-ink)', vars);
          for (const [name, bg] of surfaces(vars)) {
            expect(ratio(ink, bg), `--brand-accent-ink on ${name}`).toBeGreaterThanOrEqual(4.5);
          }
        });

        it('accent-hi fills carry a foreground that clears 4.5:1 (bg-accent-hi text-accent-hi-foreground)', () => {
          const fill = resolve('var(--brand-accent-hi)', vars);
          const fg = resolve('var(--accent-hi-foreground)', vars);
          expect(ratio(fg, fill), '--accent-hi-foreground on --brand-accent-hi').toBeGreaterThanOrEqual(4.5);
        });

        it('muted foreground clears 4.5:1 on card, page and muted surfaces at full opacity', () => {
          const fg = resolve('var(--muted-foreground)', vars);
          for (const name of ['--card', '--background', '--muted']) {
            expect(ratio(fg, resolve(`var(${name})`, vars)), `--muted-foreground on ${name}`).toBeGreaterThanOrEqual(4.5);
          }
        });
      });
    }
  }

  it('documents why the bright accent fill is not a text colour (Calm light)', () => {
    // Regression anchor for audit finding 1: the mint fill measured 1.40:1 on the card.
    const vars = theme('calm', 'light');
    expect(ratio(resolve('var(--brand-accent-hi)', vars), resolve('var(--card)', vars))).toBeLessThan(3);
  });
});

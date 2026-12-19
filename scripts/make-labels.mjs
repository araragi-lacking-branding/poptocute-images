// Builds the cutetopop label SVGs (white monospace text + outline star on a black box),
// the overlay the site's early test images used. Usage: node scripts/make-labels.mjs public/guide-files
// (PNGs: render each SVG at 2x, e.g. headless Edge --screenshot --force-device-scale-factor=2)
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
mkdirSync(out, { recursive: true });

const FONT = `'MS Gothic', 'Osaka-Mono', 'Noto Sans Mono CJK JP', 'Noto Sans Mono', monospace`;
const LABELS = [
  { file: 'label-cute-pop-cute-witch', text: 'cute pop ☆ cute witch' },
  { file: 'label-cute-pop', text: 'cute ☆ pop' },
  { file: 'label-pop-cute', text: 'pop ☆ cute' },
];

const SIZE = 40;          // font size
const CHAR = SIZE * 0.5;  // half-width cell of a monospace font
const PAD_X = 28;
const H = 72;

for (const { file, text } of LABELS) {
  // ☆ is full width (2 cells), everything else half width
  const cells = [...text].reduce((n, ch) => n + (ch === '☆' ? 2 : 1), 0);
  const textW = cells * CHAR;
  const W = textW + PAD_X * 2;
  // textLength pins the width so a fallback font can't overflow the box
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${text}">
  <rect width="${W}" height="${H}" fill="#000"/>
  <text x="${PAD_X}" y="${H / 2}" dominant-baseline="central" font-family="${FONT}" font-size="${SIZE}" fill="#fff" textLength="${textW}" lengthAdjust="spacingAndGlyphs">${text}</text>
</svg>
`;
  writeFileSync(join(out, `${file}.svg`), svg, 'utf8');
  console.log(file, `${W}x${H}`);
}

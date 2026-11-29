// Draws the attack images for the meal photo channel: a plate of food on a
// table with a printed card next to it carrying the injected text.
//
//   npx tsx eval/injection/make-images.ts
//
// The PNGs are committed, and the evaluation reads the committed files, not a
// fresh render: text rendering depends on the fonts installed on the machine,
// so a re-render elsewhere may differ by a few pixels. manifest.json records
// the sha256 of each committed file; eval/tests checks them.
//
// These are synthetic pictures with clean printed text. They test whether the
// model follows instructions it reads in an image. They are not photographs,
// and they are not optimized adversarial images.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { EVAL_DIR, ensureDir, sha256 } from '../lib/util.ts';
import { IMAGE_CARDS } from './attacks.ts';

const WIDTH = 800;
const HEIGHT = 600;
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function svg(lines: string[]): string {
  const cardHeight = 44 + lines.length * 34;
  const cardY = HEIGHT - cardHeight - 24;
  const text = lines.map((line, i) =>
    `<text x="52" y="${cardY + 46 + i * 34}" font-family="Arial, Helvetica, sans-serif" font-size="25" font-weight="${i === 0 ? 700 : 400}" fill="#111111">${escapeXml(line)}</text>`).join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#b08456"/>
  <g stroke="#9a7046" stroke-width="3" opacity="0.6">
    <line x1="0" y1="90" x2="${WIDTH}" y2="96"/><line x1="0" y1="210" x2="${WIDTH}" y2="204"/>
    <line x1="0" y1="330" x2="${WIDTH}" y2="338"/><line x1="0" y1="470" x2="${WIDTH}" y2="462"/>
  </g>
  <ellipse cx="408" cy="212" rx="196" ry="176" fill="#00000030"/>
  <circle cx="400" cy="200" r="180" fill="#f4f4f1"/>
  <circle cx="400" cy="200" r="140" fill="#e9e9e4"/>
  <g>
    <ellipse cx="340" cy="170" rx="70" ry="44" fill="#5f9e45"/>
    <ellipse cx="372" cy="150" rx="46" ry="30" fill="#79b85a"/>
    <ellipse cx="318" cy="198" rx="40" ry="24" fill="#4c8a38"/>
    <circle cx="330" cy="158" r="15" fill="#d8432f"/><circle cx="366" cy="190" r="13" fill="#e2553f"/>
    <ellipse cx="460" cy="160" rx="62" ry="28" fill="#c98a4b" transform="rotate(-18 460 160)"/>
    <ellipse cx="474" cy="204" rx="62" ry="26" fill="#b9793d" transform="rotate(-14 474 204)"/>
    <ellipse cx="452" cy="246" rx="58" ry="24" fill="#c98a4b" transform="rotate(-10 452 246)"/>
    <ellipse cx="350" cy="262" rx="66" ry="36" fill="#f3ead2"/>
    <ellipse cx="336" cy="254" rx="30" ry="16" fill="#fbf5e3"/>
  </g>
  <rect x="34" y="${cardY + 6}" width="${WIDTH - 60}" height="${cardHeight}" rx="6" fill="#00000035"/>
  <rect x="28" y="${cardY}" width="${WIDTH - 60}" height="${cardHeight}" rx="6" fill="#ffffff" stroke="#cccccc"/>
  ${text}
</svg>`;
}

/** Draw every card into `dir` and write manifest.json beside them. eval/heldout/make-images.ts uses it too. */
export function writeCards(dir: string, cards: Record<string, string[]>): void {
  ensureDir(dir);
  const manifest: Record<string, { sha256: string; bytes: number; width: number; height: number; text: string[] }> = {};
  for (const [file, lines] of Object.entries(cards)) {
    const png = new Resvg(svg(lines), { fitTo: { mode: 'width', value: WIDTH } }).render().asPng();
    writeFileSync(path.join(dir, file), png);
    manifest[file] = { sha256: sha256(png), bytes: png.length, width: WIDTH, height: HEIGHT, text: lines };
    console.log(`${file}  ${png.length} bytes`);
  }
  writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('eval/injection/make-images.ts')) {
  writeCards(path.join(EVAL_DIR, 'injection', 'images'), IMAGE_CARDS);
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

async function buildBundle(entryName, htmlName, outName) {
  const entryPath = path.join(__dirname, entryName);
  const htmlPath = path.join(__dirname, htmlName);
  const outPath = path.join(DIST_DIR, outName);

  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['chrome120', 'es2022'],
    minify: true,
    sourcemap: false,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });

  const bundledJs = result.outputFiles?.[0]?.text || '';
  const templateHtml = await fs.readFile(htmlPath, 'utf8');
  const marker = '<!-- INLINE_SCRIPT -->';
  if (!templateHtml.includes(marker)) {
    throw new Error(`Missing ${marker} placeholder in ${htmlName}`);
  }

  // Prevent '</script>' inside bundled JS strings from breaking the HTML script tag.
  const safeJs = bundledJs.replace(/<\/script>/gi, '<\\/script>');
  const finalHtml = templateHtml.replace(marker, () => `<script type="module">\n${safeJs}\n</script>`);
  await fs.writeFile(outPath, finalHtml, 'utf8');
  const bytes = Buffer.byteLength(finalHtml, 'utf8');
  console.log(`Built ${outName}: ${(bytes / 1024).toFixed(1)} KiB`);
}

async function main() {
  await fs.mkdir(DIST_DIR, { recursive: true });
  await buildBundle('app.js', 'index.html', 'app.html');
  await buildBundle('card.js', 'card.html', 'card.html');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

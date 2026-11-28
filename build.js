import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import JavaScriptObfuscator from 'javascript-obfuscator';

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = join(__dirname, 'public');
const distDir = join(publicDir, 'dist');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const rawHtml = readFileSync(join(publicDir, 'index.html'), 'utf8');

// Extract the main inline <script> block (the last <script>...</script> in index.html)
const lastScriptStart = rawHtml.lastIndexOf('<script>');
const lastScriptEnd = rawHtml.lastIndexOf('</script>');
if (lastScriptStart === -1 || lastScriptEnd === -1 || lastScriptEnd <= lastScriptStart) {
  throw new Error('Could not locate main inline <script> in public/index.html');
}

const inlineJs = rawHtml.slice(lastScriptStart + '<script>'.length, lastScriptEnd);

const minified = await esbuild.transform(inlineJs, {
  loader: 'js',
  minify: true,
  sourcemap: false,
  target: 'es2020'
});

const obfuscated = JavaScriptObfuscator.obfuscate(minified.code, {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  selfDefending: false,
  stringArray: true,
  stringArrayEncoding: ['none'],
  stringArrayThreshold: 0.45,
  sourceMap: false
}).getObfuscatedCode();

const hash = createHash('sha256').update(obfuscated).digest('hex').slice(0, 10);
const bundleName = `app.${hash}.js`;
writeFileSync(join(distDir, bundleName), obfuscated, 'utf8');

let distHtml =
  rawHtml.slice(0, lastScriptStart) +
  `<script src="/dist/${bundleName}?v=${hash}" defer></script>` +
  rawHtml.slice(lastScriptEnd + '</script>'.length);

// Strip HTML comments (keeping conditional/safe structure)
distHtml = distHtml.replace(/<!--[\s\S]*?-->/g, '');

writeFileSync(join(distDir, 'index.html'), distHtml, 'utf8');
console.log(`Built production bundle: public/dist/${bundleName} (${Math.round(obfuscated.length / 1024)} KB), zero source maps.`);

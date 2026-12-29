import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
cpSync('public', 'dist', { recursive: true });

// Phones and desktops run current browsers; the shared modules come from the TV
// app's source so both decide formats and keep state the same way.
const options = {
  entryPoints: ['src/main.jsx', 'src/styles.css'],
  bundle: true,
  minify: !watch,
  sourcemap: watch,
  target: ['es2020', 'safari15'],
  jsx: 'automatic',
  jsxImportSource: 'preact',
  outdir: 'dist',
  logLevel: 'info',
  // The shared modules under ../web resolve their packages from this app, so
  // hls.js is bundled once rather than once per node_modules.
  nodePaths: ['node_modules'],
  alias: { 'hls.js': './node_modules/hls.js' },
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}

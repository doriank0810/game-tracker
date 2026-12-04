// Copies the app (the repository root) into desktop/web, which is what the
// desktop app ships. The service worker is left out: the desktop app reads
// its files from disk and has no use for it.
import { cp, rm, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const out = path.resolve(here, '..', 'web');
const build = path.resolve(here, '..', 'build');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const name of ['index.html', 'styles.css', 'manifest.webmanifest', 'js', 'icons', 'games']) {
  await cp(path.join(root, name), path.join(out, name), { recursive: true });
}
await mkdir(build, { recursive: true });
await cp(path.join(root, 'icons', 'icon-512.png'), path.join(build, 'icon.png'));
console.log(`Copied the app to ${out}`);

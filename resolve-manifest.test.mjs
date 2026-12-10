#!/usr/bin/env node
/**
 * resolve-manifest.test.mjs
 * Regression test: fs.globSync joins results with the platform separator
 * (backslashes on Windows), while the manifest's include/exclude/kitOnly
 * patterns and the .vc-installed-files snapshot all use "/". The resolver
 * must normalize glob output before matching or downstream consumers on
 * Windows see unapplied excludes and unremovable stale files.
 *
 * CI runs on Linux, so the preload emulates the one platform difference that
 * matters: fs.globSync joining with "\\" and path.sep being "\\". It also
 * teaches statSync to resolve the emulated paths, so the pre-fix resolver
 * fails the way it does on real Windows instead of just skipping every file.
 *
 * Run: node --test resolve-manifest.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const KIT_PATH =
  process.env.VC_KIT_SOURCE ?? path.dirname(fileURLToPath(import.meta.url));
const RESOLVER = path.join(KIT_PATH, 'resolve-manifest.mjs');

const WINDOWS_SEPARATOR_PRELOAD = String.raw`
import fs from 'node:fs';
import path from 'node:path';

const realGlobSync = fs.globSync;
fs.globSync = (pattern, opts) =>
  realGlobSync(pattern, opts).map((p) => p.split('/').join('\\'));

const realStatSync = fs.statSync;
fs.statSync = (p, ...rest) => {
  try {
    return realStatSync(p, ...rest);
  } catch (err) {
    if (typeof p === 'string' && p.includes('\\')) {
      return realStatSync(p.split('\\').join('/'), ...rest);
    }
    throw err;
  }
};

path.sep = '\\';
`;

function runResolver(nodeArgs) {
  return JSON.parse(
    execFileSync(process.execPath, [...nodeArgs, RESOLVER, '--root', KIT_PATH, '--json'], {
      encoding: 'utf8',
    }),
  );
}

test('resolver output is portable when glob returns Windows separators', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-resolve-win-'));
  const preload = path.join(tmpDir, 'win32-glob-preload.mjs');
  fs.writeFileSync(preload, WINDOWS_SEPARATOR_PRELOAD);

  try {
    const simulated = runResolver(['--import', pathToFileURL(preload).href]);
    const native = runResolver([]);

    assert.deepEqual(
      simulated.files.filter((f) => f.includes('\\')),
      [],
      'resolved file paths must use forward slashes on every platform',
    );
    assert.deepEqual(
      simulated.files,
      native.files,
      'Windows-separator resolution must match POSIX resolution',
    );
    assert.deepEqual(
      simulated.kitOnly,
      native.kitOnly,
      'kitOnly resolution must match POSIX resolution',
    );
    assert.deepEqual(
      simulated.files.filter(
        (f) =>
          /(^|\/)(__tests__|tests)\//.test(f) ||
          /(^|\/)screenshots\//.test(f) ||
          /\.test\.(js|cjs|mjs|md)$/.test(f),
      ),
      [],
      'manifest excludes must still apply with Windows separators',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

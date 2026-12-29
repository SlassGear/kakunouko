// Builds what the tests need and runs them, on Linux inside Xvfb.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { build } from './world.mjs';

const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
const folder = mkdtempSync(path.join(os.tmpdir(), 'hangar-bin-'));
build(folder);
const args = [process.execPath, cli, 'test', ...process.argv.slice(2)];
const inside = process.platform === 'linux' && !process.env.KAKUNOUKO_LAUNCHER_TEST_XVFB;
const [file, ...rest] = inside ? ['xvfb-run', '-a', '-s', '-screen 0 1920x1200x24', ...args] : args;
const result = spawnSync(file, rest, { stdio: 'inherit', cwd: path.dirname(import.meta.dirname), env: { ...process.env, KAKUNOUKO_LAUNCHER_TEST_BIN: folder } });
if (result.error) console.error(String(result.error));
rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
process.exit(result.status ?? 1);

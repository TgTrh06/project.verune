#!/usr/bin/env node
/**
 * Cross-platform Docker wrapper for tests/load/k6-api-spike.js.
 * Usage: node tests/load/run-k6.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const scriptsDir = resolve(root, 'tests', 'load');
const outDir = resolve(root, 'docs', 'qa', 'evidence', 'full-suite', 'load');
mkdirSync(outDir, { recursive: true });

const apiBase = process.env.API_BASE_URL || process.env.K6_API_BASE || 'http://host.docker.internal:8081/api/v1';
const webOrigin = process.env.WEB_ORIGIN || process.env.K6_WEB_ORIGIN || 'http://127.0.0.1:8080';
const summaryName = process.env.K6_SUMMARY_FILE || 'k6-summary.json';

const args = [
  'run',
  '--rm',
  '--add-host=host.docker.internal:host-gateway',
  '-e', `API_BASE_URL=${apiBase}`,
  '-e', `WEB_ORIGIN=${webOrigin}`,
  '-e', `SUMMARY_PATH=/out/${summaryName}`,
  '-v', `${scriptsDir}:/scripts:ro`,
  '-v', `${outDir}:/out`,
  'grafana/k6:latest',
  'run',
  '/scripts/k6-api-spike.js',
];

const res = spawnSync('docker', args, { stdio: 'inherit' });
if (res.error) {
  console.error('Failed to launch docker grafana/k6:', res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);

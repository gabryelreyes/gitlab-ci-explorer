import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli-lib.js';
import { VERSION } from '../src/version.js';

const STYLE = fileURLToPath(new URL('./fixtures/style/pipeline.yml', import.meta.url));
const json = (...args: string[]) => JSON.parse(runCli([STYLE, ...args]).out);

describe('JSON contract', () => {
  it('VERSION matches packages/core/package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
  });

  it('--version prints the version', () => {
    expect(runCli(['--version'])).toEqual({ code: 0, out: '0.2.0' });
  });

  it('pipeline JSON envelope', () => {
    const j = json('--json');
    expect(j.schemaVersion).toBe(1);
    expect(j.tool.name).toBe('gitlab-ci-explorer');
    expect(j.tool.version).toBe(VERSION);
    expect(j.kind).toBe('pipeline');
    expect(j.result.created).toBe(true);
  });

  it('matrix JSON', () => {
    const j = json('--matrix', '--json');
    expect(j.kind).toBe('matrix');
    expect(j.columns).toHaveLength(6);
    expect(j.jobs[0].cells['push:main'].status).toBeDefined();
    expect(j.columns[0].notCreatedReason).toBeUndefined();
    const mr = json('--matrix', '--json', '--open-mr');
    expect(mr.columns[0].created).toBe(false);
    expect(mr.columns[0].notCreatedReason).toBeTruthy();
  });

  it('gates JSON', () => {
    const j = json('--gates', '--json');
    expect(j.kind).toBe('gates');
    expect(j.gates.map((g: { name: string }) => g.name)).toContain('GP_ENABLE_EXTRA');
  });

  it('contract fields', () => {
    const keys = (o: object) => Object.keys(o).sort();
    const p = json('--json');
    const m = json('--matrix', '--json');
    const g = json('--gates', '--json');
    expect({
      pipeline: keys(p), pipelineResult: keys(p.result), job: keys(p.result.jobs[0]),
      matrix: keys(m), column: keys(m.columns[0]), matrixJob: keys(m.jobs[0]),
      gates: keys(g), gate: keys(g.gates[0]),
    }).toMatchSnapshot();
  });
});

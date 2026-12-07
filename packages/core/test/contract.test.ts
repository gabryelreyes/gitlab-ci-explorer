import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli-lib.js';
import { CONTRACT_FIELDS as F } from '../src/contract.js';
import { VERSION } from '../src/version.js';

const STYLE = fileURLToPath(new URL('./fixtures/style/pipeline.yml', import.meta.url));
const fx = (n: string) => fileURLToPath(new URL(`./fixtures/contract/${n}`, import.meta.url));
const MAIN = fx('main.yml');
const CHILD = ['--include', `local:child.yml=${fx('child.yml')}`];
const BAD_CHILD = ['--include', `local:child.yml=${fx('child-bad.yml')}`];
const has = (o: object, keys: readonly string[]) => expect(Object.keys(o)).toEqual(expect.arrayContaining([...keys]));
const jsonOf = (file: string, ...args: string[]) => JSON.parse(runCli([file, ...args]).out);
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

  it('documented fields are present where they apply', () => {
    const p = jsonOf(MAIN, '--json', ...CHILD);
    has(p, F.envelope);
    has(p.result, F.pipelineResult.filter((k) => k !== 'notCreatedReason'));
    const verify = p.result.jobs.find((j: { name: string }) => j.name === 'verify');
    has(verify, F.job.filter((k) => k !== 'downstream'));
    has(verify.needs[0], F.need);
    const trigger = p.result.jobs.find((j: { name: string }) => j.name === 'downstream');
    has(trigger, F.job.filter((k) => k !== 'needs'));
    has(trigger.downstream, F.downstream);
    const publish = trigger.downstream.result.jobs.find((j: { name: string }) => j.name === 'publish');
    has(publish, F.job.filter((k) => k !== 'downstream'));
    has(publish.needs[0], F.need);
    has(trigger.downstream.result, F.pipelineResult.filter((k) => k !== 'notCreatedReason'));

    const refused = jsonOf(MAIN, '--json', '-p', 'mr', ...CHILD);
    has(refused.result, F.pipelineResult);
    expect(refused.result.created).toBe(false);
    expect(refused.result.notCreatedReason).toBeTruthy();

    const m = jsonOf(MAIN, '--matrix', '--json', ...CHILD);
    has(m, F.envelope);
    has(m.columns[0], F.matrixColumn.filter((k) => k !== 'notCreatedReason'));
    has(m.jobs[0], F.matrixJob);
    has(m.jobs[0].cells['push:main'], F.matrixCell);
    const mr = m.columns.find((c: { id: string }) => c.id === 'mr');
    has(mr, F.matrixColumn);
    const excluded = m.jobs.flatMap((j: { cells: object }) => Object.values(j.cells)).find((c: unknown) => (c as { status: string }).status === 'excluded');
    if (excluded) has(excluded, ['status', 'when', 'reason']);
    has(jsonOf(MAIN, '--gates', '--json'), F.envelope);
  });

  it('every matrix cell has a reason', () => {
    const m = jsonOf(MAIN, '--matrix', '--json', ...CHILD);
    const cells = m.jobs.flatMap((j: { cells: object }) => Object.values(j.cells)) as { status: string; reason?: string }[];
    expect(cells.some((c) => c.status === 'runs')).toBe(true);
    for (const c of cells) expect(c.reason).toBeTruthy();
  });

  it('matrix column errors include child pipeline errors and the exit code is 1', () => {
    const r = runCli([MAIN, '--matrix', '--json', ...BAD_CHILD]);
    expect(r.code).toBe(1);
    const m = JSON.parse(r.out);
    const col = m.columns.find((c: { id: string }) => c.id === 'push:main');
    expect(col.errors.some((e: string) => e.startsWith('downstream › '))).toBe(true);
  });
});

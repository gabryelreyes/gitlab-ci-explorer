import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    const notCreated = (k: string) => k !== 'notCreatedReason' && k !== 'notCreatedKind';
    has(p.result, F.pipelineResult.filter(notCreated));
    const verify = p.result.jobs.find((j: { name: string }) => j.name === 'verify');
    has(verify, F.job.filter((k) => k !== 'downstream'));
    has(verify.needs[0], F.need);
    const trigger = p.result.jobs.find((j: { name: string }) => j.name === 'downstream');
    has(trigger, F.job.filter((k) => k !== 'needs'));
    has(trigger.downstream, F.downstream.filter((k) => k !== 'error'));
    const publish = trigger.downstream.result.jobs.find((j: { name: string }) => j.name === 'publish');
    has(publish, F.job.filter((k) => k !== 'downstream'));
    has(publish.needs[0], F.need);
    has(trigger.downstream.result, F.pipelineResult.filter(notCreated));

    const refused = jsonOf(MAIN, '--json', '-p', 'mr', ...CHILD);
    has(refused.result, F.pipelineResult);
    expect(refused.result.created).toBe(false);
    expect(refused.result.notCreatedReason).toBeTruthy();
    expect(refused.result.notCreatedKind).toBe('workflow');

    const m = jsonOf(MAIN, '--matrix', '--json', ...CHILD);
    has(m, F.envelope);
    has(m.columns[0], F.matrixColumn.filter(notCreated));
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

describe('JSON contract: telling a refusal from a configuration error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gce-contract-'));
  const write = (name: string, body: string) => { const f = join(dir, name); writeFileSync(f, body); return f; };
  const col = (m: { columns: { id: string }[] }, id: string) => m.columns.find((c) => c.id === id) as Record<string, unknown>;

  it('contract field lists', () => {
    expect(F.pipelineResult).toContain('notCreatedKind');
    expect(F.matrixColumn).toEqual(expect.arrayContaining(['notCreatedKind', 'configError']));
    expect(F.downstream).toEqual(['result', 'error']);
  });

  it('matrix columns: notCreatedKind only when not created, configError always', () => {
    const ok = jsonOf(MAIN, '--matrix', '--json', ...CHILD);
    expect(col(ok, 'push:main')).not.toHaveProperty('notCreatedKind');
    expect(col(ok, 'push:main').configError).toBe(false);
    expect(col(ok, 'mr').notCreatedKind).toBe('workflow');
    expect(col(ok, 'mr').configError).toBe(false);
    const bad = jsonOf(MAIN, '--matrix', '--json', ...BAD_CHILD);
    expect(col(bad, 'push:main').created).toBe(true);
    expect(col(bad, 'push:main').configError).toBe(true);
    expect(col(bad, 'mr').configError).toBe(false);
    const needs = write('needs.yml', 'a: {script: [x], rules: [{when: never}]}\nb: {script: [x], needs: [a]}\n');
    const n = jsonOf(needs, '--matrix', '--json');
    expect(col(n, 'push:main')).toMatchObject({ created: false, notCreatedKind: 'error', configError: true });
  });

  it('downstream.error is set when a child pipeline cannot be created', () => {
    const files = { 'l1.yml': 'workflow: {rules: [{when: always}]}\nt2: {trigger: {include: l2.yml}}\n', 'l2.yml': 't3: {trigger: {include: l3.yml}}\n', 'l3.yml': 'deep: {script: x}\n' };
    const inc = Object.entries(files).flatMap(([k, v]) => ['--include', `local:${k}=${write(k, v)}`]);
    const r = runCli([write('deep.yml', 't1: {trigger: {include: l1.yml}}\n'), '--json', ...inc]);
    expect(r.code).toBe(1);
    const t1 = JSON.parse(r.out).result.jobs[0].downstream.result;
    const t3 = t1.jobs[0].downstream.result.jobs[0];
    has(t3.downstream, ['error']);
    expect(t3.downstream.error).toMatch(/maximum depth/);
  });
});

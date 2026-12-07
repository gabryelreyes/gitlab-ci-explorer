import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMatrix, cliMain, runCli } from '../src/cli-lib.js';
import { normalizeConfig } from '../src/normalize/index.js';
import { loadCiYaml } from '../src/yaml/load.js';
import { resolveConfig } from '../src/include/resolve.js';
import { makeScenario, type PresetOptions, type Scenario } from '../src/scenario/presets.js';

const fx = fileURLToPath(new URL('./fixtures/embedded.yml', import.meta.url));
const cli = (...args: string[]) => runCli([fx, ...args]);

describe('cli', () => {
  it('MR pipeline: table with when/notes and workflow outcome', () => {
    const r = cli('--preset', 'mr', '--mr-source', 'feat/x');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/CREATED/);
    expect(r.out).toMatch(/build:fw\s+on_success/);
    expect(r.out).toMatch(/hil-tests\s+manual/);
    expect(r.out).toMatch(/deploy:prod\s+—\s+excluded/);
  });

  it('feature branch with open MR: no pipeline', () => {
    const r = cli('--branch', 'feat/x', '--open-mr');
    expect(r.out).toMatch(/NOT CREATED/);
    expect(r.out).toMatch(/workflow rule #1/);
  });

  it('tag pipeline surfaces the needs error', () => {
    const r = cli('--preset', 'tag', '--tag', 'v1.2.3');
    expect(r.out).toMatch(/NOT CREATED/);
    expect(r.out).toMatch(/'unit-tests' job needs 'build:fw' job/);
  });

  it('--set overrides gate variables; --trace prints expanded rules', () => {
    const r = cli('--branch', 'main', '--set', 'RUN_HIL=true', '--trace');
    expect(r.out).toMatch(/hil-tests\s+on_success/);
    expect(r.out).toContain('"true" == "true"');
  });

  it('--changed feeds changes: clauses', () => {
    const r = cli('--preset', 'tag', '--tag', 'v1.2.3', '--trace');
    expect(r.out).toMatch(/always true for tag pipelines/);
  });

  it('--gates lists gate variables', () => {
    const r = cli('--gates');
    expect(r.out).toMatch(/RUN_HIL.*"true"/);
  });

  it('--matrix shows jobs x presets', () => {
    const r = cli('--matrix');
    expect(r.out.split('\n')[0]).toMatch(/push:main.*mr.*tag.*schedule/);
    expect(r.out).toMatch(/nightly-cleanup/);
  });

  it('--json emits the full result', () => {
    const j = JSON.parse(cli('--json').out);
    expect(j.result.created).toBe(true);
    expect(j.scenario.variables.CI_COMMIT_BRANCH).toBe('main');
  });

  it('usage error on missing file', () => {
    expect(runCli([]).code).toBe(2);
  });

describe('cli --matrix regressions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gce-'));
  const write = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, text); return p; };

  it('--tag does not turn the schedule/web columns into tag pipelines', () => {
    const f = write('tag.yml', 'b: {script: x, rules: [{if: $CI_COMMIT_BRANCH}]}\nt: {script: x, rules: [{if: $CI_COMMIT_TAG}]}\n');
    const rows = runCli([f, '--matrix', '--tag', 'v2']).out.split('\n').map((l) => l.trim().split(/\s+/));
    const col = (name: string) => rows[0]!.indexOf(name);
    const row = (name: string) => rows.find((r) => r[0] === name)!;
    for (const c of ['schedule', 'web']) {
      expect(row('b')[col(c)]).toBe('●');
      expect(row('t')[col(c)]).toBe('·');
    }
    expect(row('t')[col('tag')]).toBe('●');
  });

  it('lists the union of jobs when include:rules differ per column', () => {
    const inc = write('sched.yml', 'only-sched: {script: x}\n');
    const f = write('union.yml', 'include:\n  - local: sched.yml\n    rules:\n      - if: $CI_PIPELINE_SOURCE == "schedule"\nalways: {script: x}\n');
    const r = runCli([f, '--matrix', '--include', `local:sched.yml=${inc}`]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^only-sched\s+–\s+–\s+✗\s+–\s+●\s+–$/m);
    expect(r.out).toMatch(/^always\s+●\s+●\s+✗(\s+●){3}$/m);
  });
});
});

describe('cli exit codes and not-created reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gce-exit-'));
  const write = (name: string, body: string) => { const f = join(dir, name); writeFileSync(f, body); return f; };
  const style = fileURLToPath(new URL('./fixtures/style/pipeline.yml', import.meta.url));
  const needsErr = write('needs.yml', readFileSync(style, 'utf8') +
    '\nannounce:\n  stage: deploy\n  rules: *rules_always\n  needs: [release]\n  script: [x]\n');

  it('exit 0 when the workflow refuses the pipeline', () => {
    const r = runCli([style, '--branch', 'feature/x', '--open-mr']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('NOT CREATED');
  });
  it('exit 1 and reason on a needs error', () => {
    const r = runCli([needsErr, '--preset', 'tag', '--tag', 'foo']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('NOT CREATED — needs error');
  });
  it('exit 1 on invalid YAML', () => {
    expect(runCli([write('bad.yml', 'a: [\n')]).code).toBe(1);
  });
  it('exit 2 on a missing file and an unknown option', () => {
    expect(runCli([join(dir, 'nope.yml')]).code).toBe(2);
    expect(runCli([style, '--bogus']).code).toBe(2);
  });
  it('exit 0 with a missing include, warning kept', () => {
    const r = runCli([write('inc.yml', 'include: [{local: x.yml}]\njob: {script: [a]}\n')]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('not provided');
  });
  it('matrix: exit 0 when a column has no jobs', () => {
    const f = write('nojobs.yml', 'workflow: {rules: [{if: $CI_COMMIT_BRANCH}, {if: $CI_COMMIT_TAG}]}\nb: {script: [x], rules: [{if: $CI_COMMIT_BRANCH == "main"}]}\n');
    expect(runCli([f, '--matrix']).code).toBe(0);
  });
  it('matrix: exit 1 when any column has a needs error', () => {
    expect(runCli([needsErr, '--matrix']).code).toBe(1);
  });
  it('exit 0 when the workflow refuses and a needs error is listed', () => {
    const r = runCli([needsErr, '--preset', 'schedule', '--branch', 'develop', '--open-mr']);
    expect(r.code).toBe(0);
  });
  it('exit 1 on an error inside a child pipeline', () => {
    const child = write('child.yml', 'a: {script: [x], rules: [{when: never}]}\nb: {script: [x], needs: [a]}\n');
    const main = write('parent.yml', 'workflow: {rules: [{when: always}]}\ntrig: {trigger: {include: child.yml}}\n');
    expect(runCli([main, '--include', `local:child.yml=${child}`]).code).toBe(1);
  });
  it('unprovided child include: exit 0 with warning', () => {
    const main = write('parent2.yml', 'workflow: {rules: [{when: always}]}\ntrig: {trigger: {include: child.yml}}\n');
    const r = runCli([main]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Errors may come from include files that were not provided; exit code not raised.');
  });
  it('unprovided include holding all jobs: exit 0', () => {
    expect(runCli([write('onlyinc.yml', 'include: [{local: jobs.yml}]\n')]).code).toBe(0);
  });
  it('provided include with a needs error: exit 1', () => {
    const inc = write('jobs.yml', 'a: {script: [x], rules: [{when: never}]}\nb: {script: [x], needs: [a]}\n');
    const main = write('withinc.yml', 'include: [{local: jobs.yml}]\n');
    expect(runCli([main, '--include', `local:jobs.yml=${inc}`]).code).toBe(1);
  });
});

describe('cli --matrix honesty', () => {
  const style = fileURLToPath(new URL('./fixtures/style/pipeline.yml', import.meta.url));
  const lintRow = (out: string) => out.split('\n').find((l) => l.trim().startsWith('lint '))!.trim().split(/\s+/).slice(1);
  it('matrix: cells of a not-created column show ✗', () => {
    const out = runCli([style, '--matrix', '--open-mr']).out;
    const header = out.split('\n')[0]!.trim().split(/\s+/).slice(1).map((h) => h.replace('✗', ''));
    const cells = lintRow(out);
    header.forEach((h, i) => {
      if (h === 'mr' || h === 'tag') expect(cells[i]).not.toBe('✗');
      else expect(cells[i]).toBe('✗');
    });
  });
  it('matrix: one reason line per not-created column', () => {
    expect(runCli([style, '--matrix', '--open-mr']).out).toContain('✗ push:main: workflow rule #1 → when: never');
  });
  it('buildMatrix keeps the evaluation of not-created columns', () => {
    const o = { openMr: true } as PresetOptions;
    const loaded = loadCiYaml(readFileSync(style, 'utf8'));
    const cfgFor = (sc: Scenario) => normalizeConfig(resolveConfig(loaded, { files: {}, scenario: sc }));
    const m = buildMatrix(cfgFor, o, makeScenario('push', o), {});
    const lint = m.rows.find((r) => r.name === 'lint')!;
    expect(lint.cells['push:main']!.status).toBe('runs');
  });
});

describe('cli process: streams and exit codes', () => {
  const core = fileURLToPath(new URL('..', import.meta.url));
  const tsx = join(core, '../../node_modules/.bin/tsx');
  const dir = mkdtempSync(join(tmpdir(), 'gce-proc-'));
  const needsErr = join(dir, 'needs.yml');
  writeFileSync(needsErr, 'a: {script: [x], rules: [{when: never}]}\nb: {script: [x], needs: [a]}\n');
  const run = (...args: string[]) => spawnSync(process.execPath, [tsx, 'src/cli.ts', ...args], { cwd: core, encoding: 'utf8' });

  it('exit 1 is a result: JSON on stdout (--json and --matrix --json)', () => {
    for (const extra of [['--json'], ['--matrix', '--json']]) {
      const p = run(needsErr, ...extra);
      expect(p.status, extra.join(' ')).toBe(1);
      expect(JSON.parse(p.stdout).schemaVersion, extra.join(' ')).toBe(1);
    }
  });
  it('exit 2: usage on stderr, nothing on stdout', () => {
    const p = run('--bogus');
    expect(p.status).toBe(2);
    expect(p.stdout).toBe('');
    expect(p.stderr).toContain('usage: gce');
  });
});

describe('cliMain', () => {
  it('results (exit 0 and 1) go to stdout, usage errors to stderr', () => {
    expect(cliMain(['x'], () => ({ code: 1, out: 'refused' }))).toEqual({ code: 1, stream: 'stdout', text: 'refused' });
    expect(cliMain(['x'], () => ({ code: 0, out: 'ok' }))).toEqual({ code: 0, stream: 'stdout', text: 'ok' });
    expect(cliMain(['x'], () => ({ code: 2, out: 'usage' }))).toEqual({ code: 2, stream: 'stderr', text: 'usage' });
  });
  it('an internal exception is exit 3 on stderr, not exit 1', () => {
    expect(cliMain(['x'], () => { throw new Error('boom'); })).toEqual({ code: 3, stream: 'stderr', text: 'internal error: boom' });
  });
});

describe('cli --matrix lists errors and warnings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gce-mx-'));
  const write = (name: string, body: string) => { const f = join(dir, name); writeFileSync(f, body); return f; };

  it('config error of a child pipeline in a created column is shown', () => {
    const child = write('child.yml', 'a: {script: [x], rules: [{when: never}]}\nb: {script: [x], needs: [a]}\n');
    const main = write('parent.yml', 'workflow: {rules: [{when: always}]}\ntrig: {trigger: {include: child.yml}}\n');
    const r = runCli([main, '--matrix', '--include', `local:child.yml=${child}`]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^✗ push:main: trig › .*'b' job needs 'a' job/m);
    expect(r.out).toMatch(/^✗ web: trig › /m);
  });
  it('each warning is shown once', () => {
    const r = runCli([write('inc.yml', 'include: [{local: x.yml}]\njob: {script: [a]}\n'), '--matrix']);
    const warnings = r.out.split('\n').filter((l) => l.startsWith('! '));
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.some((w) => w.includes('x.yml'))).toBe(true);
    expect(new Set(warnings).size).toBe(warnings.length);
  });
});

// Look-alike of a style-guide pipeline (fixtures/style/pipeline.yml): pins today's behaviour.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze, makeScenario, type Scenario } from '../src/index.js';
import { runCli } from '../src/cli-lib.js';

const STYLE = readFileSync(new URL('./fixtures/style/pipeline.yml', import.meta.url), 'utf8');

/** Removes the top-level `workflow:` block (key line plus its indented lines). */
function noWorkflow(text: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (/^workflow:/.test(line)) { skipping = true; continue; }
    if (skipping && (line === '' || /^\s/.test(line))) continue;
    skipping = false;
    out.push(line);
  }
  return out.join('\n');
}

const run = (text: string, sc: Scenario) => analyze(text, sc);
const included = (text: string, sc: Scenario, name: string) => run(text, sc).jobs.find((j) => j.name === name)!.included;

describe('style acceptance', () => {
  it('push without open MR: branch pipeline, rules_always job runs', () => {
    const r = run(STYLE, makeScenario('push', { branch: 'feature/x' }));
    expect(r.created).toBe(true);
    expect(r.jobs.find((j) => j.name === 'lint')!.included).toBe(true);
  });

  it('push with open MR: no pipeline', () => {
    const r = run(STYLE, makeScenario('push', { branch: 'feature/x', openMr: true }));
    expect(r.created).toBe(false);
    expect(r.workflow.reason).toBe('workflow rule #1 → when: never');
  });

  it('schedule and web with open MR: no pipeline', () => {
    for (const kind of ['schedule', 'web'] as const) {
      expect(run(STYLE, makeScenario(kind, { branch: 'develop', openMr: true })).created).toBe(false);
    }
  });

  it('MR pipeline: created by rule #0, branch rules do not match', () => {
    const sc = makeScenario('merge_request_event', { mrSource: 'develop' });
    const r = run(STYLE, sc);
    expect(r.workflow.matchedIndex).toBe(0);
    expect(r.jobs.find((j) => j.name === 'build')!.included).toBe(false);
    expect(r.jobs.find((j) => j.name === 'lint')!.included).toBe(true);
  });

  it('tags: both create a pipeline, rules_release only for vX.Y.Z', () => {
    const ok = run(STYLE, makeScenario('tag', { tag: 'v1.2.3' }));
    const other = run(STYLE, makeScenario('tag', { tag: 'foo' }));
    expect(ok.created).toBe(true);
    expect(other.created).toBe(true);
    expect(ok.jobs.find((j) => j.name === 'release')!.included).toBe(true);
    expect(other.jobs.find((j) => j.name === 'release')!.included).toBe(false);
  });

  it('switch off: project variable overrides the job default', () => {
    const sc = makeScenario('push', { branch: 'main' });
    expect(included(STYLE, { ...sc, userVariables: { GP_ENABLE_MARKER_CHECK: 'false' } }, 'marker_check')).toBe(false);
    expect(included(STYLE, sc, 'marker_check')).toBe(true);
  });

  it('switch on without default', () => {
    const sc = makeScenario('push', { branch: 'main' });
    expect(included(STYLE, sc, 'extra_check')).toBe(false);
    expect(included(STYLE, { ...sc, userVariables: { GP_ENABLE_EXTRA: 'true' } }, 'extra_check')).toBe(true);
  });

  it('job without rules: every workflow pipeline incl. MR', () => {
    expect(included(STYLE, makeScenario('merge_request_event', { mrSource: 'feature/x' }), 'unit_tests')).toBe(true);
  });

  it('job without rules and no workflow: not in MR pipelines', () => {
    const text = noWorkflow(STYLE);
    expect(text).not.toContain('workflow:');
    expect(included(text, makeScenario('merge_request_event', { mrSource: 'feature/x' }), 'unit_tests')).toBe(false);
    expect(included(text, makeScenario('push', { branch: 'main' }), 'unit_tests')).toBe(true);
  });

  it('optional need on an excluded job is no error', () => {
    const r = run(STYLE, makeScenario('push', { branch: 'main' }));
    expect(r.errors.filter((e) => /needs/.test(e))).toEqual([]);
  });

  it('protected variable on push:feature: not passed, jobs named', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'gce-style-')), 'pipeline.yml');
    writeFileSync(file, `${STYLE}\ndeploy:\n  stage: deploy\n  rules: *rules_always\n  script: ['curl -H "TOKEN: $GP_TOKEN" x']\n`);
    const r = runCli([file, '--branch', 'feature/x', '--set-protected', 'GP_TOKEN=s3cr3t']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Protected variable GP_TOKEN is not passed: branch feature/x is not protected.');
    expect(r.out).toContain('deploy: uses protected variable GP_TOKEN, which is empty in this pipeline (found by text search).');
    expect(r.out).not.toMatch(/lint: uses protected/);
    const m = JSON.parse(runCli([file, '--matrix', '--json', '--set-protected', 'GP_TOKEN=s3cr3t']).out);
    const warned = (id: string) => m.columns.find((c: { id: string }) => c.id === id).warnings.some((w: string) => w.startsWith('deploy: uses protected'));
    expect(warned('push:feature')).toBe(true);
    expect(warned('push:main')).toBe(false);
  });
});

describe('component includes with the server variables', () => {
  const main = fileURLToPath(new URL('./fixtures/style/component-main.yml', import.meta.url));
  const lint = fileURLToPath(new URL('./fixtures/style/component-lint.yml', import.meta.url));

  it('component with $CI_SERVER_FQDN resolves from a provided file', () => {
    const r = runCli([main, '--include', `component:gitlab.example.com/tools/ci-components/lint@1.0.0=${lint}`]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/lint-lint\s+on_success/);
    expect(r.out).toContain('placeholder SHA');
  });

  it('--include key may be written as in the file', () => {
    const r = runCli([main, '--server', 'git.acme.test', '--include', `component:$CI_SERVER_FQDN/tools/ci-components/lint@1.0.0=${lint}`]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/lint-lint/);
  });

  it('--server sets the server variables', () => {
    const v = makeScenario('push', { server: 'git.acme.test:8443' }).variables;
    expect(v.CI_SERVER_HOST).toBe('git.acme.test');
    expect(v.CI_SERVER_PORT).toBe('8443');
    expect(v.CI_API_V4_URL).toBe('https://git.acme.test:8443/api/v4');
    expect(makeScenario('push').variables.CI_SERVER_PORT).toBe('443');
  });

  it('component without provided file: warning, exit 0', () => {
    const r = runCli([main]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/not resolved/);
  });
});

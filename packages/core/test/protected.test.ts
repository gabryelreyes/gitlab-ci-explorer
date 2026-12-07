// Protected variables: withheld on unprotected refs, values never printed.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyze, buildConfig, evaluateTree, jobUsesVariable, makeScenario, redact, redactText, REDACTED, withheldVariables,
  type PipelineResult, type PresetOptions, type PresetKind, type Scenario,
} from '../src/index.js';
import { runCli } from '../src/cli-lib.js';

const STYLE = readFileSync(new URL('./fixtures/style/pipeline.yml', import.meta.url), 'utf8');
const DEPLOY = `
deploy:
  stage: deploy
  rules: *rules_always
  script: ['curl -H "TOKEN: $GP_TOKEN" x']
`;
const WITH_DEPLOY = STYLE + DEPLOY;

const PIPELINE_WARNING = 'Protected variable GP_TOKEN is not passed: branch feature/x is not protected.';
const JOB_WARNING = 'deploy: uses protected variable GP_TOKEN, which is empty in this pipeline (found by text search).';

const withToken = (kind: PresetKind, o: PresetOptions): Scenario =>
  ({ ...makeScenario(kind, o), userVariables: { GP_TOKEN: 's3cr3t' }, protectedVariables: ['GP_TOKEN'] });
const job = (r: PipelineResult, name: string) => r.jobs.find((j) => j.name === name)!;

function tempFile(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'gce-protected-')), 'pipeline.yml');
  writeFileSync(path, text);
  return path;
}

describe('protected variables', () => {
  it('withheld on an unprotected branch, warned per pipeline and per job', () => {
    const r = runCli([tempFile(WITH_DEPLOY), '--branch', 'feature/x', '--set-protected', 'GP_TOKEN=s3cr3t']);
    expect(r.code).toBe(0);
    expect(r.out).toContain(PIPELINE_WARNING);
    expect(r.out).toContain(JOB_WARNING);
    const a = analyze(WITH_DEPLOY, withToken('push', { branch: 'feature/x' }));
    expect(a.warnings).toContain(PIPELINE_WARNING);
    expect(a.warnings).toContain(JOB_WARNING);
    expect(job(a, 'deploy').variables.GP_TOKEN).toBeUndefined();
  });

  it('passed on a protected branch', () => {
    const r = analyze(WITH_DEPLOY, withToken('push', { branch: 'main' }));
    expect(r.warnings.filter((w) => /protected variable/i.test(w))).toEqual([]);
    expect(job(r, 'deploy').variables.GP_TOKEN).toBe('s3cr3t');
    const cli = runCli([tempFile(WITH_DEPLOY), '--branch', 'main', '--set-protected', 'GP_TOKEN=s3cr3t']);
    expect(cli.out).not.toMatch(/protected variable/i);
  });

  it('no job warning for an excluded job; tag description', () => {
    const text = STYLE + DEPLOY.replace('*rules_always', '*rules_release');
    const r = analyze(text, withToken('tag', { tag: 'foo' }));
    expect(r.warnings).toContain('Protected variable GP_TOKEN is not passed: tag foo is not protected.');
    expect(r.warnings.filter((w) => w.startsWith('deploy:'))).toEqual([]);
  });

  it('rules see a withheld variable as unset', () => {
    const text = `${STYLE}\ngated:\n  stage: deploy\n  rules: [{if: $GP_TOKEN}]\n  script: [echo gated]\n`;
    expect(job(analyze(text, withToken('push', { branch: 'feature/x' })), 'gated').included).toBe(false);
    expect(job(analyze(text, withToken('push', { branch: 'main' })), 'gated').included).toBe(true);
  });

  it('YAML default applies when withheld', () => {
    const text = `${STYLE}\ngated:\n  stage: deploy\n  variables: {GP_TOKEN: "dflt"}\n  rules: [{if: $GP_TOKEN == "dflt"}]\n  script: [echo gated]\n`;
    expect(job(analyze(text, withToken('push', { branch: 'feature/x' })), 'gated').included).toBe(true);
    expect(job(analyze(text, withToken('push', { branch: 'main' })), 'gated').included).toBe(false);
  });

  it('MR pipeline: only with setting and both branches protected', () => {
    const mr = (o: PresetOptions) => withToken('merge_request_event', { mrSource: 'release/1', protected: true, ...o });
    const without = mr({ mrTarget: 'main' });
    expect(withheldVariables(without)).toEqual(['GP_TOKEN']);
    expect(analyze(WITH_DEPLOY, without).warnings).toContain('Protected variable GP_TOKEN is not passed: merge request pipeline ' +
      '(needs both branches protected and the project setting, --mr-protected-access) is not protected.');
    expect(withheldVariables(mr({ mrTarget: 'main', mrProtectedAccess: true }))).toEqual([]);
    expect(job(analyze(WITH_DEPLOY, mr({ mrTarget: 'main', mrProtectedAccess: true })), 'deploy').variables.GP_TOKEN).toBe('s3cr3t');
    expect(withheldVariables(mr({ mrTarget: 'develop', mrProtectedAccess: true }))).toEqual(['GP_TOKEN']);
    expect(withheldVariables(mr({ mrTarget: 'main', mrProtectedAccess: true, protected: false }))).toEqual(['GP_TOKEN']);
  });

  it('child pipeline inherits protection', () => {
    const main = 'trig: {trigger: {include: child.yml, forward: {pipeline_variables: true}}}';
    const files = { 'local:child.yml': 'gated: {script: [\'echo $GP_TOKEN\'], rules: [{if: $GP_TOKEN}]}\nalways: {script: [\'curl $GP_TOKEN\']}' };
    const tree = (sc: Scenario) => evaluateTree(buildConfig(main, { files, scenario: sc }), sc, { files });
    const feature = job(tree(withToken('push', { branch: 'feature/x' })), 'trig').downstream!;
    expect(feature.scenario!.protectedVariables).toEqual(['GP_TOKEN']);
    expect(job(feature.result!, 'gated').included).toBe(false);
    expect(feature.result!.warnings).toContain('always: uses protected variable GP_TOKEN, which is empty in this pipeline (found by text search).');
    const mainBranch = job(tree(withToken('push', { branch: 'main' })), 'trig').downstream!;
    expect(job(mainBranch.result!, 'gated').included).toBe(true);
  });

  it('value never printed', () => {
    const file = tempFile(`${WITH_DEPLOY}\ngated:\n  stage: deploy\n  rules: [{if: $GP_TOKEN}]\n  script: [echo gated]\n`);
    const base = [file, '--branch', 'main', '--set-protected', 'GP_TOKEN=s3cr3t'];
    for (const extra of [['--trace'], ['--json'], ['--matrix', '--json']]) {
      const r = runCli([...base, ...extra]);
      expect(r.out, extra.join(' ')).not.toContain('s3cr3t');
      expect(r.out, extra.join(' ')).toContain(REDACTED);
    }
  });

  it('values derived from a protected value are not printed either', () => {
    const file = tempFile(`workflow:
  name: run $GP_TOKEN
  rules:
    - if: $CI_COMMIT_BRANCH
url_job:
  variables: {URL: "https://x/$GP_TOKEN"}
  script: [echo url]
`);
    const base = [file, '--branch', 'main', '--set-protected', 'GP_TOKEN=s3cr3t'];
    const trace = runCli([...base, '--trace']).out;
    expect(trace).toContain(`Name: run ${REDACTED}`);
    const json = JSON.parse(runCli([...base, '--json']).out);
    expect(json.result.workflow.name).toBe(`run ${REDACTED}`);
    expect(json.result.jobs[0].variables.URL).toBe(`https://x/${REDACTED}`);
    for (const extra of [['--trace'], ['--json'], ['--matrix'], ['--matrix', '--json']]) {
      expect(runCli([...base, ...extra]).out, extra.join(' ')).not.toContain('s3cr3t');
    }
  });

  it('usage error of --set-protected does not print the argument', () => {
    const r = runCli([tempFile(WITH_DEPLOY), '--set-protected', 's3cr3t']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('--set-protected: expected KEY=VALUE');
    expect(r.out).not.toContain('s3cr3t');
  });

  it('values shorter than 4 characters are redacted by key only', () => {
    const file = tempFile('abc_job: {script: [echo abc]}\n');
    const json = JSON.parse(runCli([file, '--branch', 'main', '--set-protected', 'SHORT=abc', '--json']).out);
    expect(json.scenario.userVariables.SHORT).toBe(REDACTED);
    expect(json.result.jobs[0].name).toBe('abc_job');
  });
});

describe('protected helpers', () => {
  it('jobUsesVariable: $NAME and ${NAME} in scripts, variables and rules; not a longer name', () => {
    expect(jobUsesVariable({ before_script: ['echo ${GP_TOKEN}'] }, [], 'GP_TOKEN')).toBe(true);
    expect(jobUsesVariable({ variables: { URL: 'x$GP_TOKEN' } }, [], 'GP_TOKEN')).toBe(true);
    expect(jobUsesVariable({ script: ['echo $GP_TOKEN_X'] }, [], 'GP_TOKEN')).toBe(false);
    expect(jobUsesVariable({ image: '$GP_TOKEN' }, [], 'GP_TOKEN')).toBe(false);
    expect(jobUsesVariable({}, [{ index: 0, evaluated: true, matched: false, text: 'if: $GP_TOKEN', clauses: [] }], 'GP_TOKEN')).toBe(true);
  });

  it('redact: names in variable maps, quoted values in expanded strings, deep copy', () => {
    const sc: Scenario = { ...makeScenario('push'), userVariables: { GP_TOKEN: 's3cr3t', OTHER: 'o' }, protectedVariables: ['GP_TOKEN'] };
    const value = { scenario: sc, jobs: [{ variables: { GP_TOKEN: 's3cr3t' }, yamlVariables: { GP_TOKEN: 's3cr3t' }, clause: { expanded: '"s3cr3t" == "s3cr3t"' } }] };
    const r = redact(value, sc);
    expect(r.scenario.userVariables).toEqual({ GP_TOKEN: REDACTED, OTHER: 'o' });
    expect(r.jobs[0]!.variables.GP_TOKEN).toBe(REDACTED);
    expect(r.jobs[0]!.yamlVariables.GP_TOKEN).toBe(REDACTED);
    expect(r.jobs[0]!.clause.expanded).toBe(`${REDACTED} == ${REDACTED}`);
    expect(sc.userVariables!.GP_TOKEN).toBe('s3cr3t');
    const two: Scenario = { ...sc, userVariables: { A: 's3cr3t-long', B: 'tect' }, protectedVariables: ['A', 'B'] };
    expect(redactText('a s3cr3t-long b tect c', two)).toBe(`a ${REDACTED} b ${REDACTED} c`);
    expect(redact({ expanded: '"s3cr3t-long" == "tect"', x: 's3cr3t-long/tect' }, two)).toEqual({ expanded: `${REDACTED} == ${REDACTED}`, x: `${REDACTED}/${REDACTED}` });
    const short: Scenario = { ...sc, userVariables: { ...sc.userVariables, S: 'abc' }, protectedVariables: ['GP_TOKEN', 'S'] };
    expect(redact({ s3cr3t: 'x/s3cr3t/abc', variables: { S: 'abc' } }, short)).toEqual({ s3cr3t: `x/${REDACTED}/abc`, variables: { S: REDACTED } });
  });

  it('redact: identifier fields are kept, except workflow.name and same-named entries of variable maps', () => {
    const sc: Scenario = { ...makeScenario('push'), userVariables: { T: 'main' }, protectedVariables: ['T'] };
    const value = {
      columns: [{ id: 'push:main', scenario: { ref: 'main', variables: { CI_COMMIT_BRANCH: 'main' } } }],
      jobs: [{ name: 'deploy_main', stage: 'main', needs: [{ job: 'main' }], dependencies: ['main'], reason: 'on main',
        variables: { id: 'main', name: 'x/main' }, yamlVariables: { job: 'main' }, parallel: { matrix: { kind: 'main' } } }],
      stages: ['main'], workflow: { name: 'run main' },
    };
    expect(redact(value, sc)).toEqual({
      columns: [{ id: 'push:main', scenario: { ref: 'main', variables: { CI_COMMIT_BRANCH: REDACTED } } }],
      jobs: [{ name: 'deploy_main', stage: 'main', needs: [{ job: 'main' }], dependencies: ['main'], reason: `on ${REDACTED}`,
        variables: { id: REDACTED, name: `x/${REDACTED}` }, yamlVariables: { job: REDACTED }, parallel: { matrix: { kind: REDACTED } } }],
      stages: ['main'], workflow: { name: `run ${REDACTED}` },
    });
  });
});

describe('protected values inside identifiers', () => {
  const file = () => tempFile(`stages: [unit_tests, deploy]
unit_tests:
  stage: unit_tests
  variables: {TARGET_URL: "https://x/$TARGET/$DEPLOY_ENV"}
  script: [echo unit]
deploy_main:
  stage: deploy
  needs: [unit_tests]
  rules: [{if: $CI_COMMIT_BRANCH == "main"}]
  script: [echo deploy]
`);
  const secrets = ['--set-protected', 'DEPLOY_ENV=test', '--set-protected', 'TARGET=main'];

  it('job and stage names stay intact in text and JSON', () => {
    const f = file();
    const text = runCli([f, '--branch', 'main', ...secrets]).out;
    expect(text).toMatch(/^unit_tests\s+unit_tests\s+on_success/m);
    expect(text).toMatch(/^deploy\s+deploy_main\s+on_success\s+needs unit_tests/m);
    const j = JSON.parse(runCli([f, '--branch', 'main', ...secrets, '--json']).out);
    expect(j.result.jobs.map((x: { name: string; stage: string }) => [x.name, x.stage])).toEqual([['unit_tests', 'unit_tests'], ['deploy_main', 'deploy']]);
    expect(j.result.jobs[1].needs[0].job).toBe('unit_tests');
    expect(j.result.jobs[0].variables.TARGET_URL).toBe(`https://x/${REDACTED}/${REDACTED}`);
    expect(j.scenario.userVariables).toEqual({ DEPLOY_ENV: REDACTED, TARGET: REDACTED });
  });

  it('matrix: text renders, JSON column ids are the cell keys, values stay hidden', () => {
    const f = file();
    const text = runCli([f, '--matrix', ...secrets]);
    expect(text.code).toBe(0);
    expect(text.out.split('\n')[0]).toMatch(/^JOB\s+push:main\s+push:feature/);
    expect(text.out).toMatch(/^unit_tests\s+●\s+●\s+✗(\s+●){3}$/m);
    const m = JSON.parse(runCli([f, '--matrix', '--json', ...secrets]).out);
    const ids = m.columns.map((c: { id: string }) => c.id);
    expect(ids[0]).toBe('push:main');
    for (const job of m.jobs) expect(Object.keys(job.cells)).toEqual(ids);
    expect(m.jobs.map((x: { name: string }) => x.name)).toEqual(['unit_tests', 'deploy_main']);
    expect(m.columns[0].scenario.userVariables).toEqual({ DEPLOY_ENV: REDACTED, TARGET: REDACTED });
  });
});

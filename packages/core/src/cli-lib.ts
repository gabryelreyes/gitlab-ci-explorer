// CLI harness (node only). `gce <file.yml> [options]` — see USAGE.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { envelope } from './contract.js';
import { allIncludes, evaluateTree, hasConfigError, PATH_SEP } from './downstream.js';
import { type ClauseTrace, type JobResult, type PipelineResult, type RuleTrace } from './evaluate/index.js';
import { extractGates } from './gates.js';
import { resolveConfig } from './include/resolve.js';
import type { NormalizedConfig, When } from './model.js';
import { normalizeConfig } from './normalize/index.js';
import { passedUserVariables, redact } from './protected.js';
import { makeScenario, PRESET_KINDS, type PresetKind, type PresetOptions, type Scenario } from './scenario/presets.js';
import { loadCiYaml } from './yaml/load.js';
import { VERSION } from './version.js';
import { expandString } from './vars/expand.js';

const USAGE = `usage: gce <.gitlab-ci.yml> [options]
  -p, --preset <kind>     ${PRESET_KINDS.join('|')} (alias: mr)   [push]
  -b, --branch <name>     branch (push/schedule/web/...)              [default branch]
  -t, --tag <name>        tag name
      --default-branch    CI_DEFAULT_BRANCH                           [main]
      --mr-source/--mr-target <branch>, --mr-labels a,b
      --open-mr           branch has an open MR (CI_OPEN_MERGE_REQUESTS)
      --protected / --new-branch
      --mr-protected-access  MR pipelines may get protected variables (project setting)
  -s, --set KEY=VALUE     project/pipeline variable (repeatable)
      --set-protected KEY=VALUE  protected variable: withheld on unprotected refs, value never printed
      --changed a,b       changed files for changes: (default: assume changed)
      --files a,b         repo files for exists: (default: assume exist)
      --override ID=bool  force a clause, e.g. unit-tests#2.changes=false
  -i, --input KEY=VALUE   pipeline input for spec:inputs (repeatable)
      --include-dir DIR   provide local include files (DIR = repository root)
      --server FQDN       GitLab server for CI_SERVER_* variables (default gitlab.example.com)
      --include KEY=PATH  provide one include file, e.g. project:grp/tpl:ci.yml=./ci.yml
                          (KEY: local:<path>, project:<group/proj>:<file>, remote:<url>,
                           template:<name>, component:<address>, artifact:<job>:<path>)
      --trace             show rule traces
      --gates             list gate variables
      --matrix            jobs × presets overview
      --json              machine-readable output (versioned, see JSON.md)
      --version           print the version`;

export interface CliResult { code: number; out: string }
export interface CliOutput { code: number; stream: 'stdout' | 'stderr'; text: string }

/** One CLI run as the process reports it: results (exit 0 and 1) on stdout, usage and file errors (exit 2) and internal
 *  errors (exit 3, an exception inside the tool) on stderr. */
export function cliMain(argv: string[], run: (argv: string[]) => CliResult = runCli): CliOutput {
  let r: CliResult;
  try { r = run(argv); } catch (e) { r = { code: 3, out: `internal error: ${e instanceof Error ? e.message : String(e)}` }; }
  return { code: r.code, stream: r.code >= 2 ? 'stderr' : 'stdout', text: r.out };
}

const list = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
/** `secret`: the argument may hold a protected value and is not repeated in the error. */
const kv = (arr: string[] | undefined, what: string, secret = false) => Object.fromEntries((arr ?? []).map((s) => {
  const i = s.indexOf('=');
  if (i <= 0) throw new Error(`${what}: expected KEY=VALUE${secret ? '' : `, got "${s}"`}`);
  return [s.slice(0, i), s.slice(i + 1)];
}));

export function runCli(argv: string[]): CliResult {
  let a;
  try {
    a = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        preset: { type: 'string', short: 'p', default: 'push' },
        branch: { type: 'string', short: 'b' }, tag: { type: 'string', short: 't' },
        'default-branch': { type: 'string' }, 'mr-source': { type: 'string' }, 'mr-target': { type: 'string' },
        'mr-labels': { type: 'string' }, 'open-mr': { type: 'boolean' }, protected: { type: 'boolean' },
        'new-branch': { type: 'boolean' }, set: { type: 'string', short: 's', multiple: true },
        'set-protected': { type: 'string', multiple: true }, 'mr-protected-access': { type: 'boolean' },
        changed: { type: 'string' }, files: { type: 'string' }, override: { type: 'string', multiple: true },
        input: { type: 'string', short: 'i', multiple: true }, 'include-dir': { type: 'string' }, include: { type: 'string', multiple: true },
        server: { type: 'string' },
        trace: { type: 'boolean' }, gates: { type: 'boolean' }, matrix: { type: 'boolean' }, json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
      },
    });
  } catch (e) {
    return { code: 2, out: `${(e as Error).message}\n${USAGE}` };
  }
  const { values: o, positionals } = a;
  if (o.help) return { code: 0, out: USAGE };
  if (o.version) return { code: 0, out: VERSION };
  if (positionals.length !== 1) return { code: 2, out: USAGE };

  let text: string;
  try { text = readFileSync(positionals[0]!, 'utf8'); } catch (e) { return { code: 2, out: (e as Error).message }; }

  const kind = (o.preset === 'mr' ? 'merge_request_event' : o.preset) as PresetKind;
  if (!PRESET_KINDS.includes(kind)) return { code: 2, out: `unknown preset ${o.preset}\n${USAGE}` };
  const opts: PresetOptions = {
    branch: o.branch, tag: o.tag, defaultBranch: o['default-branch'], mrSource: o['mr-source'], mrTarget: o['mr-target'],
    mrLabels: list(o['mr-labels']), openMr: o['open-mr'], protected: o.protected, newBranch: o['new-branch'], server: o.server,
    mrProtectedAccess: o['mr-protected-access'],
  };
  let scenario: Scenario;
  let files: Record<string, string> = {};
  try {
    const secrets = kv(o['set-protected'], '--set-protected', true);
    scenario = {
      ...makeScenario(kind, opts),
      userVariables: { ...kv(o.set, '--set'), ...secrets },
      ...(Object.keys(secrets).length ? { protectedVariables: Object.keys(secrets) } : {}),
      changedFiles: list(o.changed),
      repoFiles: list(o.files),
      overrides: Object.fromEntries(Object.entries(kv(o.override, '--override')).map(([k, v]) => [k, v === 'true'])),
      inputs: kv(o.input, '--input'),
    };
    files = { ...(o['include-dir'] ? readIncludeDir(o['include-dir']) : {}) };
    const vars = { ...scenario.variables, ...passedUserVariables(scenario) };
    for (const [k, path] of Object.entries(kv(o.include, '--include'))) files[expandString(k, vars)] = readFileSync(path, 'utf8');
  } catch (e) {
    return { code: 2, out: (e as Error).message };
  }
  const loaded = loadCiYaml(text, positionals[0]);
  const cfgFor = (sc: Scenario) => normalizeConfig(resolveConfig(loaded, { files, scenario: sc }));
  const cfg = cfgFor(scenario);

  if (o.gates) return { code: 0, out: o.json ? JSON.stringify(envelope('gates', { gates: extractGates(cfg) }), null, 2) : renderGates(cfg) };
  if (o.matrix) {
    const m = buildMatrix(cfgFor, opts, scenario, files);
    // Protected values never reach the output: text and JSON are rendered from the redacted model.
    const shown = redact(m, scenario);
    return { code: m.columns.some((c) => hasConfigError(c.result)) ? 1 : 0, out: o.json ? JSON.stringify(envelope('matrix', matrixBody(shown)), null, 2) : renderMatrix(shown) };
  }
  const result = evaluateTree(cfg, scenario, { files });
  const code = hasConfigError(result) ? 1 : 0;
  // Protected values never reach the output: text and JSON are rendered from the redacted model.
  const shown = redact({ scenario, result }, scenario);
  if (o.json) return { code, out: JSON.stringify(envelope('pipeline', shown), null, 2) };
  return { code, out: renderResult(shown.result, shown.scenario, !!o.trace) };
}

// ---------------------------------------------------------------------------- rendering

const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - s.length));

function table(rows: string[][]): string {
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : pad(c, w[i]!))).join('  ').trimEnd()).join('\n');
}

function sortJobs(jobs: JobResult[], stages: string[]): JobResult[] {
  return [...jobs].sort((x, y) => stages.indexOf(x.stage) - stages.indexOf(y.stage));
}

function notes(j: JobResult): string {
  if (!j.included) return `excluded: ${j.reason}`;
  const n: string[] = [];
  if (j.blocking) n.push('blocking');
  else if (j.allowFailure) n.push('allow_failure');
  if (j.startIn) n.push(`start_in ${j.startIn}`);
  if (j.needs) n.push(j.needs.length ? `needs ${j.needs.map((x) => x.job).join(',')}` : 'needs []');
  if (j.trigger) n.push(`trigger ${j.trigger.kind}${j.trigger.dynamic ? ' (dynamic)' : ''}`);
  n.push(j.reason);
  return n.join(' · ');
}

const mark = (r: RuleTrace) => (!r.evaluated ? '·' : r.matched ? '✓' : '✗');
const clause = (c: ClauseTrace) =>
  `${c.kind} ${c.source}${c.expanded && c.expanded !== c.source ? `  ⇒ ${c.expanded}` : ''} = ${c.result}` +
  `${c.note ? `  (${c.note})` : ''}${c.error ? `  [error: ${c.error}]` : ''}${c.warnings?.length ? `  [warn: ${c.warnings.join('; ')}]` : ''}`;

function ruleLines(rules: RuleTrace[], indent: string): string[] {
  return rules.map((r) => {
    const body = r.evaluated && r.clauses.length ? r.clauses.map(clause).join(' AND ') : r.text;
    return `${indent}#${r.index} ${mark(r)} ${body}${r.when ? `  → ${r.when}` : ''}`.trimEnd();
  });
}

function renderResult(r: PipelineResult, sc: Scenario, trace: boolean): string {
  const out: string[] = [];
  const ref = sc.refType === 'mr' ? `MR ${sc.ref} → ${sc.variables.CI_MERGE_REQUEST_TARGET_BRANCH_NAME}` : `${sc.refType} ${sc.ref}`;
  const unresolved = allIncludes(r).filter((i) => !i.resolved && !i.skipped && !i.error);
  if (unresolved.length) {
    out.push(`⚠ standalone mode: no GitLab access — ${unresolved.length} include(s) not resolved, results may miss jobs (provide them with --include-dir / --include)`);
  }
  const reason = r.notCreatedReason ?? r.workflow.reason;
  out.push(`Pipeline: ${r.created ? 'CREATED' : 'NOT CREATED'} — ${reason}   [${sc.source} · ${ref}]`);
  if (r.workflow.name) out.push(`Name: ${r.workflow.name}`);
  if (trace && r.workflow.rules.length) out.push('workflow:', ...ruleLines(r.workflow.rules, '  '));
  out.push('');
  out.push(...jobTable(r, ''));
  if (trace) {
    out.push('', 'Trace:');
    for (const j of sortJobs(r.jobs, r.stages)) {
      out.push(`  ${j.name}`);
      if (j.trace.mode === 'rules') out.push(...ruleLines(j.trace.rules, '    '));
      else {
        for (const c of j.trace.only ?? []) out.push(`    only${j.trace.defaultOnly ? ' (default)' : ''}: ${clause(c)}`);
        for (const c of j.trace.except ?? []) out.push(`    except: ${clause(c)}`);
      }
    }
  }
  if (r.errors.length) out.push('', 'Errors:', ...r.errors.map((e) => `  ✗ ${e}`));
  if (r.warnings.length) out.push('', 'Warnings:', ...r.warnings.map((w) => `  ! ${w}`));
  return out.join('\n');
}

function jobTable(r: PipelineResult, indent: string): string[] {
  const rows = [['STAGE', 'JOB', 'WHEN', 'NOTES']];
  for (const j of sortJobs(r.jobs, r.stages)) rows.push([j.stage, j.name, j.included ? j.when : '—', notes(j)]);
  const out = table(rows).split('\n').map((l) => indent + l);
  for (const j of sortJobs(r.jobs, r.stages)) {
    const d = j.downstream;
    if (!d) continue;
    const head = `${indent}⤷ child pipeline of ${j.name}: `;
    if (d.error || !d.result) { out.push('', `${head}NOT CREATED — ${d.error}`); continue; }
    const c = d.result;
    out.push('', `${head}${c.created ? 'CREATED' : 'NOT CREATED'} — ${c.notCreatedReason ?? c.workflow.reason}   [parent_pipeline]`);
    out.push(...jobTable(c, `${indent}    `));
    for (const e of c.errors) out.push(`${indent}    ✗ ${e}`);
    for (const w of c.warnings) out.push(`${indent}    ! ${w}`);
  }
  return out;
}

function renderGates(cfg: NormalizedConfig): string {
  const rows = [['VARIABLE', 'KIND', 'YAML', 'COMPARED WITH', 'USED BY']];
  for (const g of extractGates(cfg)) {
    const cmp = [...g.values.map((v) => JSON.stringify(v)), ...g.patterns, ...g.comparedWith.map((v) => `$${v}`), ...(g.nullCompared ? ['null'] : []), ...(g.truthiness ? ['(set?)'] : [])];
    rows.push([g.name, g.predefined ? 'predef' : 'custom', g.yamlValue ?? '', cmp.join(' '), g.usedBy.join(', ')]);
  }
  return table(rows);
}

const CELL: Record<string, string> = { on_success: '●', manual: 'M', delayed: 'D', always: 'A', on_failure: 'F' };

export interface MatrixColumn { id: string; scenario: Scenario; result: PipelineResult }
export type CellStatus = 'runs' | 'excluded' | 'absent';
export interface MatrixCell { status: CellStatus; when?: When; blocking?: boolean; reason?: string }
export interface MatrixRow { name: string; stage: string; cells: Record<string, MatrixCell> }
export interface Matrix { columns: MatrixColumn[]; rows: MatrixRow[] }

/** Errors of the pipeline and of the child pipelines of its included trigger jobs, prefixed with the trigger job path. */
function allErrors(r: PipelineResult, prefix = ''): string[] {
  return [...r.errors.map((e) => prefix + e), ...r.jobs.flatMap((j) => {
    if (!j.included || !j.downstream) return [];
    const p = prefix + j.name + PATH_SEP;
    return j.downstream.error !== undefined ? [p + j.downstream.error] : j.downstream.result ? allErrors(j.downstream.result, p) : [];
  })];
}

function matrixBody(m: Matrix) {
  return {
    columns: m.columns.map((c) => ({
      id: c.id, scenario: c.scenario, created: c.result.created,
      ...(c.result.created ? {} : { notCreatedKind: c.result.notCreatedKind, notCreatedReason: c.result.notCreatedReason }),
      configError: hasConfigError(c.result), errors: allErrors(c.result), warnings: c.result.warnings,
    })),
    jobs: m.rows.map((r) => ({ name: r.name, stage: r.stage, cells: r.cells })),
  };
}

export function buildMatrix(cfgFor: (sc: Scenario) => NormalizedConfig, o: PresetOptions, base: Scenario, files: Record<string, string>): Matrix {
  const def = o.defaultBranch ?? 'main';
  const cols: [string, Scenario][] = [
    [`push:${def}`, makeScenario('push', { ...o, branch: def })],
    ['push:feature', makeScenario('push', { ...o, branch: o.branch && o.branch !== def ? o.branch : 'feature/x' })],
    ['mr', makeScenario('merge_request_event', { ...o, mrSource: o.mrSource ?? 'feature/x' })],
    ['tag', makeScenario('tag', { ...o, tag: o.tag ?? 'v1.0.0' })],
    // Branch columns: a --tag would turn any non-push preset into a tag pipeline.
    ['schedule', makeScenario('schedule', { ...o, branch: def, tag: undefined })],
    ['web', makeScenario('web', { ...o, branch: def, tag: undefined })],
  ];
  const columns = cols.map(([id, s]) => {
    const scenario = { ...s, userVariables: base.userVariables, protectedVariables: base.protectedVariables, changedFiles: base.changedFiles, repoFiles: base.repoFiles, overrides: base.overrides, inputs: base.inputs };
    return { id, scenario, result: evaluateTree(cfgFor(scenario), scenario, { files }) };
  });
  const cfg = cfgFor(base);
  // Union: include:rules can add/remove jobs per column.
  const seen = new Map<string, JobResult>();
  for (const c of columns) for (const j of c.result.jobs) if (!seen.has(j.name)) seen.set(j.name, j);
  const stages = [...new Set([...cfg.stages, ...columns.flatMap((c) => c.result.stages)])];
  const rows = sortJobs([...seen.values()], stages).map(({ name, stage }) => {
    const cells: Record<string, MatrixCell> = {};
    for (const c of columns) {
      const j = c.result.jobs.find((x) => x.name === name);
      cells[c.id] = !j ? { status: 'absent', reason: 'not in the configuration of this column' }
        : j.included ? { status: 'runs', when: j.when, blocking: j.blocking, reason: j.reason }
        : { status: 'excluded', when: j.when, reason: j.reason };
    }
    return { name, stage, cells };
  });
  return { columns, rows };
}

function renderMatrix(m: Matrix): string {
  const ok = (c: MatrixColumn) => c.result.created;
  const rows = [['JOB', ...m.columns.map((c) => `${c.id}${ok(c) ? '' : '✗'}`)]];
  for (const r of m.rows) {
    rows.push([r.name, ...m.columns.map((c) => {
      const cell = r.cells[c.id]!;
      if (!ok(c)) return '✗';
      return cell.status === 'absent' ? '–' : cell.status === 'runs' ? (CELL[cell.when!] ?? '?') + (cell.blocking ? '!' : '') : '·';
    })]);
  }
  const why = [
    ...m.columns.filter((c) => !ok(c)).map((c) => `✗ ${c.id}: ${c.result.notCreatedReason}`),
    // Errors of created columns (child pipelines): the cells alone would not show why the exit code is 1.
    ...m.columns.filter(ok).flatMap((c) => allErrors(c.result).map((e) => `✗ ${c.id}: ${e}`)),
    ...[...new Set(m.columns.flatMap((c) => c.result.warnings))].map((w) => `! ${w}`),
  ];
  const legend = '● on_success  M manual (M! blocking)  D delayed  A always  F on_failure  · excluded  – not in config  ✗ pipeline not created';
  return [table(rows), '', ...(why.length ? [...why, ''] : []), legend].join('\n');
}

/** Every .yml/.yaml under DIR as `local:<relative path>`. */
function readIncludeDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (e.name !== '.git' && e.name !== 'node_modules') walk(p); } else if (/\.ya?ml$/i.test(e.name)) {
        out[`local:${relative(dir, p).split('\\').join('/')}`] = readFileSync(p, 'utf8');
      }
    }
  };
  walk(dir);
  return out;
}

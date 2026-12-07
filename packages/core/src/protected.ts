// Protected variables: passed only to pipelines of protected refs (Ci::Pipeline#protected_ref?); their values never
// appear in output.
import type { RuleTrace } from './evaluate/index.js';
import type { Scenario } from './scenario/presets.js';
import { isPlainObject } from './util/merge.js';

export const REDACTED = '[protected]';

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pipeline gets protected variables. MR pipelines: project setting on and source and target branch protected. */
export function isProtectedRef(sc: Scenario): boolean {
  const v = sc.variables;
  if (sc.refType !== 'mr') return v.CI_COMMIT_REF_PROTECTED === 'true';
  return sc.mrProtectedAccess === true && v.CI_MERGE_REQUEST_SOURCE_BRANCH_PROTECTED === 'true' &&
    v.CI_MERGE_REQUEST_TARGET_BRANCH_PROTECTED === 'true';
}

/** Protected variables the pipeline does not get. */
export function withheldVariables(sc: Scenario): string[] {
  if (isProtectedRef(sc)) return [];
  const user = sc.userVariables ?? {};
  return (sc.protectedVariables ?? []).filter((n) => n in user);
}

/** User variables the pipeline gets (protected ones removed on an unprotected ref). */
export function passedUserVariables(sc: Scenario): Record<string, string> {
  const withheld = new Set(withheldVariables(sc));
  return Object.fromEntries(Object.entries(sc.userVariables ?? {}).filter(([k]) => !withheld.has(k)));
}

/** `<ref description> is not protected` for the pipeline warning. */
export function refDescription(sc: Scenario): string {
  if (sc.refType === 'mr') return 'merge request pipeline (needs both branches protected and the project setting, --mr-protected-access)';
  return `${sc.refType} ${sc.ref}`;
}

/** Textual search for `$NAME` / `${NAME}` in the job's scripts, variables and rules. */
export function jobUsesVariable(raw: Record<string, unknown>, rules: RuleTrace[], name: string): boolean {
  const n = escapeRegExp(name);
  const re = new RegExp(`\\$(?:${n}\\b|\\{${n}\\})`);
  const text = JSON.stringify([raw.script, raw.before_script, raw.after_script, raw.variables, rules.map((r) => r.text)]);
  return re.test(text);
}

const VARIABLE_MAPS = new Set(['userVariables', 'variables', 'yamlVariables']);
/** Shorter protected values are redacted by key only (replacing e.g. "true" everywhere would mangle the output). */
const MIN_SEARCHED_LENGTH = 4;

/** Identifier fields (and lists of identifiers): GitLab does not expand variables there, so a protected value inside one
 *  is a coincidence (`main`, `test`); replacing it would break the references between them (cell keys, needs, stages).
 *  `workflow.name` is expanded by GitLab and stays redacted, and so do entries of maps keyed by variable name. */
const IDENTIFIERS = new Set(['id', 'name', 'stage', 'job', 'status', 'when', 'kind', 'notCreatedKind', 'ref']);
const IDENTIFIER_LISTS = new Set(['stages', 'dependencies', 'missingNeeds']);
const NAMED_VALUES = new Set([...VARIABLE_MAPS, 'matrix', 'inputs']);
const isIdentifier = (key: string | undefined, parent: string | undefined) => key !== undefined && IDENTIFIERS.has(key) &&
  !(parent !== undefined && NAMED_VALUES.has(parent)) && !(key === 'name' && parent === 'workflow');

const protectedValues = (sc: Scenario): string[] =>
  (sc.protectedVariables ?? []).map((n) => sc.userVariables?.[n]).filter((v): v is string => !!v);

/** Replaces every occurrence of the values in one pass (longest first), so a value inside REDACTED is never touched. */
function replacer(values: string[]): (s: string) => string {
  if (!values.length) return (s) => s;
  const re = new RegExp([...values].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'), 'g');
  return (s) => s.replace(re, REDACTED);
}

const searched = (sc: Scenario) => protectedValues(sc).filter((v) => v.length >= MIN_SEARCHED_LENGTH);

/** Every occurrence of a protected value (at least MIN_SEARCHED_LENGTH characters) in rendered text becomes REDACTED. */
export function redactText(text: string, sc: Scenario): string {
  return replacer(searched(sc))(text);
}

/** Deep copy of `value` with the values of the scenario's protected variables replaced by REDACTED: by name in variable
 *  maps, quoted in `expanded` expressions, and inside every string (values of at least MIN_SEARCHED_LENGTH characters)
 *  except identifier fields (IDENTIFIERS, IDENTIFIER_LISTS; keys are kept too). */
export function redact<T>(value: T, sc: Scenario): T {
  const names = sc.protectedVariables ?? [];
  const values = protectedValues(sc);
  const inText = replacer(searched(sc));
  const inExpanded = replacer([...values.map((v) => JSON.stringify(v)), ...searched(sc)]);
  const walk = (x: unknown, key?: string, parent?: string): unknown => {
    if (Array.isArray(x)) return key !== undefined && IDENTIFIER_LISTS.has(key) ? [...x] : x.map((e) => walk(e));
    if (isPlainObject(x)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(x)) out[k] = walk(v, k, key);
      if (key !== undefined && VARIABLE_MAPS.has(key)) for (const n of names) if (n in out) out[n] = REDACTED;
      return out;
    }
    if (typeof x !== 'string') return x;
    if (isIdentifier(key, parent)) return x;
    return key === 'expanded' ? inExpanded(x) : inText(x);
  };
  return walk(value) as T;
}

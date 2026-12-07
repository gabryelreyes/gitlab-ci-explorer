# JSON output (`--json`)

Machine-readable output of the CLI. Fields listed as **contract** below are stable: within `0.2.x` they are only added to, never renamed or removed. A breaking change bumps `schemaVersion` and the minor version. **Fields not listed here are informative and may change in any release** (for example `trace`, clause details, `includes`, `stages`, `workflow`, `invalidConfig`, `notCreatedKind` and the predefined variables in `scenario`).

Errors and warnings are plain strings; their wording is informative. The exit code, `created` and `notCreatedReason` are the contract (exit codes: see the README).

## Envelope (contract)

Every output is one JSON object:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | integer | `1`; raised on a breaking change |
| `tool` | object | `{ "name": "gitlab-ci-explorer", "version": string }` |
| `kind` | string | `"pipeline"` (`--json`), `"matrix"` (`--matrix --json`) or `"gates"` (`--gates --json`) |

## `kind: "pipeline"`

Fields besides the envelope: `scenario` (informative: the evaluated scenario, with protected values replaced by `[protected]`) and `result`.

`result` (contract):

| Field | Type | Meaning |
| --- | --- | --- |
| `created` | boolean | the pipeline is created |
| `notCreatedReason` | string, only when `created` is `false` | why, e.g. `workflow rule #0 → when: never`, `no jobs left (rules excluded all jobs)`, `needs error` |
| `errors` | string[] | configuration errors GitLab would refuse the pipeline for |
| `warnings` | string[] | non-fatal findings (unprovided includes, protected variables not passed, placeholder SHA, ...) |
| `jobs` | object[] | one entry per job, see below (excluded jobs included) |

`notCreatedKind` (informative) tells the cause: `"workflow"` (a `workflow:rules` entry refused it), `"no-jobs"` (no job is left) or `"error"` (GitLab would reject the configuration).

Job (contract):

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | job name; `job 1/3` for `parallel`, `job: [v1, v2]` for `parallel:matrix` |
| `stage` | string | stage |
| `included` | boolean | the job is in the pipeline |
| `when` | string | `on_success`, `manual`, `delayed`, `always`, `on_failure` or `never` |
| `blocking` | boolean | a manual job that is not `allow_failure` (blocks the pipeline) |
| `reason` | string | why the job is included or excluded |
| `needs` | object[] \| absent | `needs:` of the job; each entry has `job` (string, contract) |
| `downstream` | object \| absent | child pipeline of a `trigger:include` job; `downstream.result` (contract) has the same shape as `result`, and its jobs the same fields |

## `kind: "matrix"`

| Field | Type | Meaning |
| --- | --- | --- |
| `columns` | object[] | one per pipeline type, in this order: `push:<default branch>`, `push:feature`, `mr`, `tag`, `schedule`, `web` |
| `jobs` | object[] | one per job over all columns |

Column (contract):

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | column id |
| `scenario` | object | the column's scenario (informative content) |
| `created` | boolean | the pipeline of this column is created |
| `notCreatedReason` | string, only when `created` is `false` | why |
| `errors` | string[] | errors of the pipeline; errors of child pipelines are prefixed `<trigger job> › ` |
| `warnings` | string[] | warnings of the pipeline |

Matrix job (contract): `name` (string), `stage` (string), `cells` (object keyed by column id).

Cell (contract):

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | string | `"runs"`, `"excluded"` or `"absent"` |
| `when` | string, optional | as for a pipeline job |
| `blocking` | boolean, optional | as for a pipeline job |
| `reason` | string | why; `not in the configuration of this column` for `"absent"` (for example the job comes from an `include:rules` that does not match in that column) |

In a column whose pipeline is not created, the per-job evaluation is still given for diagnosis; read `created` first.

## `kind: "gates"`

`gates`: the gate variables found in the configuration (`name`, `predefined`, `yamlValue`, `values`, `patterns`, `comparedWith`, `nullCompared`, `truthiness`, `usedBy`). Not part of the contract beyond the envelope and the `gates` key.

## Protected variables and redaction

Values of variables passed with `--set-protected` never appear in the output: a protected name is shown with `[protected]` as its value, and every protected value of 4 or more characters is replaced by `[protected]` inside any output string (derived values included). Values shorter than 4 characters are not hidden inside derived strings. Rules are evaluated with the real value.

Values given with `--set` are printed as given. Pass placeholders for secrets, or use `--set-protected`.

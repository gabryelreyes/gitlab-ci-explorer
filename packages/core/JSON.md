# JSON output (`--json`)

Machine-readable output of the CLI. Fields listed as **contract** below are stable: within `0.2.x` they are only added to, never renamed or removed. A breaking change bumps `schemaVersion` and the minor version. **Fields not listed here are informative and may change in any release** (for example `trace`, clause details, `includes`, `stages`, `workflow`, `invalidConfig` and the predefined variables in `scenario`).

Errors, warnings and `notCreatedReason` are plain strings; their wording is informative. To classify a result use the exit code, `created`, `notCreatedKind` and, in the matrix, `configError` (exit codes: see the README; the JSON is written to stdout for exit `0` and `1`).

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
| `notCreatedKind` | string, only when `created` is `false` | the cause: `"workflow"` (a `workflow:rules` entry refused it), `"no-jobs"` (no job is left) or `"error"` (GitLab would reject the configuration) |
| `notCreatedReason` | string, only when `created` is `false` | why, in words (informative), e.g. `workflow rule #0 → when: never`, `no jobs left (rules excluded all jobs)`, `needs error`; classify with `notCreatedKind` |
| `errors` | string[] | messages GitLab would give: configuration errors, and for a pipeline that is not created also the not-created message (e.g. `Pipeline filtered out by workflow rules.`); tell them apart with `notCreatedKind` |
| `warnings` | string[] | non-fatal findings (unprovided includes, protected variables not passed, placeholder SHA, ...) |
| `jobs` | object[] | one entry per job, see below (excluded jobs included) |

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
| `downstream` | object \| absent | child pipeline of a `trigger:include` job; `downstream.result` (contract) has the same shape as `result`, and its jobs the same fields; `downstream.error` (string, contract) instead of `result` when the child pipeline cannot be evaluated (e.g. the maximum nesting depth is reached), which is a configuration error |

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
| `notCreatedKind` | string, only when `created` is `false` | `"workflow"`, `"no-jobs"` or `"error"`, as for a pipeline |
| `notCreatedReason` | string, only when `created` is `false` | why, in words (informative) |
| `configError` | boolean | GitLab would refuse the configuration in this column (child pipelines included); any column with `true` makes the exit code `1` |
| `errors` | string[] | messages of the pipeline as for a pipeline `errors`; errors of child pipelines are prefixed `<trigger job> › ` |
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

Values of variables passed with `--set-protected` never appear in the output: a protected name is shown with `[protected]` as its value, and every protected value of 4 or more characters is replaced by `[protected]` inside any output string (derived values included), except identifier fields where GitLab does not expand variables (`id`, `name` of jobs and matrix rows, `stage`, `stages`, `job`, `status`, `when`, `kind`, `notCreatedKind`, `ref`, object keys): a protected value `main` leaves the column id `push:main` intact. Values shorter than 4 characters are not hidden inside derived strings. Rules are evaluated with the real value.

Values given with `--set` are printed as given. Pass placeholders for secrets, or use `--set-protected`.

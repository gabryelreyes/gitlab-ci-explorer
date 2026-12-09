# Changelog

## 0.2.0

- CLI: exit codes `0` (evaluated without configuration error), `1` (GitLab would refuse the configuration, child pipelines included), `2` (usage or file error) and `3` (internal error). Output of exit `0` and `1` goes to stdout. A pipeline with include files that were not provided does not raise exit code 1; its errors are listed with a warning. The matrix exits 1 if any column has a configuration error.
- CLI: the reason a pipeline is not created is reported (workflow rule, no jobs left, error); a pipeline refused by a `needs` error reads `NOT CREATED — needs error`. The matrix keeps `✗` in such a column and lists the reason below the table, followed by the errors of created columns (child pipelines included) and each warning once.
- CLI: versioned JSON output (`schemaVersion` 1) for pipeline, matrix and gates, documented in `packages/core/JSON.md`; only documented fields are stable. `notCreatedKind` and the matrix column field `configError` tell a refused pipeline from a configuration error. `--version`.
- CLI: single-file bundle `gce-<version>.mjs` (Node >= 20) with `SHA256SUMS`, published by the release workflow on a `v*` tag.
- Components: `--server <fqdn[:port]>` sets `CI_SERVER_*` and `CI_API_V4_URL`; `--include` keys for components may be written as in the file (`component:$CI_SERVER_FQDN/...`); `$[[ component.* ]]` is supported, `component.sha` gets a placeholder SHA with a warning.
- Protected variables: `--set-protected KEY=VALUE` and `--mr-protected-access`. Withheld on unprotected refs (and on MR pipelines unless the project setting is modelled and both branches are protected), with a warning naming the variable and the jobs that use it. Child pipelines inherit the protection state. Values are never printed (`[protected]`), also in derived strings and in share links of the web UI, which has a "protected" checkbox per variable.
- Acceptance fixtures and tests for a style-guide pipeline.
- Licence: MIT.

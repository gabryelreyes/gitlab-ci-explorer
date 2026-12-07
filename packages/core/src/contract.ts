// Versioned envelope of the machine-readable CLI output (see JSON.md).
import { VERSION } from './version.js';

export const SCHEMA_VERSION = 1;

export function envelope<K extends 'pipeline' | 'matrix' | 'gates', B extends object>(kind: K, body: B): { schemaVersion: 1; tool: { name: 'gitlab-ci-explorer'; version: string }; kind: K } & B {
  return { schemaVersion: SCHEMA_VERSION, tool: { name: 'gitlab-ci-explorer', version: VERSION }, kind, ...body };
}

/** Documented fields of the JSON output (JSON.md mirrors this list); other fields are informative and may change. */
export const CONTRACT_FIELDS = {
  envelope: ['schemaVersion', 'tool', 'kind'],
  pipelineResult: ['created', 'notCreatedKind', 'notCreatedReason', 'errors', 'warnings', 'jobs'],
  job: ['name', 'stage', 'included', 'when', 'blocking', 'reason', 'needs', 'downstream'],
  need: ['job'],
  downstream: ['result', 'error'],
  matrixColumn: ['id', 'scenario', 'created', 'notCreatedKind', 'notCreatedReason', 'configError', 'errors', 'warnings'],
  matrixJob: ['name', 'stage', 'cells'],
  matrixCell: ['status', 'when', 'blocking', 'reason'],
} as const;

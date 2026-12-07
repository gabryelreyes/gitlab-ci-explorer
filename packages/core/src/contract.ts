// Versioned envelope of the machine-readable CLI output (see JSON.md).
import { VERSION } from './version.js';

export const SCHEMA_VERSION = 1;

export function envelope<K extends 'pipeline' | 'matrix' | 'gates', B extends object>(kind: K, body: B): { schemaVersion: 1; tool: { name: 'gitlab-ci-explorer'; version: string }; kind: K } & B {
  return { schemaVersion: SCHEMA_VERSION, tool: { name: 'gitlab-ci-explorer', version: VERSION }, kind, ...body };
}

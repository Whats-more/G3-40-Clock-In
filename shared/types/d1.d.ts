import type {
  D1Database as CF_D1Database,
  D1ExecResult as CF_D1ExecResult,
  D1PreparedStatement as CF_D1PreparedStatement,
  D1Result as CF_D1Result,
} from '@cloudflare/workers-types';

declare global {
  type D1Database = CF_D1Database;
  type D1Result<T = Record<string, unknown>> = CF_D1Result<T>;
  type D1PreparedStatement = CF_D1PreparedStatement;
  type D1ExecResult = CF_D1ExecResult;
}

export {};

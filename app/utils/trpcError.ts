import { TRPCClientError } from '@trpc/client';

export function getTrpcErrorCode(error: unknown): string | null {
  if (error instanceof TRPCClientError) {
    const code = (error.data as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

export function getTrpcErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof TRPCClientError && error.message.trim().length > 0) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

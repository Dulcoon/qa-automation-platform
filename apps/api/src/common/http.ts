import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type {
  ApiErrorCode,
  ApiErrorDetail,
  ApiErrorResponse,
  ApiSuccessResponse,
} from '@qa-platform/shared-types';

export function newRequestId(): string {
  return `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function okResponse<T>(data: T, requestId = newRequestId()): ApiSuccessResponse<T> {
  return {
    data,
    meta: { requestId },
  };
}

export function errorResponse(
  code: ApiErrorCode,
  message: string,
  requestId = newRequestId(),
  details?: ApiErrorDetail[],
): ApiErrorResponse {
  return {
    error: {
      code,
      message,
      ...(details && details.length > 0 ? { details } : {}),
      requestId,
    },
  };
}

export function parseOrThrow<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } } },
  input: unknown,
): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    const details: ApiErrorDetail[] = res.error.issues.map((issue) => ({
      field: issue.path.map(String).join('.') || undefined,
      reason: issue.message,
    }));
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: details[0]?.reason ?? 'Request validation failed.',
      details,
    });
  }
  return res.data;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const requestId = req.requestId ?? newRequestId();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null && 'code' in body && 'message' in body) {
        const typed = body as { code: ApiErrorCode; message: string; details?: ApiErrorDetail[] };
        res.status(status).json(errorResponse(typed.code, typed.message, requestId, typed.details));
        return;
      }
      const msg =
        typeof body === 'string'
          ? body
          : typeof body === 'object' && body !== null && 'message' in body
            ? String((body as { message: unknown }).message)
            : exception.message;
      const code: ApiErrorCode =
        status === 401
          ? 'UNAUTHENTICATED'
          : status === 403
            ? 'WORKSPACE_ACCESS_DENIED'
            : status === 404
              ? 'PROJECT_NOT_FOUND'
              : 'VALIDATION_ERROR';
      res.status(status).json(errorResponse(code, msg, requestId));
      return;
    }

    const pgCode =
      typeof exception === 'object' && exception !== null && 'code' in exception
        ? String((exception as { code: unknown }).code)
        : undefined;
    if (pgCode === '23505') {
      res
        .status(HttpStatus.CONFLICT)
        .json(errorResponse('VALIDATION_ERROR', 'Resource with the same key/name already exists.', requestId));
      return;
    }

    console.error(`[${requestId}] Unhandled API error:`, exception instanceof Error ? exception.message : exception);
    res
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json(errorResponse('INTERNAL_ERROR', 'An unexpected internal error occurred.', requestId));
  }
}

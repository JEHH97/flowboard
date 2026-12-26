import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

/** Error with a stable machine-readable code for API clients. */
export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const badRequest = (message: string) =>
  new ApiError(400, "BAD_REQUEST", message);
export const unauthorized = (message: string) =>
  new ApiError(401, "UNAUTHORIZED", message);
export const forbidden = (message: string) =>
  new ApiError(403, "FORBIDDEN", message);
export const notFound = (message: string) =>
  new ApiError(404, "NOT_FOUND", message);
export const conflict = (message: string) =>
  new ApiError(409, "CONFLICT", message);
/** Phase 3d: archived content is read-only until restored. */
export const archivedCardConflict = () =>
  conflict("This card is archived. Restore it before making changes.");
export const archivedColumnConflict = () =>
  conflict("This column is archived. Restore it before making changes.");

interface ErrorBody {
  error: string;
  code: string;
  requestId: string;
}

const body = (
  request: FastifyRequest,
  code: string,
  message: string,
): ErrorBody => ({ error: message, code, requestId: request.id });

/**
 * One error shape for the whole API: { error, code, requestId }.
 * `error` stays a human-readable string for existing clients.
 */
export function errorHandler(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (error instanceof ApiError)
    return reply
      .code(error.statusCode)
      .send(body(request, error.code, error.message));

  const statusCode = error.statusCode ?? 500;
  if (statusCode === 429)
    return reply
      .code(429)
      .send(body(request, "RATE_LIMITED", "Too many requests"));
  if (statusCode >= 400 && statusCode < 500)
    return reply
      .code(statusCode)
      .send(
        body(
          request,
          error.code ?? "BAD_REQUEST",
          statusCode === 404 ? "Route not found" : error.message,
        ),
      );

  request.log.error({ err: error }, "Unhandled API error");
  return reply
    .code(500)
    .send(body(request, "INTERNAL_ERROR", "Internal server error"));
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(404).send(body(request, "NOT_FOUND", "Route not found"));
}

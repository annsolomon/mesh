export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (m, d) => new ApiError(400, 'BAD_REQUEST', m, d);
export const unauthorized = (m = 'Sign in required') => new ApiError(401, 'UNAUTHORIZED', m);
export const forbidden = (m = 'You do not have access to this resource') => new ApiError(403, 'FORBIDDEN', m);
export const notFound = (m = 'Not found') => new ApiError(404, 'NOT_FOUND', m);
export const conflict = (m, d) => new ApiError(409, 'CONFLICT', m, d);
export const unprocessable = (m, d) => new ApiError(422, 'UNPROCESSABLE', m, d);
export const tooMany = () => new ApiError(429, 'RATE_LIMITED', 'Too many requests, slow down');

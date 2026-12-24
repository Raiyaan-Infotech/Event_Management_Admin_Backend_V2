/**
 * Custom API Error Class
 */
class ApiError extends Error {
  constructor(message, statusCode = 500, errors = null) {
    if (typeof message === 'number') {
      const temp = message;
      message = statusCode;
      statusCode = temp;
    }
    super(typeof message === 'string' ? message : 'An error occurred');
    this.statusCode = typeof statusCode === 'number' ? statusCode : 500;
    this.errors = errors;
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }

  /** Extra fields for the answer beside `message`, e.g. { code: 'mobile_wait', retry_after: 40 }. */
  with(details) {
    this.details = details;
    return this;
  }

  static badRequest(message = 'Bad request', errors = null) {
    return new ApiError(message, 400, errors);
  }

  static unauthorized(message = 'Unauthorized') {
    return new ApiError(message, 401);
  }

  static forbidden(message = 'Forbidden') {
    return new ApiError(message, 403);
  }

  static notFound(message = 'Resource not found') {
    return new ApiError(message, 404);
  }

  static conflict(message = 'Conflict') {
    return new ApiError(message, 409);
  }

  static validationError(message = 'Validation failed', errors = null) {
    return new ApiError(message, 422, errors);
  }

  static internal(message = 'Internal server error') {
    return new ApiError(message, 500);
  }

  /**
   * The request was fine; the capability it needs is not connected.
   *
   * Distinct from 400 on purpose — telling somebody "bad request" when the
   * fault is a missing integration on our side sends them looking for a mistake
   * they did not make. Used where a payment provider is absent.
   */
  static serviceUnavailable(message = 'This is not available yet') {
    return new ApiError(message, 503);
  }
}

module.exports = ApiError;

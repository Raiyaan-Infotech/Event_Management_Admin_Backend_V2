const { isProductionLike } = require('../utils/env');
const { errorForLog } = require('../utils/logPrivacy');
const ApiError = require('../utils/apiError');

const errorHandler = (err, req, res, next) => {
  console.error('Error:', errorForLog(err));

  // Sequelize validation error
  if (err.name === 'SequelizeValidationError') {
    const errors = err.errors.map(e => ({
      field: e.path,
      message: e.message,
    }));
    return res.status(400).json({
      success: false,
      message: 'Validation error',
      errors,
    });
  }

  // Sequelize unique constraint error
  if (err.name === 'SequelizeUniqueConstraintError') {
    const errors = err.errors.map(e => ({
      field: e.path,
      message: `${e.path} already exists`,
    }));
    return res.status(400).json({
      success: false,
      message: 'Duplicate entry',
      errors,
    });
  }

  // Sequelize foreign key constraint error
  if (err.name === 'SequelizeForeignKeyConstraintError') {
    return res.status(400).json({
      success: false,
      message: 'Related record not found',
    });
  }

  // Sequelize / raw DB error (data truncated, out-of-range value, bad column,
  // etc.). The real error is logged above; never surface raw SQL to the client.
  // A database error while READING is the server's fault (timeout, overload), not bad
  // input: say so instead of "could not be saved" (2026-11-30 load test).
  const isDbError = err.name === 'SequelizeDatabaseError' || err.name === 'SequelizeBulkRecordError'
    || err.original?.code === 'WARN_DATA_TRUNCATED' || err.parent?.code === 'WARN_DATA_TRUNCATED';
  if (isDbError && (req.method === 'GET' || req.method === 'HEAD')) {
    return res.status(500).json({
      success: false,
      message: 'Something went wrong while loading this. Please try again.',
    });
  }
  if (
    err.name === 'SequelizeDatabaseError' ||
    err.name === 'SequelizeBulkRecordError' ||
    err.original?.code === 'WARN_DATA_TRUNCATED' ||
    err.parent?.code === 'WARN_DATA_TRUNCATED'
  ) {
    return res.status(400).json({
      success: false,
      message: 'Some values could not be saved. Please review the form and try again.',
    });
  }

  // Custom API error
  if (err.statusCode) {
    return res.status(err.statusCode).json({
      success: false,
      message: err.message,
      ...(err instanceof ApiError ? err.details : null),
      // Structured details some errors carry (e.g. the events blocking an availability change).
      ...(Array.isArray(err.errors) && err.errors.length ? { errors: err.errors } : {}),
    });
  }

  // Default server error
  res.status(500).json({
    success: false,
    message: isProductionLike()
      ? 'Internal server error'
      : err.message,
  });
};

module.exports = errorHandler;

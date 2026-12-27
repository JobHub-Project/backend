function notFoundMiddleware(_req, _res, next) {
  const error = new Error('Route not found');
  error.status = 404;
  next(error);
}

function errorMiddleware(error, _req, res, _next) {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
    ? error.status
    : 500;
  const message = status >= 500 ? 'Internal server error' : error.message || 'Request failed';

  if (status >= 500) {
    console.error(error);
  }

  res.status(status).json({
    success: false,
    error: { message },
  });
}

module.exports = { errorMiddleware, notFoundMiddleware };

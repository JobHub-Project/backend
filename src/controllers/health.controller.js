function createHealthController(database, logger = console) {
  return async function healthController(_req, res) {
    try {
      await database.query('SELECT 1');
      return res.status(200).json({
        success: true,
        status: 'ok',
        database: 'connected',
      });
    } catch (error) {
      logger.error('Database health check failed:', error);
      return res.status(503).json({
        success: false,
        status: 'unavailable',
        error: { message: 'Database unavailable' },
      });
    }
  };
}

module.exports = { createHealthController };

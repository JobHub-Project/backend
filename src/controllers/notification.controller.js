function createNotificationController(database) {
  async function listMine(req, res) {
    const userId = Number(req.user.sub);
    const [notificationsResult, unreadResult] = await Promise.all([
      database.query(
        `SELECT id, job_id, title, company, created_at, read_at
         FROM notifications
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 50`,
        [userId],
      ),
      database.query(
        `SELECT COUNT(*)::INTEGER AS unread_count
         FROM notifications
         WHERE user_id = $1 AND read_at IS NULL`,
        [userId],
      ),
    ]);

    return res.status(200).json({
      notifications: notificationsResult.rows,
      unreadCount: unreadResult.rows[0]?.unread_count || 0,
    });
  }

  async function markAllRead(req, res) {
    await database.query(
      `UPDATE notifications
       SET read_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND read_at IS NULL`,
      [Number(req.user.sub)],
    );
    return res.status(200).json({ success: true });
  }

  return { listMine, markAllRead };
}

module.exports = { createNotificationController };

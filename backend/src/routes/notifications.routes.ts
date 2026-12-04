import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { NotificationService } from '../services/notification.service.ts';

const router = Router();

// All notification routes strictly require authenticated user
router.use(requireAuth);

/**
 * GET /api/notifications
 * Query params:
 *  - limit: number (default 20, max 100)
 *  - offset: number (default 0)
 *  - unreadOnly: boolean (optional)
 */
router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 20;
    const offset = typeof req.query.offset === 'string' ? parseInt(req.query.offset, 10) : 0;
    const unreadOnly = req.query.unreadOnly === 'true';

    const result = await NotificationService.listNotifications(req.user.id, {
      limit,
      offset,
      unreadOnly,
    });

    res.json({ success: true, data: result });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Failed to retrieve notifications';
    res.status(500).json({ success: false, error: errorMsg });
  }
});

/**
 * GET /api/notifications/unread-count
 */
router.get('/unread-count', async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const unreadCount = await NotificationService.getUnreadCount(req.user.id);
    res.json({ success: true, data: { unreadCount } });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Failed to retrieve unread count';
    res.status(500).json({ success: false, error: errorMsg });
  }
});

/**
 * PATCH or POST /api/notifications/:id/read
 * Marks individual notification as read or unread
 */
const markReadHandler = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const isRead = req.body?.isRead !== undefined ? Boolean(req.body.isRead) : true;
    const updated = await NotificationService.markAsRead(req.user.id, req.params.id, isRead);

    if (!updated) {
      return res.status(404).json({ success: false, error: 'Notification not found or access denied' });
    }

    res.json({ success: true, data: updated });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Failed to update notification';
    res.status(500).json({ success: false, error: errorMsg });
  }
};

router.patch('/:id/read', markReadHandler);
router.post('/:id/read', markReadHandler);

/**
 * PATCH or POST /api/notifications/read-all (and /mark-all-read)
 * Marks all unread notifications as read for the authenticated user
 */
const markAllReadHandler = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const updatedCount = await NotificationService.markAllAsRead(req.user.id);
    res.json({ success: true, data: { updatedCount } });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Failed to mark all as read';
    res.status(500).json({ success: false, error: errorMsg });
  }
};

router.patch('/read-all', markAllReadHandler);
router.post('/read-all', markAllReadHandler);
router.patch('/mark-all-read', markAllReadHandler);
router.post('/mark-all-read', markAllReadHandler);

export default router;

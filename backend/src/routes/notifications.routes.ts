import { Router, Response, NextFunction } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth.middleware.ts';
import { requireAuthenticatedCsrf } from '../middleware/csrf.middleware.ts';
import { NotificationService } from '../services/notification.service.ts';
import { forwardRouteError } from '../middleware/error.middleware.ts';

const router = Router();

// All notification routes strictly require authenticated user and CSRF verification on mutations
router.use(requireAuth);
router.use(requireAuthenticatedCsrf);

/**
 * GET /api/notifications
 * Query params:
 *  - limit: number (default 20, max 100)
 *  - offset: number (default 0)
 *  - unreadOnly: boolean (optional)
 */
router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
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

    return res.json({ success: true, data: result });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve notifications.',
    });
  }
});

/**
 * GET /api/notifications/unread-count
 */
router.get('/unread-count', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const unreadCount = await NotificationService.getUnreadCount(req.user.id);
    return res.json({ success: true, data: { unreadCount } });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to retrieve unread count.',
    });
  }
});

/**
 * PATCH or POST /api/notifications/:id/read
 * Marks individual notification as read or unread
 */
const markReadHandler = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const isRead = req.body?.isRead !== undefined ? Boolean(req.body.isRead) : true;
    const updated = await NotificationService.markAsRead(req.user.id, req.params.id, isRead);

    if (!updated) {
      return res.status(404).json({ success: false, error: 'Notification not found or access denied' });
    }

    return res.json({ success: true, data: updated });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to update notification.',
    });
  }
};

router.patch('/:id/read', markReadHandler);
router.post('/:id/read', markReadHandler);

/**
 * PATCH or POST /api/notifications/read-all (and /mark-all-read)
 * Marks all unread notifications as read for the authenticated user
 */
const markAllReadHandler = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const updatedCount = await NotificationService.markAllAsRead(req.user.id);
    return res.json({ success: true, data: { updatedCount } });
  } catch (err: unknown) {
    return forwardRouteError(err, next, {
      defaultStatus: 500,
      fallbackMessage: 'Failed to mark all notifications as read.',
    });
  }
};

router.patch('/read-all', markAllReadHandler);
router.post('/read-all', markAllReadHandler);
router.patch('/mark-all-read', markAllReadHandler);
router.post('/mark-all-read', markAllReadHandler);

export default router;

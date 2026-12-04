import { getRawPgClient, executeTransaction } from '../db/index.ts';
import { AppNotification } from '../../../frontend/src/types/index.ts';

export type TransactionClient = Parameters<Parameters<typeof executeTransaction>[0]>[0];

export interface CreateNotificationParams {
  userId: string;
  type: string;
  title: string;
  message: string;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  sipExecutionId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface SIPSuccessNotificationParams {
  userId: string;
  sipExecutionId: string;
  instrumentName: string;
  symbol?: string | null;
  amount: string | number;
  quantity?: string | number;
  price?: string | number;
  frequency?: string | null;
  currency?: string | null;
  executionDate?: string | Date | null;
}

export interface SIPFailureNotificationParams {
  userId: string;
  sipExecutionId: string;
  instrumentName: string;
  symbol?: string | null;
  amount: string | number;
  failureReason?: string | null;
  failureMessage?: string | null;
  currency?: string | null;
}

export interface ListNotificationsOptions {
  limit?: number;
  offset?: number;
  unreadOnly?: boolean;
}

function formatAmount(amount: string | number, currency = 'INR'): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : amount;
  if (isNaN(num)) return `${currency} ${amount}`;
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  return `${symbol}${num.toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export class NotificationService {
  private static mapRowToNotification(row: Record<string, unknown>): AppNotification {
    const rawMetadata = row.metadata;
    let parsedMetadata: Record<string, unknown> | null = null;
    if (rawMetadata) {
      if (typeof rawMetadata === 'string') {
        try {
          const parsed = JSON.parse(rawMetadata);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedMetadata = parsed as Record<string, unknown>;
          }
        } catch {
          parsedMetadata = null;
        }
      } else if (typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)) {
        parsedMetadata = rawMetadata as Record<string, unknown>;
      }
    }

    return {
      id: String(row.id),
      userId: String(row.userId),
      type: String(row.type),
      title: String(row.title),
      message: String(row.message),
      isRead: Boolean(row.isRead),
      relatedEntityType: row.relatedEntityType ? String(row.relatedEntityType) : null,
      relatedEntityId: row.relatedEntityId ? String(row.relatedEntityId) : null,
      sipExecutionId: row.sipExecutionId ? String(row.sipExecutionId) : null,
      metadata: parsedMetadata,
      createdAt: String(row.createdAt),
      readAt: row.readAt ? String(row.readAt) : null,
    };
  }

  /**
   * Create a generic notification (accepts optional transaction client).
   * Idempotent when sipExecutionId and type match existing record.
   */
  static async createNotification(
    data: CreateNotificationParams,
    txClient?: TransactionClient
  ): Promise<AppNotification | null> {
    const client = txClient || (await getRawPgClient());

    const metadataStr = data.metadata ? JSON.stringify(data.metadata) : null;

    const res = await client.query(
      `INSERT INTO notifications (
        user_id,
        type,
        title,
        message,
        is_read,
        related_entity_type,
        related_entity_id,
        sip_execution_id,
        metadata,
        created_at
      ) VALUES ($1, $2, $3, $4, FALSE, $5, $6, $7, $8, NOW())
      ON CONFLICT (sip_execution_id, type) WHERE sip_execution_id IS NOT NULL
      DO NOTHING
      RETURNING 
        id,
        user_id as "userId",
        type,
        title,
        message,
        is_read as "isRead",
        related_entity_type as "relatedEntityType",
        related_entity_id as "relatedEntityId",
        sip_execution_id as "sipExecutionId",
        metadata,
        created_at as "createdAt",
        read_at as "readAt"`,
      [
        data.userId,
        data.type,
        data.title,
        data.message,
        data.relatedEntityType || null,
        data.relatedEntityId || null,
        data.sipExecutionId || null,
        metadataStr,
      ]
    );

    if (res.rows.length === 0) {
      // Conflict occurred, fetch existing notification for idempotency return
      if (data.sipExecutionId) {
        const existing = await client.query(
          `SELECT 
            id,
            user_id as "userId",
            type,
            title,
            message,
            is_read as "isRead",
            related_entity_type as "relatedEntityType",
            related_entity_id as "relatedEntityId",
            sip_execution_id as "sipExecutionId",
            metadata,
            created_at as "createdAt",
            read_at as "readAt"
          FROM notifications
          WHERE sip_execution_id = $1 AND type = $2
          LIMIT 1`,
          [data.sipExecutionId, data.type]
        );
        return existing.rows[0] ? this.mapRowToNotification(existing.rows[0]) : null;
      }
      return null;
    }

    return this.mapRowToNotification(res.rows[0]);
  }

  /**
   * Create notification for successfully executed SIP installment
   */
  static async createSIPSuccessNotification(
    params: SIPSuccessNotificationParams,
    txClient?: TransactionClient
  ): Promise<AppNotification | null> {
    const formattedAmount = formatAmount(params.amount, params.currency || 'INR');
    const freq = params.frequency ? params.frequency.toLowerCase() : '';
    const frequencyLabel = freq ? `${freq} ` : '';

    const title = `SIP Executed`;
    const message = `Your ${frequencyLabel}SIP of ${formattedAmount} in ${params.instrumentName} was successfully executed.`.replace(
      '  ',
      ' '
    );

    return this.createNotification(
      {
        userId: params.userId,
        type: 'SIP_EXECUTED',
        title,
        message,
        relatedEntityType: 'SIP_EXECUTION',
        relatedEntityId: params.sipExecutionId,
        sipExecutionId: params.sipExecutionId,
        metadata: {
          amount: params.amount,
          instrumentName: params.instrumentName,
          symbol: params.symbol,
          quantity: params.quantity,
          price: params.price,
          currency: params.currency || 'INR',
          executionDate: params.executionDate,
        },
      },
      txClient
    );
  }

  /**
   * Create notification for failed SIP execution with user-friendly error description
   */
  static async createSIPFailureNotification(
    params: SIPFailureNotificationParams,
    txClient?: TransactionClient
  ): Promise<AppNotification | null> {
    const formattedAmount = formatAmount(params.amount, params.currency || 'INR');
    const reasonCode = (params.failureReason || '').toUpperCase();

    let friendlyExplanation: string;
    if (reasonCode === 'INSUFFICIENT_FUNDS') {
      friendlyExplanation =
        'because there were insufficient funds in the selected source account.';
    } else if (reasonCode === 'PRICE_UNAVAILABLE') {
      friendlyExplanation =
        'because current market price is unavailable for this instrument.';
    } else if (reasonCode === 'ACCOUNT_UNAVAILABLE') {
      friendlyExplanation =
        'because the selected investment or source account is inactive or unavailable.';
    } else {
      friendlyExplanation =
        'due to a processing failure with the selected source account or market feed.';
    }

    const title = `SIP Failed`;
    const message = `Your SIP of ${formattedAmount} in ${params.instrumentName} could not be executed ${friendlyExplanation}`;

    return this.createNotification(
      {
        userId: params.userId,
        type: 'SIP_FAILED',
        title,
        message,
        relatedEntityType: 'SIP_EXECUTION',
        relatedEntityId: params.sipExecutionId,
        sipExecutionId: params.sipExecutionId,
        metadata: {
          amount: params.amount,
          instrumentName: params.instrumentName,
          symbol: params.symbol,
          failureReason: params.failureReason,
          currency: params.currency || 'INR',
        },
      },
      txClient
    );
  }

  /**
   * List notifications for an authenticated user with pagination and optional unread filter
   */
  static async listNotifications(
    userId: string,
    options: ListNotificationsOptions = {}
  ): Promise<{ items: AppNotification[]; total: number; unreadCount: number }> {
    const client = await getRawPgClient();
    const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 100);
    const offset = Math.max(Number(options.offset) || 0, 0);
    const unreadOnly = Boolean(options.unreadOnly);

    const conditions = ['user_id = $1'];
    const queryParams: (string | number | boolean)[] = [userId];

    if (unreadOnly) {
      conditions.push('is_read = FALSE');
    }

    // Total count for filter
    const countRes = await client.query(
      `SELECT COUNT(*) as total FROM notifications WHERE ${conditions.join(' AND ')}`,
      queryParams
    );
    const total = parseInt(String(countRes.rows[0]?.total || '0'), 10);

    // Unread count specifically
    const unreadRes = await client.query(
      `SELECT COUNT(*) as unread FROM notifications WHERE user_id = $1 AND is_read = FALSE`,
      [userId]
    );
    const unreadCount = parseInt(String(unreadRes.rows[0]?.unread || '0'), 10);

    // Fetch items with pagination
    queryParams.push(limit);
    queryParams.push(offset);

    const itemsRes = await client.query(
      `SELECT 
        id,
        user_id as "userId",
        type,
        title,
        message,
        is_read as "isRead",
        related_entity_type as "relatedEntityType",
        related_entity_id as "relatedEntityId",
        sip_execution_id as "sipExecutionId",
        metadata,
        created_at as "createdAt",
        read_at as "readAt"
      FROM notifications
      WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT $${queryParams.length - 1} OFFSET $${queryParams.length}`,
      queryParams
    );

    const items: AppNotification[] = itemsRes.rows.map((row) =>
      this.mapRowToNotification(row)
    );

    return {
      items,
      total,
      unreadCount,
    };
  }

  /**
   * Get total count of unread notifications for authenticated user
   */
  static async getUnreadCount(userId: string): Promise<number> {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT COUNT(*) as unread FROM notifications WHERE user_id = $1 AND is_read = FALSE`,
      [userId]
    );
    return parseInt(String(res.rows[0]?.unread || '0'), 10);
  }

  /**
   * Mark a single notification as read/unread (enforcing user ownership)
   */
  static async markAsRead(
    userId: string,
    notificationId: string,
    isRead = true
  ): Promise<AppNotification | null> {
    const client = await getRawPgClient();
    const res = await client.query(
      `UPDATE notifications
       SET is_read = $3,
           read_at = CASE WHEN $3 THEN NOW() ELSE NULL END
       WHERE id = $2 AND user_id = $1
       RETURNING 
        id,
        user_id as "userId",
        type,
        title,
        message,
        is_read as "isRead",
        related_entity_type as "relatedEntityType",
        related_entity_id as "relatedEntityId",
        sip_execution_id as "sipExecutionId",
        metadata,
        created_at as "createdAt",
        read_at as "readAt"`,
      [userId, notificationId, isRead]
    );

    if (res.rows.length === 0) {
      return null;
    }

    return this.mapRowToNotification(res.rows[0]);
  }

  /**
   * Mark all unread notifications as read for authenticated user
   */
  static async markAllAsRead(userId: string): Promise<number> {
    const client = await getRawPgClient();
    const res = await client.query(
      `UPDATE notifications
       SET is_read = TRUE,
           read_at = NOW()
       WHERE user_id = $1 AND is_read = FALSE
       RETURNING id`,
      [userId]
    );

    return res.rows.length;
  }
}

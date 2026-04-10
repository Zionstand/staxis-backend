import { NotificationType, RecipientType } from '../enums/notification-type.enum';

export interface NotificationEvent {
  type: NotificationType;
  title: string;
  message: string;
  recipientType?: RecipientType;
  userId?: string;
  companyId?: string;
  excludeUserId?: string;
  metadata?: Record<string, unknown>;
}

export const NOTIFICATION_EVENTS = {
  EMIT: 'notification.emit',
} as const;

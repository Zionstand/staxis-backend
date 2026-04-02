import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationService } from './notification.service';
import { NotificationEvent, NOTIFICATION_EVENTS } from './events/notification.events';

@Injectable()
export class NotificationListener {
    constructor(private readonly notificationService: NotificationService) { }

    @OnEvent(NOTIFICATION_EVENTS.EMIT, { async: true })
    async handleNotificationEvent(event: NotificationEvent) {
        try {
            await this.notificationService.create(event);
        } catch (err) {
            console.error('Failed to create notification:', err);
        }
    }
}
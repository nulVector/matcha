import Redis from 'ioredis'
import { NotificationCategory } from '../common';
import { EventType } from '@matcha/shared';

export class NotificationManager {
  constructor(private redis: Redis, private pubRedis: Redis) {}

  async setNotificationFlag(userProfileId: string, category: NotificationCategory, traceId?: string) {
    const key = `user:notifications:${userProfileId}`;
    const tx = this.redis.multi();
    tx.hset(key, category, "1"); 
    await tx.exec();
    const publishPayload = JSON.stringify({
      receiverId: userProfileId,
      eventType: EventType.NOTIFICATION_UPDATE,
      eventData: { category },
      traceId
    });
    await this.pubRedis.publish('chat_router', publishPayload);
  }
  async clearNotificationFlag(userProfileId: string, category: NotificationCategory) {
    const key = `user:notifications:${userProfileId}`;
    await this.redis.hdel(key, category);
  }
  async getNotificationFlags(userProfileId: string): Promise<Record<string, string>> {
    const key = `user:notifications:${userProfileId}`;
    return await this.redis.hgetall(key); 
  }
}
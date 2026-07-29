import Redis from "ioredis";
import { ConnectionListType, REMOVE_SOCKET_SCRIPT, VALIDATE_AND_UPDATE_PRESENCE_SCRIPT } from "../common";
import { getDeterministicIds } from "@matcha/shared";

export class UserConnectionManager {
  constructor (private redis:Redis) {}

  async mapSocket(userProfileId:string,socketId:string){
    const tx = this.redis.multi();
    tx.sadd(`user:sockets:${userProfileId}`,socketId);
    tx.set(`socket:${socketId}`,userProfileId, "EX", 60 * 60 * 24);
    tx.set(`user:status:${userProfileId}`,"1", "EX", 90);
    await tx.exec();
  }
  async getUserSockets(userProfileId:string){
    return await this.redis.smembers(`user:sockets:${userProfileId}`);
  }
  async removeSocket(socketId: string): Promise<number> {
    const key = `socket:${socketId}`;
    const count = await this.redis.eval(
      REMOVE_SOCKET_SCRIPT,
      1,
      key,
      socketId
    );
    return count as number;
  }
  async countSockets(userProfileId:string){
    return await this.redis.scard(`user:sockets:${userProfileId}`);
  }
  async setUserStatus(userProfileId: string) {
    await this.redis.set(`user:status:${userProfileId}`, Date.now().toString(), "EX", 90);
  }
  async checkUserStatus(userProfileId: string): Promise<boolean> {
    const exists = await this.redis.exists(`user:status:${userProfileId}`);
    return exists === 1;
  }
  async validateAndUpdatePresence(userId: string, sessionId: string, userProfileId:string){
    const sessionKey = `session:${userId}:${sessionId}`;
    const presenceKey = `user:status:${userProfileId}`;
    const result = await this.redis.eval(
      VALIDATE_AND_UPDATE_PRESENCE_SCRIPT,
      2,
      sessionKey,
      presenceKey,
      Date.now().toString(),
      "90"
    );
    return result === 1; 
  }
  async setConnectionInfo(connectionId:string,id1:string,id2:string, status:ConnectionListType){
    const key = `connection:info:${connectionId}`;
    const [user1Id,user2Id] = getDeterministicIds(id1,id2)
    const tx = this.redis.multi();
    tx.hset(key,{
      user1Id,
      user2Id,
      status
    })
    tx.expire(key, 60 * 60 * 24 * 7)
    await tx.exec()
  }
  async getConnectionInfo(connectionId:string){
    const info = await this.redis.hgetall(`connection:info:${connectionId}`);
    if (Object.keys(info).length === 0) return null;
    return info as { user1Id: string; user2Id: string; status:ConnectionListType};
  }
  async clearConnectionInfo(connectionId:string){
    const tx = this.redis.multi();
    tx.del(`connection:info:${connectionId}`);
    tx.del(`chat:hidden:${connectionId}`);
    await tx.exec();
  }
}
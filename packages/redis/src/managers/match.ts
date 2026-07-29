import { logger } from "@matcha/logger";
import Redis from "ioredis";
import { MatchAction, UserState } from "../common";
import { getDeterministicIds, MASTER_INTERESTS_LIST } from "@matcha/shared";

export class MatchManager {
  constructor (private redis:Redis) {}
  private parseRedisSearchResults(results: (string | string[])[]) {
    const parsedMatches = [];
    for (let i = 1; i < results.length; i += 2) {
      const rawKey = results[i] as string;
      const rawProps = results[i + 1] as string[];
      const id = rawKey.replace("user:profile:", "");
      const propsMap: Record<string, string> = {};
      for (let j = 0; j < rawProps.length; j += 2) {
        const key = rawProps[j];
        const value = rawProps[j + 1];
        if (typeof key === 'string' && typeof value === 'string') {
          propsMap[key] = value;
        }
      }
      parsedMatches.push({
        id: id,
        score:propsMap.score ? parseFloat(propsMap.score) : 0, 
        username: propsMap.username,
        avatarUrl: propsMap.avatarUrl
      });
    }
    return parsedMatches;
  }
  private generateVector(userInterests:string[]){
    const vector = new Float32Array(MASTER_INTERESTS_LIST.length).fill(0);
    userInterests.forEach((interest, rank) => {
      const masterIndex = MASTER_INTERESTS_LIST.indexOf(interest);
      if (masterIndex !== -1) {
        const weight = Math.max(0.1, 1.0 - (rank * 0.1));
        vector[masterIndex] = weight;
      }
    });
    return vector;
  }
  async createIndex() {
    const indexName = 'idx:users';
    try {
      await this.redis.call('FT.INFO', indexName);
    } catch (err:any) {
      if (err.message && err.message.includes('Unknown index name')) {
        await this.redis.call(
          'FT.CREATE', 
          indexName,
          'ON', 'HASH',
          'PREFIX', '1', 'user:profile:',
          'SCHEMA',
          'queueStatus', 'TAG',
          'geo', 'GEO',
          'embedding', 'VECTOR', 'HNSW', 
            '6',
            'TYPE', 'FLOAT32',
            'DIM', MASTER_INTERESTS_LIST.length.toString(), 
            'DISTANCE_METRIC', 'COSINE' 
        );
      } else {
        throw err;
      }
    }
  }
  async updateMatchProfile(userProfileId:string,lat:number,long:number,interests:string[]){
    const key = `user:profile:${userProfileId}`;
    const vector = this.generateVector(interests);
    const geoString = `${long},${lat}`;
    const vectorBuffer = Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
    const tx = this.redis.multi();
    tx.hset(key,{
      geo:geoString,
      locationLatitude: String(lat),
      locationLongitude: String(long),
      embedding:vectorBuffer,
    })
    tx.expire(key,60*60*24);
    await tx.exec();
  }
  async addToQueue(userProfileId:string){
    const tx = this.redis.multi();
    tx.hset(`user:profile:${userProfileId}`,'queueStatus',UserState.QUEUED);
    tx.hset(`user:profile:${userProfileId}`,'queuedAt', Date.now().toString());
    tx.lrem(`match:queue`, 0, userProfileId);
    tx.lpush(`match:queue`,userProfileId);
    await tx.exec();
  }
  async popFromQueue(){
    const result = await this.redis.brpop(`match:queue`,0);
    if (result && result.length === 2) {
      return result[1];
    }
    return null;
  }
  async leaveQueue(userProfileId: string, targetStatus: UserState = UserState.IDLE) {
    const tx = this.redis.multi();
    tx.lrem(`match:queue`, 0, userProfileId);
    tx.hset(`user:profile:${userProfileId}`,'queueStatus',targetStatus);
    await tx.exec();
  }
  async getUsersInQueue() {
    return await this.redis.lrange(`match:queue`, 0, -1);
  }
  async getSearcherProfile(userProfileId: string) {
    const key = `user:profile:${userProfileId}`;
    const [queueStatus, queuedAtStr, latStr, longStr] = await this.redis.hmget(
      key, 
      'queueStatus', 
      'queuedAt', 
      'locationLatitude', 
      'locationLongitude'
    );
    if (queueStatus !== UserState.QUEUED) return null;
    if (!latStr || !longStr) return null;
    const vectorBuffer = await this.redis.hgetBuffer(key, 'embedding');
    if (!vectorBuffer) return null;
    const alignedBuffer = vectorBuffer.buffer.slice(
      vectorBuffer.byteOffset,
      vectorBuffer.byteOffset + vectorBuffer.length
    );
    const searcherVector = new Float32Array(alignedBuffer);
    return {
      queueStatus,
      queuedAt: queuedAtStr ? parseInt(queuedAtStr, 10) : Date.now(),
      lat: parseFloat(latStr),
      long: parseFloat(longStr),
      searcherVector
    };
  }
  async findMatchesInRadius(
    userVector: Float32Array,
    lat: number,
    long: number,
    radiusKm: number
  ) {
    const indexName = `idx:users`;
    const vectorBuffer = Buffer.from(userVector.buffer, userVector.byteOffset, userVector.byteLength);
    const query = `(@queueStatus:{${UserState.QUEUED}} @geo:[${long} ${lat} ${radiusKm} km])=>[KNN 10 @embedding $vec AS score]`;
    try {
      const results = await this.redis.call(
        "FT.SEARCH", indexName, query,
        "PARAMS", "2", "vec", vectorBuffer,
        "SORTBY", "score", "ASC",
        "RETURN", "3", "id", "username", "avatarUrl", 
        "DIALECT", "2"
      ) as (string | string[])[];
      return this.parseRedisSearchResults(results);
    } catch (error: any) {
      logger.error({ err: error, lat, long, radiusKm }, "Matchmaking FT.SEARCH failed");
      return [];
    }
  }
  async lockMatch(userProfileA:string,userProfileB:string){
    const keyA = `user:profile:${userProfileA}`;
    const keyB = `user:profile:${userProfileB}`;
    const presAKey = `user:status:${userProfileA}`;
    const presBKey = `user:status:${userProfileB}`;
    const queueKey = `match:queue`;
    try {
      await this.redis.watch(keyA,keyB);
      const pipeline = this.redis.pipeline();
      pipeline.hget(keyA,"queueStatus");
      pipeline.hget(keyB,"queueStatus");
      pipeline.exists(presAKey);
      pipeline.exists(presBKey);
      const results = await pipeline.exec();
      if (!results || !results[0] || !results[1] || !results[2] || !results[3]) {
        await this.redis.unwatch();
        return false;
      }
      const statusA = results[0][1] as string;
      const statusB = results[1][1] as string;
      const isOnlineA = !!results[2][1];
      const isOnlineB = !!results[3][1];
      if (!isOnlineA || !isOnlineB) {
        await this.redis.unwatch();
        const tx = this.redis.multi();
        if (!isOnlineA) {
          tx.lrem(queueKey, 0, userProfileA);
          tx.hset(keyA, "queueStatus", UserState.IDLE);
        }
        if (!isOnlineB) {
          tx.lrem(queueKey, 0, userProfileB);
          tx.hset(keyB, "queueStatus", UserState.IDLE);
        }
        await tx.exec();
        return false;
      }
      if (statusA !== UserState.QUEUED || statusB !== UserState.QUEUED){
        await this.redis.unwatch();
        return false;
      }
      const tx = this.redis.multi();
      tx.hset(keyA,"queueStatus",UserState.MATCHED);
      tx.hset(keyB,"queueStatus",UserState.MATCHED);
      tx.lrem(queueKey,0,userProfileA);
      tx.lrem(queueKey,0,userProfileB);
      const execResult = await tx.exec();
      return execResult !== null;
    } catch (err: any) {
      await this.redis.unwatch();
      logger.error({ err, userProfileA, userProfileB }, "LockMatch transaction failed");
      return false;
    }
  }
  async cleanupMatch(userProfileA: string, userProfileB: string) {
    const tx = this.redis.multi();
    tx.hset(`user:profile:${userProfileA}`, "queueStatus", UserState.QUEUED);
    tx.hset(`user:profile:${userProfileB}`, "queueStatus", UserState.QUEUED);
    tx.lpush("match:queue", userProfileA); 
    tx.lpush("match:queue", userProfileB);
    await tx.exec();
  }
  async setMatchTimer(connectionId:string, timer:number) {
    await this.redis.set(`match:timer:${connectionId}`,"1","EX",timer)
  }
  async clearMatchTimer(connectionId:string) {
    await this.redis.del(`match:timer:${connectionId}`)
  }
  async recordMatchVotes(connectionId:string,userProfileId:string,action:MatchAction) {
    const key = `match:votes:${connectionId}:${action}`;
    const tx = this.redis.multi();
    tx.hset(key,userProfileId,"1");
    tx.expire(key, 60 * 30);
    tx.hlen(key);
    const result = await tx.exec();
    if (!result || !result[2]) return 0;
    return result[2][1] as number;
  }
  async getMatchVotes(connectionId: string) {
    const tx = this.redis.multi();
    tx.hkeys(`match:votes:${connectionId}:EXTEND`);
    tx.hkeys(`match:votes:${connectionId}:CONVERT`);
    const results = await tx.exec();
    if (!results) return { extend: [], convert: [] };
    return {
      extend: (results[0]?.[1] as string[]) || [],
      convert: (results[1]?.[1] as string[]) || []
    };
  }
  async clearSpecificVote(connectionId: string, action:MatchAction) {
    await this.redis.del(`match:votes:${connectionId}:${action}`);
  }
  async clearMatchVotes(connectionId: string) {
    const tx = this.redis.multi();
    tx.del(`match:votes:${connectionId}:EXTEND`);
    tx.del(`match:votes:${connectionId}:CONVERT`);
    await tx.exec();
  }
  async setMatchInfo(connectionId:string,id1:string,id2:string, expiresAt:string){
    const key = `match:info:${connectionId}`;
    const [user1Id,user2Id] = getDeterministicIds(id1,id2);
    const tx = this.redis.multi();
    tx.hset(key,{
      user1Id,
      user2Id,
      expiresAt
    })
    tx.expire(key, 60 * 40)
    await tx.exec()
  }
  async getMatchInfo(connectionId:string){
    const info = await this.redis.hgetall(`match:info:${connectionId}`);
    if (Object.keys(info).length === 0) return null;
    return info as { user1Id: string; user2Id: string; expiresAt:string};
  }
  async clearMatchInfo(connectionId:string){
    await this.redis.del(`match:info:${connectionId}`);
  }
}
import Redis from "ioredis";
import { UserProfile } from "../common";

export class UserDetailManager {
  constructor (private redis:Redis) {}

  private deserializeProfile(data: Record<string, string>): Partial<UserProfile> {
    const result: Record<string, unknown> = { ...data };
    delete result.embedding;
    if (data.isActive !== undefined) result.isActive = data.isActive === "true";
    if (data.allowDiscovery !== undefined) result.allowDiscovery = data.allowDiscovery === "true";
    if (data.locationLatitude !== undefined) result.locationLatitude = parseFloat(data.locationLatitude);
    if (data.locationLongitude !== undefined) result.locationLongitude = parseFloat(data.locationLongitude);
    if (data.interest !== undefined) {
      result.interest = data.interest === "" ? [] : data.interest.split(",");
    }
    return result as Partial<UserProfile>;
  }
  async cacheProfile(userProfileId:string,profile:Partial<UserProfile>){
    const key = `user:profile:${userProfileId}`;
    const dataToStore: Record<string, string> = {};
    for (const [k, v] of Object.entries(profile)) {
      if (v === undefined || v === null) continue;
      if (k === "interest" && Array.isArray(v)) {
        dataToStore[k] = v.join(","); 
      } else {
        dataToStore[k] = String(v);
      }
    }
    if (Object.keys(dataToStore).length > 0) {
      const tx = this.redis.multi();
      tx.hset(key, dataToStore);
      tx.expire(key, 60 * 60 * 24); 
      await tx.exec();
    }
  }
  async getProfile(userProfileId:string): Promise<Partial<UserProfile>|  null> {
    const data = await this.redis.hgetall(`user:profile:${userProfileId}`);
    if (!data || Object.keys(data).length === 0 || !data.username) return null;
    return this.deserializeProfile(data);
  }
  async updateProfileFields(userProfileId:string,fields:Partial<UserProfile>) {
    await this.cacheProfile(userProfileId, fields);
  }
  async getProfileFields(userProfileId:string,fields:string[]){
    const values = await this.redis.hmget(`user:profile:${userProfileId}`,...fields);
    if (values.every(val => val === null)) return {};
    const rawData: Record<string, string> = {};
    fields.forEach((field, index) => {
        if (values[index] !== null) {
          rawData[field] = values[index] as string;
        }
    });
    return this.deserializeProfile(rawData);
  }
  async invalidateProfile(userProfileId:string){
    await this.redis.del(`user:profile:${userProfileId}`)
  }
  async getManyProfiles(
    ids: string[], 
    fields: string[] = ["id", "username", "avatarUrl"]
  ) {
    if (ids.length === 0 || fields.length === 0 ) return [];
    const pipeline = this.redis.pipeline();
    ids.forEach((id) => pipeline.hmget(`user:profile:${id}`, ...fields));
    const results = await pipeline.exec();
    return results?.map((result, index) => {
      const error = result[0];
      const values = result[1] as (string | null)[];
      const currentId = ids[index];
      if (error || !values || values.every((v) => v === null) || !currentId) return null;
      const userObj: Record<string, string> = {};
      userObj.id = currentId;
      fields.forEach((field, i) => {
        if (values[i] !== null) {
          userObj[field] = values[i] as string;
        }
      });
      return userObj;
    }).filter((item): item is Record<string, string> => item !== null)|| [];
  }
}
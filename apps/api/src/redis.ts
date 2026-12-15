import { createClient } from "redis";

export const redis = createClient({
  url: process.env.REDIS_URL || "redis://localhost:6379",
});

redis.on("error", (error: Error) => {
  console.error("Redis connection error:", error);
});

redis.connect().catch(console.error);

import { createLimiter } from "./limiter.js";

/** Sends requests through `send`, at most `perSecond` a second on average, bursting to `burst`. */
export function createClient(send, { perSecond = 5, burst = 10, now } = {}) {
  const limiter = createLimiter({ capacity: burst, refillPerSecond: perSecond, ...(now ? { now } : {}) });
  return {
    async request(req) {
      if (!limiter.tryTake(1)) return { status: 429, waitMs: limiter.msUntil(1) };
      return send(req);
    }
  };
}

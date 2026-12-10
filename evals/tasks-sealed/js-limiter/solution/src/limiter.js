function positive(name, value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a positive number`);
}

/** A token bucket: `capacity` tokens, refilled continuously at `refillPerSecond`. */
export function createLimiter({ capacity, refillPerSecond, now = Date.now } = {}) {
  positive("capacity", capacity);
  positive("refillPerSecond", refillPerSecond);
  let tokens = capacity;
  let last = now();

  function refill() {
    const t = now();
    if (t > last) {
      tokens = Math.min(capacity, tokens + ((t - last) / 1000) * refillPerSecond);
      last = t;
    }
  }

  function check(n) {
    if (!Number.isInteger(n) || n < 1 || n > capacity) throw new RangeError(`n must be a whole number from 1 to ${capacity}`);
  }

  return {
    tryTake(n = 1) {
      check(n);
      refill();
      if (tokens >= n) {
        tokens -= n;
        return true;
      }
      return false;
    },
    available() {
      refill();
      return tokens;
    },
    msUntil(n = 1) {
      check(n);
      refill();
      if (tokens >= n) return 0;
      return Math.ceil(((n - tokens) / refillPerSecond) * 1000);
    }
  };
}

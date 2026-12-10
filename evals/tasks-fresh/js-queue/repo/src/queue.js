// Runs async tasks with at most `concurrency` of them running at once.
export function createQueue(concurrency) {
  const waiting = [];
  let running = 0;
  let idle = [];

  function next() {
    if (running >= concurrency || waiting.length === 0) return;
    const { task, resolve, reject } = waiting.shift();
    running++;
    task().then(value => {
      running--;
      resolve(value);
      next();
      if (running === 0 && waiting.length === 0) {
        idle.forEach(fn => fn());
        idle = [];
      }
    }, reject);
  }

  return {
    add(task) {
      return new Promise((resolve, reject) => {
        waiting.push({ task, resolve, reject });
        next();
      });
    },
    onIdle() {
      return new Promise(resolve => idle.push(resolve));
    },
    get size() {
      return waiting.length;
    },
    get pending() {
      return running;
    }
  };
}

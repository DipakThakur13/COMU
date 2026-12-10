/** Reads APP_PORT and APP_LOG_LEVEL into a settings layer. */
export function envLayer(env) {
  const layer = {};
  if (env.APP_PORT) layer.server = { port: Number(env.APP_PORT) };
  if (env.APP_LOG_LEVEL) layer.log = { level: env.APP_LOG_LEVEL };
  return layer;
}

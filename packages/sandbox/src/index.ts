export { detectSandbox, type SandboxAvailability, type SandboxKind } from "./detect.js";
export { buildConfinement, CACHE_DIRS, CREDENTIAL_PATHS, SOCKET_PATHS, SOCKET_VARIABLES, isWithin, type ConfinementRequest } from "./policy.js";
export { confineCommand, seatbeltProfile, type ConfinedCommand } from "./wrap.js";

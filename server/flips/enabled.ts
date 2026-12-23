/** Real flip searches spend eBay calls and price credits, so they and their page stay off until this is set. */
export const flipsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.FLIPS_ENABLED === "true";
/** The watch for new listings spends eBay calls all day, so it has its own switch as well. */
export const flipWatchEnabled = (env: NodeJS.ProcessEnv = process.env) => flipsEnabled(env) && env.FLIP_WATCH_ENABLED === "true";

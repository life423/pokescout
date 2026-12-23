/** Real flip searches spend eBay calls and price credits, so they and their page stay off until this is set. */
export const flipsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.FLIPS_ENABLED === "true";

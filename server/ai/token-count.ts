/** OpenAI's input-token counter is free and counts the same model input,
 * including image processing and the structured-output schema. Never use a
 * partial count: unsupported request fields or a failed counter fall back to
 * the full-context spending reservation. */
export async function countInputTokens(wire: Record<string, unknown>, apiKey: string, signal?: AbortSignal,
    request: typeof fetch = fetch): Promise<number | null> {
    const allowed = new Set(["model", "input", "instructions", "text", "reasoning", "service_tier", "store", "max_output_tokens",
        "metadata", "prompt_cache_options", "prompt_cache_key"]);
    if (Object.keys(wire).some(key => !allowed.has(key)) || typeof wire.model !== "string" || wire.input === undefined) return null;
    const body = Object.fromEntries(["model", "input", "instructions", "text", "reasoning"]
        .filter(key => wire[key] !== undefined).map(key => [key, wire[key]]));
    try {
        const timeout = AbortSignal.timeout(8_000);
        const response = await request("https://api.openai.com/v1/responses/input_tokens", {
            method: "POST", redirect: "error", headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!response.ok) { await response.body?.cancel().catch(() => {}); return null; }
        const result: unknown = await response.json();
        if (!result || typeof result !== "object") return null;
        const count = (result as { input_tokens?: unknown; object?: unknown }).input_tokens;
        return (result as { object?: unknown }).object === "response.input_tokens" && Number.isSafeInteger(count) &&
            (count as number) > 0 && (count as number) <= 1_050_000 ? count as number : null;
    } catch (error) {
        signal?.throwIfAborted();
        return null;
    }
}

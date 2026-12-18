// Opens the Pokescout server this phone is set up for. The app itself is the
// server's own page, so the phone always runs the same version as the PC.
(() => {
    const KEY = "pokescout.server";
    const $ = id => document.getElementById(id);
    const status = $("status"), form = $("settings"), address = $("address"), retry = $("retry"), change = $("change");

    function normalize(value) {
        try {
            const url = new URL(value.trim());
            return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
        } catch { return null; }
    }
    const saved = () => normalize(localStorage.getItem(KEY) || "") || normalize(window.POKESCOUT_DEFAULT_URL || "");

    function showSettings(message) {
        status.textContent = message;
        address.value = saved() || "";
        form.hidden = false; retry.hidden = true; change.hidden = true;
        address.focus();
    }

    async function connect(origin) {
        form.hidden = true; retry.hidden = true; change.hidden = false;
        status.textContent = `Connecting to ${new URL(origin).host}…`;
        try {
            // An opaque answer is enough to know the PC and its tunnel are up.
            await fetch(`${origin}/favorites/catalog.json`, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(10_000) });
            location.replace(`${origin}/`);
        } catch {
            status.textContent = `Can't reach ${new URL(origin).host}. Make sure Pokescout and its tunnel are running on your PC.`;
            retry.hidden = false;
        }
    }

    form.addEventListener("submit", event => {
        event.preventDefault();
        const origin = normalize(address.value);
        if (!origin) { status.textContent = "Enter the full https:// address."; return; }
        localStorage.setItem(KEY, origin);
        void connect(origin);
    });
    retry.addEventListener("click", () => { const origin = saved(); if (origin) void connect(origin); });
    change.addEventListener("click", () => showSettings("Where is your Pokescout server?"));

    const origin = saved();
    // The app comes back here when the server's page fails to load (errorPath in capacitor.config.json).
    if (origin && location.hash === "#unreachable") {
        status.textContent = `${new URL(origin).host} isn't answering. Make sure Pokescout and its tunnel are running on your PC.`;
        retry.hidden = false; change.hidden = false;
    } else if (origin && location.hash !== "#settings") void connect(origin);
    else showSettings("Where is your Pokescout server?");
})();

// Shown when the app can't load Pokescout (errorPath in capacitor.config.json), or when sign-in didn't finish.
(() => {
    const server = window.POKESCOUT_SERVER_URL || "https://pokescout.drewclark.io";
    const signin = new URLSearchParams(location.search).get("signin");
    const messages = { cancelled: "Sign-in was cancelled.", private: "Pokescout is private. That Google account can't sign in.", failed: "Sign-in didn't finish." };
    document.getElementById("status").textContent = messages[signin] ?? `Can't reach Pokescout at ${new URL(server).host}.`;
    if (signin) document.querySelector(".hint").textContent = "Try again to pick your Google account.";
    document.getElementById("retry").addEventListener("click", () => location.replace(`${server}/`));
})();

// Shown when the app can't load Pokescout (errorPath in capacitor.config.json).
(() => {
    const server = window.POKESCOUT_SERVER_URL || "https://pokescout.drewclark.io";
    document.getElementById("status").textContent = `Can't reach Pokescout at ${new URL(server).host}.`;
    document.getElementById("retry").addEventListener("click", () => location.replace(`${server}/`));
})();

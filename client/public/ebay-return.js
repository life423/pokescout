// eBay allows one OAuth accept/decline URL per keyset, so the hosted app and local installs share
// this page. The sign-in's state begins with where it started: "h." for the hosted app, "l<port>."
// for this computer (no prefix: an older local sign-in on port 3017). Only those two places are allowed.
const HOSTED = "https://pokescout.drewclark.io";
const params = new URLSearchParams(location.search);
history.replaceState(null, "", location.pathname);
const state = params.get("state") || "";
const local = /^l(\d{2,5})\./.exec(state);
const base = state.startsWith("h.") ? HOSTED : "http://localhost:" + (local ? local[1] : "3017");
const callback = new URL("/ebay/connection/callback", base);
if (state && (params.has("code") || params.has("error"))) {
  for (const key of ["state", "code", "error"]) {
    if (params.has(key)) callback.searchParams.set(key, params.get(key));
  }
  location.replace(callback.href);
} else {
  document.getElementById("status").textContent = "There's nothing to finish here. Open Pokescout to keep going.";
}
  

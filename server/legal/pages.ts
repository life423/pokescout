import type { Request, Response, Router } from "express";
import express from "express";
import { OWNER, PRIVACY, TERMS, UPDATED, type LegalDocument } from "./content.ts";

// /terms and /privacy as complete pages rendered here: no script, no app
// bundle, no API call, so Azure's sign-in gate can let anyone read them while
// every other path (the app's code included) stays behind sign-in. The Holo
// foil tokens are copied from client/src/styles/tokens.css; keep them in step.

const STYLE = `
:root { color-scheme: dark;
  --bg: oklch(16.3% 0.019 279); --surface: oklch(21.4% 0.028 278); --border-soft: oklch(26.5% 0.034 278); --border: oklch(30.6% 0.043 278);
  --text: oklch(96.9% 0.016 294); --text-soft: oklch(88% 0.024 285); --text-muted: oklch(80% 0.034 278); --quiet: oklch(78.5% 0.02 278);
  --focus: oklch(82.8% 0.101 230); --link: oklch(85% 0.085 222);
  --foil-cyan: oklch(86.5% 0.115 207); --foil-lavender: oklch(80.5% 0.09 293); --foil-pink: oklch(82.3% 0.11 346); --foil-gold: oklch(92.4% 0.115 96); --foil-mint: oklch(87% 0.13 155);
  --foil: linear-gradient(100deg, var(--foil-cyan), var(--foil-mint) 22%, var(--foil-gold) 42%, var(--foil-pink) 62%, var(--foil-lavender) 80%, var(--foil-cyan));
  --font: Archivo, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--text); font: 400 1rem/1.5 var(--font); }
h1, h2, p { margin: 0; }
a { color: var(--link); text-underline-offset: 3px; overflow-wrap: anywhere; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
::selection { background: var(--focus); color: var(--bg); }
@property --foil-x { syntax: "<percentage>"; inherits: true; initial-value: 0%; }
.foil { background: var(--foil); background-size: 200% 100%; background-position: var(--foil-x) 0; -webkit-background-clip: text; background-clip: text; color: transparent; animation: drift 9s linear infinite; }
@keyframes drift { to { --foil-x: 200%; } }
.header { max-width: 75rem; margin-inline: auto; padding: calc(22px + env(safe-area-inset-top)) 32px 22px; border-bottom: 1px solid var(--border-soft); }
.brand { display: inline-flex; align-items: center; gap: .75rem; min-height: 44px; text-decoration: none; }
.brand span { font-size: 1.3125rem; font-weight: 750; letter-spacing: -.02em; }
main { max-width: 75rem; margin-inline: auto; padding: 1.5rem 32px calc(3rem + env(safe-area-inset-bottom)); }
article { max-width: 44rem; margin: 1.5rem auto 0; display: grid; gap: 2rem; }
.head { display: grid; gap: .5rem; padding-bottom: 1.5rem; border-bottom: 1px solid var(--border-soft); }
h1 { font-size: 2.25rem; font-weight: 750; letter-spacing: -.02em; line-height: 1.15; width: fit-content; }
.updated { color: var(--text-muted); font-size: .875rem; }
.body { display: grid; gap: 2rem; color: var(--text-soft); line-height: 1.65; }
.body > p:first-child { color: var(--text); font-size: 1.0625rem; }
section { display: grid; gap: .75rem; }
h2 { color: var(--text); font-size: 1.25rem; font-weight: 650; letter-spacing: -.01em; line-height: 1.3; }
ul { margin: 0; padding-left: 1.25rem; display: grid; gap: .5rem; }
li::marker { color: var(--text-muted); }
strong { color: var(--text); font-weight: 650; }
.callout { position: relative; padding: 1rem 1rem 1rem calc(1rem + 4px); border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text); }
.callout::before { content: ""; position: absolute; inset: -1px auto -1px -1px; width: 4px; border-radius: 10px 0 0 10px; background: linear-gradient(180deg, var(--foil-cyan), var(--foil-mint), var(--foil-gold), var(--foil-pink), var(--foil-lavender)); }
.back { padding-top: 1.5rem; border-top: 1px solid var(--border-soft); font-size: .875rem; }
.back a { display: inline-flex; align-items: center; min-height: 44px; }
footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1.5rem; margin-top: 3rem; padding-top: 1rem; border-top: 1px solid var(--border-soft); color: var(--text-muted); font-size: .875rem; }
footer nav { display: flex; flex-wrap: wrap; gap: 0 1.5rem; }
footer nav a { display: inline-flex; align-items: center; min-height: 44px; color: var(--quiet); text-decoration: none; }
footer nav a:hover, footer nav a[aria-current] { color: var(--text); text-decoration: underline; }
@media (max-width: 40rem) {
  .header { padding: calc(.75rem + env(safe-area-inset-top)) 1rem .75rem; }
  main { padding-inline: 1rem; }
  article { margin-top: .75rem; gap: 1.5rem; }
  h1 { font-size: 1.75rem; }
  .body { gap: 1.5rem; line-height: 1.6; }
  footer { flex-direction: column-reverse; align-items: flex-start; gap: 0; }
}
@media (prefers-reduced-motion: reduce) { .foil { animation: none; } }
@media (forced-colors: active) { .foil { color: CanvasText; } .callout::before { background: CanvasText; } }
`;

const LOGO = `<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><defs><linearGradient id="f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="oklch(86.5% 0.115 207)"/><stop offset=".3" stop-color="oklch(87% 0.13 155)"/><stop offset=".55" stop-color="oklch(92.4% 0.115 96)"/><stop offset=".8" stop-color="oklch(82.3% 0.11 346)"/><stop offset="1" stop-color="oklch(80.5% 0.09 293)"/></linearGradient></defs><circle cx="14" cy="14" r="12.5" fill="none" stroke="url(#f)" stroke-width="2"/><path d="M1.5 14h25" stroke="url(#f)" stroke-width="2"/><circle cx="14" cy="14" r="4" fill="oklch(96.9% 0.016 294)" stroke="oklch(16.3% 0.019 279)" stroke-width="2"/></svg>`;

export function renderLegalPage(doc: LegalDocument, path: "/terms" | "/privacy"): string {
    const sections = doc.sections.map(s => `<section><h2>${s.title}</h2>${s.html}</section>`).join("\n");
    const current = (href: string) => href === path ? ` aria-current="page"` : "";
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${doc.title} · Pokescout</title>
<meta name="description" content="Pokescout ${doc.title}.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,300..800&amp;display=swap">
<style>${STYLE}</style>
</head>
<body>
<header class="header"><a class="brand" href="/" aria-label="Pokescout home">${LOGO}<span class="foil">Pokescout</span></a></header>
<main>
<article aria-labelledby="legal-title">
<div class="head"><h1 id="legal-title" class="foil">${doc.title}</h1><p class="updated">Last updated ${UPDATED}</p></div>
<div class="body">${doc.intro}
${sections}</div>
<p class="back"><a href="/">Back to Pokescout</a></p>
</article>
<footer><span>© 2026 ${OWNER}. All rights reserved.</span><nav aria-label="Legal"><a href="/terms"${current("/terms")}>Terms of Service</a><a href="/privacy"${current("/privacy")}>Privacy Policy</a></nav></footer>
</main>
</body>
</html>`;
}

const PAGES = { "/terms": renderLegalPage(TERMS, "/terms"), "/privacy": renderLegalPage(PRIVACY, "/privacy") };

/** Serves the two legal pages, before the app's own pages, in development and production alike. */
export function legalRoutes(): Router {
    const router = express.Router({ strict: false });
    for (const [path, html] of Object.entries(PAGES))
        router.get(path, (_req: Request, res: Response) => { res.set("Cache-Control", "public, max-age=300").type("html").send(html); });
    return router;
}

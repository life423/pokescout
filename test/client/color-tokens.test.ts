import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// The palette is authored in OKLCH in one file. These checks keep it honest: every text pair
// passes WCAG 2 and APCA, the verified deal stays the most chromatic color, the deal / warning /
// error trio stays apart for color-blind viewers, and no component invents its own colors.

const root = path.resolve(import.meta.dirname, "../..");
const tokensFile = path.join(root, "client/src/styles/tokens.css");
const source = fs.readFileSync(tokensFile, "utf8");

const raw = new Map<string, string>();
for (const [, name, value] of source.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) raw.set(name, value.trim());

type Rgb = [number, number, number];
type Lch = [number, number, number];

function resolve(name: string, seen = new Set<string>()): string {
    const value = raw.get(name);
    assert.ok(value, `--${name} is defined`);
    const alias = value.match(/^var\(--([a-z0-9-]+)\)$/);
    if (!alias) return value;
    assert.ok(!seen.has(name), `--${name} does not reference itself`);
    return resolve(alias[1], seen.add(name));
}
function lch(name: string): Lch {
    const match = resolve(name).match(/^oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)$/);
    assert.ok(match, `--${name} is an opaque oklch() color`);
    return [Number(match[1]) / 100, Number(match[2]), Number(match[3])];
}
/** OKLCH to linear sRGB (Björn Ottosson's OKLab), clipped to the gamut. */
function linear([l, c, h]: Lch): Rgb {
    const a = c * Math.cos(h * Math.PI / 180), b = c * Math.sin(h * Math.PI / 180);
    const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s_ = (l - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    const clip = (v: number) => Math.min(1, Math.max(0, v));
    return [clip(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
        clip(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
        clip(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_)];
}
const encode = (v: number) => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
const decode = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** A color as the page paints it: a token name, or a color already mixed. */
type Paint = string | Rgb;
const paint = (color: Paint): Rgb => typeof color === "string" ? linear(lch(color)) : color;
/** CSS color-mix(in oklab, over percent%, under), for two tokens. */
function mix(over: string, percent: number, under: string): Rgb {
    const flat = ([l, c, h]: Lch) => [l, c * Math.cos(h * Math.PI / 180), c * Math.sin(h * Math.PI / 180)];
    const a = flat(lch(over)), b = flat(lch(under));
    const [l, x, y] = a.map((v, i) => v * percent / 100 + b[i] * (1 - percent / 100));
    return linear([l, Math.hypot(x, y), Math.atan2(y, x) * 180 / Math.PI]);
}

function wcag(text: string, background: Paint) {
    const [hi, lo] = [luminance(paint(text)), luminance(paint(background))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
/** APCA 0.0.98G lightness contrast, as an absolute Lc value. */
function apca(text: string, background: Paint) {
    const screen = (color: Paint) => {
        const [r, g, b] = paint(color).map(encode);
        const y = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.0721750 * b ** 2.4;
        return y > 0.022 ? y : y + (0.022 - y) ** 1.414;
    };
    const t = screen(text), b = screen(background);
    const s = b > t ? (b ** 0.56 - t ** 0.57) * 1.14 : (b ** 0.65 - t ** 0.62) * 1.14;
    return Math.abs(Math.abs(s) < 0.1 ? 0 : (s > 0 ? s - 0.027 : s + 0.027) * 100);
}
/** Machado, Oliveira and Fernandes (2009) simulation matrices at full severity, on linear RGB. */
const deficiencies: Record<string, number[][]> = {
    protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
    deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
    tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
function oklab([r, g, b]: Rgb): Rgb {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
function simulate(rgb: Rgb, matrix?: number[][]): Rgb {
    if (!matrix) return rgb;
    // The matrices apply to gamma-encoded-then-linearized display values; clip as a display would.
    const display = rgb.map(encode).map(decode) as Rgb;
    return matrix.map(row => Math.min(1, Math.max(0, row[0] * display[0] + row[1] * display[1] + row[2] * display[2]))) as Rgb;
}
const distance = (a: Rgb, b: Rgb) => Math.hypot(...oklab(a).map((v, i) => (v - oklab(b)[i]) * 100));

const surfaces = ["bg", "surface-panel", "surface", "surface-raised"];
// Body copy wants APCA Lc 75; secondary text, links and status text Lc 60 (both well past WCAG AA).
const bodyText = ["text"];
const secondaryText = ["text-soft", "text-muted", "quiet-action", "link", "focus", "deal", "warning", "error-text", "grade-text", "verified", "move-up", "move-down", "foil-cyan", "foil-lavender", "foil-pink", "foil-gold", "foil-mint"];

test("every text color reads on every surface (WCAG 2 AA and APCA)", () => {
    for (const background of surfaces) {
        for (const text of [...bodyText, ...secondaryText]) {
            assert.ok(wcag(text, background) >= 4.5, `--${text} on --${background}: WCAG ${wcag(text, background).toFixed(2)} < 4.5`);
            const floor = bodyText.includes(text) ? 75 : 60;
            assert.ok(apca(text, background) >= floor, `--${text} on --${background}: APCA Lc ${apca(text, background).toFixed(1)} < ${floor}`);
        }
    }
});

test("text placed on filled colors reads", () => {
    for (const [text, fill] of [["on-deal", "deal"], ["on-primary", "primary"], ["foil-lavender", "grade-label"], ["on-primary", "primary-hover"], ["on-primary", "foil-lavender"], ["chosen", "chosen-fill"], ["text", "chosen-fill"], ["text-soft", "chosen-fill"], ["text-muted", "chosen-fill"], ["primary", "surface-selected-strong"], ["deal", "deal-fill"], ["text-soft", "deal-fill"]]) {
        assert.ok(wcag(text, fill) >= 4.5, `--${text} on --${fill}: WCAG ${wcag(text, fill).toFixed(2)}`);
        assert.ok(apca(text, fill) >= 60, `--${text} on --${fill}: APCA Lc ${apca(text, fill).toFixed(1)}`);
    }
});

test("the grade result reads on its lavender panels, and the amber area on its tile and pill", () => {
    const css = fs.readFileSync(path.join(root, "client/src/components/grade/PhotoGrader.module.css"), "utf8");
    const tint = (selector: string) => {
        const rule = css.slice(css.indexOf(`\n${selector} {`)).match(/background: color-mix\(in oklab, var\(--section-grade\) (\d+)%, var\(--surface\)\)/);
        assert.ok(rule, `${selector} is tinted with the Grade color`);
        return mix("section-grade", Number(rule[1]), "surface");
    };
    const panel = tint(".hero"), main = tint(".grade[data-main]");
    for (const [text, background] of [["section-grade", panel], ["text", panel], ["section-grade", main], ["text", main], ["warning", "surface"], ["warning", "surface-raised"]] as [string, Paint][]) {
        assert.ok(wcag(text, background) >= 4.5, `--${text}: WCAG ${wcag(text, background).toFixed(2)}`);
        assert.ok(apca(text, background) >= 60, `--${text}: APCA Lc ${apca(text, background).toFixed(1)}`);
    }
});

test("a mover's percent reads on its pill, and its words on the lit first row", () => {
    const css = fs.readFileSync(path.join(root, "client/src/components/movers/MoversPage.module.css"), "utf8");
    const pill = css.match(/\.colPct \{[^}]*color-mix\(in oklab, var\(--dir\) (\d+)%, var\(--surface-panel\)\)/), wash = css.match(/\[data-top="1"\] \{ --wash: (\d+)%/);
    assert.ok(pill && wash, "the top rows are tinted with the direction color");
    for (const direction of ["move-up", "move-down"]) {
        const row = mix(direction, Number(wash[1]), "surface-panel");
        for (const [text, background] of [[direction, mix(direction, Number(pill[1]), "surface-panel")], [direction, row], ["text", row], ["text-muted", row]] as [string, Paint][]) {
            assert.ok(wcag(text, background) >= 4.5, `--${text}, ${direction}: WCAG ${wcag(text, background).toFixed(2)}`);
            // The rank and percent are 18px or more and extra bold, where APCA asks for Lc 45.
            assert.ok(apca(text, background) >= (text === direction ? 45 : 60), `--${text}, ${direction}: APCA Lc ${apca(text, background).toFixed(1)}`);
        }
    }
});

test("control outlines and signal colors reach 3:1 against the surfaces they sit on", () => {
    for (const background of surfaces) for (const signal of ["border-control", "error", "focus", "deal", "warning", "primary", "chosen", "deal-edge"]) {
        assert.ok(wcag(signal, background) >= 3, `--${signal} on --${background}: ${wcag(signal, background).toFixed(2)}`);
    }
});

test("the phone's dock reads on its open sheet and on the tabs under it", () => {
    for (const [text, background, floor] of [["text", "dock-sheet", 4.5], ["text-soft", "dock-sheet", 4.5], ["dock-tab", "dock-sheet", 4.5], ["text", "bg", 4.5], ["dock-tab", "bg", 4.5]] as [string, Paint, number][])
        assert.ok(wcag(text, background) >= floor, `--${text} on --${background}: WCAG ${wcag(text, background).toFixed(2)}`);
    // Closed, there is no box: the tabs stay readable over the brightest thing that can scroll under them, a white card picture.
    // Browsers blend see-through layers in display values, not linear light.
    const overWhite = (name: string) => {
        const [, l, c, h, alpha] = resolve(name).match(/^oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\/\s*([\d.]+)\)$/)!.map(Number);
        return linear([l / 100, c, h]).map(v => decode(encode(v) * alpha + 1 - alpha)) as Rgb;
    };
    for (const [color, shade, floor] of [["dock-tab", "dock-fade-name", 4.5], ["text", "dock-fade-name", 4.5], ["dock-tab", "dock-fade-top", 3], ["text", "dock-fade-top", 3]] as [string, string, number][])
        assert.ok(wcag(color, overWhite(shade)) >= floor, `--${color} over a white picture: WCAG ${wcag(color, overWhite(shade)).toFixed(2)}`);
});

test("the verified deal is the most chromatic color in the interface", () => {
    const deal = lch("deal")[1];
    for (const name of ["warning", "error", "error-text", "focus", "link", "grade", "foil-cyan", "foil-lavender", "foil-pink", "foil-gold", "foil-mint", "chosen", "move-up", "move-down"]) {
        assert.ok(lch(name)[1] < deal, `--${name} chroma ${lch(name)[1]} must stay below the deal's ${deal}`);
    }
});

test("the words on Find's best deal read where its panel is greenest", () => {
    const css = fs.readFileSync(path.join(root, "client/src/components/find/CardsToBeat.module.css"), "utf8");
    const share = css.match(/\.spot\[data-won\] \{[^}]*color-mix\(in oklab, var\(--deal-fill\) (\d+)%, var\(--surface\)\)/);
    assert.ok(share, "the crowned spot is tinted with the deal color");
    const greenest = mix("deal-fill", Number(share[1]), "surface");
    for (const text of ["text", "text-soft", "quiet-action", "link", "deal"]) {
        assert.ok(wcag(text, greenest) >= 4.5, `--${text}: WCAG ${wcag(text, greenest).toFixed(2)}`);
        assert.ok(apca(text, greenest) >= 60, `--${text}: APCA Lc ${apca(text, greenest).toFixed(1)}`);
    }
});

test("Find's best pick reads all over its blue card", () => {
    const pairs: [string, string][] = ["text", "text-soft", "ocean-quiet", "deal", "link", "warning"].flatMap(text => [[text, "ocean-high"], [text, "ocean-low"]] as [string, string][]);
    for (const [text, background] of [...pairs, ["deal", "ocean-badge"], ["ocean-grade", "ocean-chip"], ["ocean-grade", "ocean-ask"], ["on-primary", "ocean-action"], ["on-primary", "ocean-action-end"]]) {
        assert.ok(wcag(text, background) >= 4.5, `--${text} on --${background}: WCAG ${wcag(text, background).toFixed(2)}`);
        assert.ok(apca(text, background) >= 60, `--${text} on --${background}: APCA Lc ${apca(text, background).toFixed(1)}`);
    }
    for (const background of ["ocean-high", "ocean-low"]) for (const edge of ["ocean-edge", "ocean-ask-edge"]) assert.ok(wcag(edge, background) >= 3, `--${edge} on --${background}: ${wcag(edge, background).toFixed(2)}`);
    for (const name of ["ocean-grade", "ocean-action", "ocean-action-end"]) assert.ok(lch(name)[1] < lch("deal")[1], `--${name} stays calmer than the deal`);
});

test("neutrals share one hue and step up in lightness", () => {
    const steps = ["surface-image", "bg", "surface-panel", "surface", "surface-raised", "surface-hover"].map(lch);
    for (let i = 1; i < steps.length; i++) assert.ok(steps[i][0] > steps[i - 1][0], "each surface is lighter than the one beneath it");
    for (const [, chroma, hue] of steps) { assert.ok(chroma <= 0.04, "neutrals stay low-chroma"); assert.ok(Math.abs(hue - 278) <= 2, "neutrals share hue 278"); }
});

test("Recent cards reads on the tint of each page's color", () => {
    const css = fs.readFileSync(path.join(root, "client/src/components/history/History.module.css"), "utf8");
    const shares = [...css.matchAll(/background: (?:linear-gradient\(90deg, )?color-mix\(in oklab, var\(--accent\) (\d+)%/g)].map(match => Number(match[1]));
    assert.equal(shares.length, 3, "a row, the open row and the main figure");
    for (const accent of ["section-find", "section-value", "section-flip", "section-grade"]) for (const text of ["text", "text-soft", "text-muted", accent]) {
        const tint = mix(accent, Math.max(...shares), "surface-panel");
        assert.ok(wcag(text, tint) >= 4.5, `--${text} on ${accent}: WCAG ${wcag(text, tint).toFixed(2)}`);
        assert.ok(apca(text, tint) >= 60, `--${text} on ${accent}: APCA Lc ${apca(text, tint).toFixed(1)}`);
    }
});

test("deal, warning and error stay apart for color-blind viewers", () => {
    const trio = ["deal", "warning", "error"].map(name => linear(lch(name)));
    for (const [kind, matrix] of [["typical vision", undefined], ...Object.entries(deficiencies)] as Array<[string, number[][] | undefined]>) {
        const seen = trio.map(color => simulate(color, matrix));
        const closest = Math.min(distance(seen[0], seen[1]), distance(seen[0], seen[2]), distance(seen[1], seen[2]));
        // About 10 or more reads as clearly different; status shapes (✓ ▲ ✕) back it up regardless.
        assert.ok(closest >= 12, `${kind}: closest pair is ΔE ${closest.toFixed(1)}`);
    }
});

test("the five conditions stay apart for color-blind viewers, step down in lightness and never look like a warning or an error", () => {
    const names = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"].map(name => `condition-${name}`), colors = names.map(name => linear(lch(name)));
    for (const [kind, matrix] of [["typical vision", undefined], ...Object.entries(deficiencies)] as Array<[string, number[][] | undefined]>) {
        const seen = colors.map(color => simulate(color, matrix));
        seen.forEach((color, i) => {
            for (const other of names.keys()) if (other > i) assert.ok(distance(color, seen[other]) >= 9, `${kind}: --${names[i]} and --${names[other]} are ΔE ${distance(color, seen[other]).toFixed(1)} apart`);
            for (const signal of ["error", "warning", "deal", "foil-cyan"]) assert.ok(distance(color, simulate(linear(lch(signal)), matrix)) >= 5, `${kind}: --${names[i]} is too close to --${signal}`);
        });
    }
    names.forEach((name, i) => {
        assert.ok(!i || lch(name)[0] < lch(names[i - 1])[0], `--${name} is darker than the better condition before it`);
        assert.ok(lch(name)[1] < lch("deal")[1], `--${name} stays calmer than the deal`);
        for (const background of ["surface-panel", "surface", "ocean-high", "ocean-low"]) assert.ok(wcag(name, background) >= 3, `--${name} on --${background}: ${wcag(name, background).toFixed(2)}`);
    });
    for (const background of ["surface-panel", "surface"]) assert.ok(wcag("leading-edge", background) >= 3);
    assert.ok(wcag("link", "surface-selected") >= 4.5 && apca("link", "surface-selected") >= 60, "the words on the leading badge read");
});

test("Movers up and down stay apart for color-blind viewers", () => {
    const [up, down] = ["move-up", "move-down"].map(name => linear(lch(name)));
    // Green and red text that both pass APCA Lc 60 on these dark surfaces can't also differ in lightness
    // enough for deuteranopia (no pair does). There the ▲/▼ arrows and +/− signs carry direction, and
    // the page names the list (Rising / Falling). Every other kind of vision must see the colors apart.
    for (const [kind, matrix] of [["typical vision", undefined], ...Object.entries(deficiencies).filter(([kind]) => kind !== "deuteranopia")] as Array<[string, number[][] | undefined]>) {
        const gap = distance(simulate(up, matrix), simulate(down, matrix));
        assert.ok(gap >= 12, `${kind}: up and down are ΔE ${gap.toFixed(1)} apart`);
    }
    const page = fs.readFileSync(path.join(root, "client/src/components/movers/parts.tsx"), "utf8");
    assert.match(page, /<Arrow direction=\{direction\}/, "every move shows its ▲/▼ arrow");
    assert.ok(lch("move-up")[0] < lch("deal")[0], "rising green stays darker than the deal");
    assert.ok(lch("move-down")[0] > lch("error")[0] && lch("move-down")[1] < lch("error")[1], "falling coral stays lighter and softer than the error red");
});

test("Pokescout's graph line stays apart from the two source lines and reads on the page", () => {
    for (const source of ["foil-cyan", "foil-gold"]) for (const [kind, matrix] of [["typical vision", undefined], ...Object.entries(deficiencies)] as Array<[string, number[][] | undefined]>) {
        const gap = distance(simulate(linear(lch("line-pokescout")), matrix), simulate(linear(lch(source)), matrix));
        assert.ok(gap >= 15, `${kind}: --line-pokescout and --${source} are ΔE ${gap.toFixed(1)} apart`);
    }
    for (const background of surfaces) assert.ok(wcag("line-pokescout", background) >= 3);
    assert.ok(lch("line-pokescout")[1] < lch("deal")[1], "it stays quieter than the deal");
});

test("components use tokens instead of their own colors", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full); else if (/\.(css|tsx?)$/.test(entry.name) && full !== tokensFile) files.push(full);
    } };
    walk(path.join(root, "client/src"));
    const offenders: string[] = [];
    for (const file of files) {
        const text = fs.readFileSync(file, "utf8")
            // Comments may name colors; mask stencils are geometry, not color.
            .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, "$1")
            .replace(/linear-gradient\(#000 0 0\)/g, "").replace(/linear-gradient\(90deg, #000 \d+%, transparent\)/g, "");
        for (const match of text.matchAll(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(|\b(?:white|black)\b(?=[\s;,)])/g)) {
            const line = text.slice(0, match.index).split("\n").length;
            offenders.push(`${path.relative(root, file)}:${line} ${match[0]}`);
        }
    }
    assert.deepEqual(offenders, [], "colors belong in client/src/styles/tokens.css");
});

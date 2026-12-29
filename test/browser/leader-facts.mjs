// The leading slab's price check and listing details, through a whole graded search. No logins or provider requests.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { dealCriteriaKey, dealEvidenceKey } from "../../shared/deals.ts";
import { clearStampArea } from "../search/printing-fixture.ts";
import { fixtureServer } from "./fixture-server.mjs";

const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015", zip = "60601", at = new Date().toISOString();
const inDays = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const criteria = { name: "Growlithe", number: "28/102", set: "Base Set", condition: "any", grader: "PSA", grade: "9", finish: "non-holo", edition: "first-edition", maxPrice: null, minPrice: null };
const art = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="250" height="350"><rect width="250" height="350" fill="#b8522e"/><rect x="20" y="20" width="210" height="60" fill="#eee"/></svg>');
const listings = [500, 407, 457.12, 610].map((total, i) => ({ id: `v1|12000000000${i}|0`, title: "1999 Pokemon Base Set 1st Edition Growlithe 28/102 PSA 9 MINT", url: `https://www.ebay.com/itm/12000000000${i}`,
    image: art, images: [art], sourceFingerprint: String(i).repeat(64), price: total - (i === 1 ? 5 : 0), shipping: i === 1 ? 5 : 0, total, seller: { username: "fixture", feedbackPercentage: 99.8, feedbackScore: 12345 },
    condition: "Graded", checkedAt: at, detailStatus: "refreshed", match: "candidate", reasons: [], arrives: { from: inDays(4), to: inDays(8) }, returnDays: 30 }));
const review = row => ({ listingId: row.id, checkedAt: at, sourceFingerprint: row.sourceFingerprint, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed",
    mode: "deep", reviewStage: "condition", conditionStatus: "not-required", reviewStatus: "complete", printingStatus: "not-required", summary: "Fixture", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [],
    photos: [{ url: art, index: 1 }], limitations: "", reviewedPhotoCount: 1, availablePhotoCount: 1, photoCoverage: { attempted: 1, failed: 0, omitted: 0, duplicates: 0 }, eligibleForComparison: true,
    slabLabel: { grade: "9", grader: "PSA", edition: "first-edition", finish: "non-holo", photoIndex: 1 },
    resolvedIdentity: ["grader", "grade"].map(field => ({ field, source: "photo", value: criteria[field], photoIndices: [1], evidence: "Label", sellerCorrections: [] })),
    refreshedTerms: { price: row.price, shipping: row.shipping, total: row.total, shippingDestination: zip, checkedAt: at, availability: "ACTIVE" } });
const reviews = Object.fromEntries(listings.map(row => [row.id, { screened: true, result: review(row), offerChecked: true }]));
const evaluation = indexes => {
    const rows = indexes.map(i => listings[i]).sort((a, b) => a.total - b.total);
    return { status: "complete", searchId, criteriaKey: dealCriteriaKey(criteria), shippingDestination: zip, checkedAt: at, basis: "current-offer-comparison",
        recommendations: rows.slice(0, 3).map((row, i) => ({ listingId: row.id, label: i ? "good-deal" : "best-overall", reason: "Lowest delivered price.", sourceFingerprint: row.sourceFingerprint, total: row.total })),
        evaluatedListingIds: rows.map(row => row.id), excludedListingIds: [], evidence: rows.map(row => ({ listingId: row.id, key: dealEvidenceKey(reviews[row.id].result) })), marketComparisons: [], notice: "" };
};
// The same listings as an ungraded search for one condition, which also has a single spot.
const rawCriteria = { ...criteria, grader: "raw", grade: "", condition: "near-mint" };
const rawReviews = Object.fromEntries(listings.map(row => {
    const { slabLabel: _, ...rest } = review(row);
    return [row.id, { screened: true, offerChecked: true, result: { ...rest, photos: [...rest.photos, { index: 2, url: "/favorites/base1-4.png?reverse" }], reviewedPhotoCount: 2, availablePhotoCount: 2, photoCoverage: { ...rest.photoCoverage, attempted: 2 }, conditionStatus: "complete", printingAssessment: clearStampArea(), identityAnalysis: "full-photo-assessment",
        conditionAssessment: { condition: "near-mint", grade: 8, cgcGrade: 8.5, summary: "Minor wear", confidence: "high", coverage: { front: true, back: true, surface: true }, findings: [{ area: "surface", severity: "minor", detail: "Minor wear", photoIndices: [1] }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }] } } }];
}));
const rawOutcome = () => {
    const deal = evaluation([0, 1, 2, 3]);
    return { type: "outcome", outcome: { status: "complete", note: "", criteria: rawCriteria, reviews: rawReviews, groups: [], evaluation: { ...deal, criteriaKey: dealCriteriaKey(rawCriteria),
        evidence: deal.evidence.map(({ listingId }) => ({ listingId, key: dealEvidenceKey(rawReviews[listingId].result) })) } } };
};
const fromCopy = i => ({ type: "sales", sales, salesSource: { searchId, listingId: listings[i].id, sourceFingerprint: listings[i].sourceFingerprint } });
const sales = { label: "PSA 9", usual: 465, count: 10, days: 90, prices: [462, 450, 478, 505, 440, 466, 431, 520, 470, 459] };
const batch = { type: "batch", criteria, data: { searchId, query: "Growlithe", checkedAt: at, shippingDestination: zip, totalFound: 4, searched: 4, detailChecks: 4, excluded: 0, verified: [], candidates: listings,
    identityCandidateIds: listings.map(row => row.id), best: null, notice: "" } };
const reviewed = (i, completed) => ({ type: "reviewed", listingId: listings[i].id, entry: reviews[listings[i].id], completed });
const outcome = (indexes, status = "complete") => ({ type: "outcome", outcome: { status, note: "", criteria, reviews: Object.fromEntries(indexes.map(i => [listings[i].id, reviews[listings[i].id]])), groups: [], evaluation: evaluation(indexes) } });

test("a graded search shows what its leader usually sells for and what comes with it, from the first copy to the finish", async t => {
    const server = await fixtureServer(t), root = server.resolvedUrls.local[0], origin = new URL(root).origin;
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const start = async (width, wanted = criteria) => {
        const page = await browser.newPage({ viewport: { width, height: 1000 }, hasTouch: width < 1000, reducedMotion: "reduce", deviceScaleFactor: process.env.POKESCOUT_SHOTS && width < 1000 ? 2 : 1 });
        page.setDefaultTimeout(8000);
        page.errors = [];
        page.on("pageerror", error => page.errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width,initial-scale=1"><main id="root" style="max-width:1576px;margin:auto;padding:16px"></main>' });
            if (url.pathname === "/api/card-search/interpret") return route.fulfill({ json: { input: "Growlithe", criteria: wanted, choices: [], catalogStatus: "skipped", requiresReview: false } });
            if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { zip, costUsd: 0 } });
            return route.continue();
        });
        await page.goto(root);
        await page.evaluate(async () => {
            // The test sends the run's events one at a time.
            const real = window.fetch, stream = new TransformStream(), writer = stream.writable.getWriter();
            window.send = events => { for (const event of events) writer.write(new TextEncoder().encode(JSON.stringify(event) + "\n")); };
            window.fetch = (input, init) => String(input).endsWith("/api/card-search/run") ? Promise.resolve(new Response(stream.readable)) : real(input, init);
            const { React, createRoot, CardSearch } = await import("/test/browser/raw-fixture.jsx");
            createRoot(document.getElementById("root")).render(React.createElement(CardSearch, { onShippingSettings() {} }));
        });
        const field = page.getByRole("textbox", { name: "Card name" });
        await field.fill("Growlithe");
        await field.press("Enter");
        page.send = events => page.evaluate(list => window.send(list), events);
        await page.send([{ ...batch, criteria: wanted }, { type: "phase", phase: "reviewing", total: 4 }, ...listings.map(row => ({ type: "started", listingId: row.id }))]);
        page.box = page.getByRole("region", { name: "Card to beat" });
        page.leader = page.box.getByRole("listitem");
        page.size = () => page.leader.evaluate(element => { const { width, height } = element.getBoundingClientRect(); return [Math.round(width), Math.round(height)]; });
        page.shot = name => process.env.POKESCOUT_SHOTS && page.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/${name}-${width}.png`, fullPage: true });
        return page;
    };
    const finished = async (page, count = 3) => {
        const picks = page.getByRole("list", { name: "Best picks" });
        await picks.waitFor();
        assert.equal(await page.box.count(), 0);
        assert.equal(await picks.locator(":scope > li").count(), count);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.deepEqual(page.errors, []);
    };
    const expand = async page => {
        if (page.viewportSize().width <= 640) {
            const summary = page.box.locator("summary");
            assert.ok((await summary.boundingBox()).height >= 44);
            if (process.env.POKESCOUT_SHOTS) await page.box.screenshot({ path: `${process.env.POKESCOUT_SHOTS}/compact-${page.viewportSize().width}.png`, scale: "css" });
            await summary.tap();
        }
    };
    const clean = async page => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page scrolls sideways");
        const problems = await page.leader.evaluate(element => {
            const card = element.querySelector("article").getBoundingClientRect(), found = [];
            for (const item of element.querySelectorAll("h6, p, dt, dd, a, [class*=pin], [class*=usualText], [class*=dot]")) {
                const box = item.getBoundingClientRect();
                if (box.left < card.left || box.right > card.right + 1 || box.top < card.top || box.bottom > card.bottom) found.push(`outside: ${item.textContent}`);
                if (item.scrollWidth > item.clientWidth + 1 && item.clientWidth) found.push(`cut: ${item.textContent}`);
            }
            const boxes = [...element.querySelectorAll("[class*=pin]")].map(item => item.getBoundingClientRect());
            boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => { if (a.left < b.right && b.left < a.right) found.push("pins overlap"); }));
            return found;
        });
        assert.deepEqual(problems, []);
        assert.deepEqual(page.errors, []);
    };

    await t.test("at every size it fits, keeps its height when the sales arrive, and links to the listing", async () => {
        await Promise.all([360, 390, 820, 1440, 2560].map(async width => {
            const page = await start(width);
            await page.send([reviewed(0, 1), { type: "preview", evaluation: evaluation([0]) }]);
            await expand(page);
            await page.box.getByText("Looking up what they sold for").waitFor();
            const waiting = await page.size();
            await clean(page);
            await page.send([fromCopy(0)]);
            await page.box.getByText(/PSA 9 for sale/).waitFor();
            await page.box.getByText("Past sales estimate").waitFor();
            await page.shot("comparison");
            assert.deepEqual(await page.size(), waiting, `the box changed size at ${width}`);
            await page.send([reviewed(1, 2), reviewed(2, 3), { type: "preview", evaluation: evaluation([0, 1, 2]) }]);
            await page.box.getByText("Past sales estimate").waitFor({ state: "detached" });
            assert.equal(await page.box.getByText("Past sales estimate").count(), 0);
            await clean(page);
            await page.shot("searching");
            const link = page.box.getByRole("link", { name: /See it on eBay/ });
            assert.equal(await link.getAttribute("href"), "https://www.ebay.com/itm/120000000001");
            assert.ok((await link.boundingBox()).height >= (width < 1000 ? 44 : 36));
            await link.scrollIntoViewIfNeeded();
            await link.click({ trial: true, timeout: 3000 });
            assert.ok(await link.evaluate(element => { const { x, y, width, height } = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(x + width / 2, y + height / 2)); }), "something covers the link");
            for (const words of ["$5", "99.8% positive · 12,345 feedback", "30 days"]) await page.box.getByText(words, { exact: true }).waitFor();
            await page.send([reviewed(3, 4), outcome([0, 1, 2, 3])]);
            await finished(page);
            assert.match(await page.getByText(/Lowest matching pick/).innerText(), /\$407.*In stock when checked/);
            await page.shot("finished");
            await page.close();
        }));
    });

    await t.test("with no sales to show, the details stand on their own", async () => {
        await Promise.all([390, 1440].map(async width => {
            const page = await start(width);
            await page.send([reviewed(0, 1), { type: "preview", evaluation: evaluation([0]) }, { type: "sales", sales: null }]);
            await expand(page);
            await page.box.getByRole("link", { name: /See it on eBay/ }).waitFor();
            assert.equal(await page.box.getByText(/sales|sold for/).count(), 0);
            await clean(page);
            await page.shot("no-sales");
            await page.close();
        }));
    });

    await t.test("the ranked list replaces the single leader with or without sales and for one ungraded condition", async () => {
        const cases = [["with sales", criteria, sales], ["without sales", criteria, null], ["ungraded", rawCriteria]];
        for (const width of [820, 1440, 1900]) await Promise.all(cases.map(async ([name, wanted, given]) => {
            const page = await start(width, wanted), raw = wanted === rawCriteria, all = [0, 1, 2, 3];
            await page.send(all.map(i => raw ? { type: "reviewed", listingId: listings[i].id, entry: rawReviews[listings[i].id], completed: i + 1 } : reviewed(i, i + 1)));
            await page.send(raw ? [rawOutcome()] : [{ type: "preview", evaluation: evaluation(all) }, { type: "sales", sales: given }, outcome(all)]);
            await finished(page);
            await page.shot(`filled-${name.replace(" ", "-")}`);
            await page.close();
        }));
    });

    await t.test("a budget-limited search replaces the leader and crowns nothing", async () => {
        const page = await start(390);
        await page.send([reviewed(0, 1), reviewed(1, 2), { type: "preview", evaluation: evaluation([0, 1]) }, fromCopy(1)]);
        await expand(page);
        await page.box.getByText("Past sales estimate").waitFor();
        const searchStop = page.getByRole("button", { name: "Stop and show what's found", exact: true });
        const progressStop = page.getByRole("button", { name: "Stop checking", exact: true });
        await progressStop.waitFor();
        await searchStop.waitFor();
        assert.equal(await page.getByRole("button", { name: /Stop/ }).count(), 2);
        await page.send([outcome([0, 1], "limited")]);
        await searchStop.waitFor({ state: "detached" });
        await progressStop.waitFor({ state: "detached" });
        await finished(page, 2);
        assert.equal(await page.getByRole("button", { name: /Stop/ }).count(), 0);
        assert.equal(await page.getByText("✓ Best pick").count(), 0);
        assert.equal(await page.getByText(/not checked|listings set aside/i).count(), 0);
        await page.shot("limited");
        await page.close();
    });

    await t.test("a scratched case is told on the leader, the pick and a runner-up", async () => {
        const marks = { 1: "Seller reports scratches on the back of the case.", 2: "Seller reports scratches on the case." };
        for (const [i, text] of Object.entries(marks)) reviews[listings[i].id].result.slabLabel.holderWarning = text;
        await Promise.all([360, 390, 820, 1440, 2560].map(async width => {
            const page = await start(width), all = [0, 1, 2, 3];
            await page.send([...all.map(i => reviewed(i, i + 1)), { type: "preview", evaluation: evaluation(all) }, { type: "sales", sales }]);
            await page.leader.getByText(width <= 640 ? "Case scratches" : "Scratches", { exact: true }).waitFor();
            await page.send([outcome(all)]);
            for (const text of Object.values(marks)) await page.getByText(text).waitFor();
            await finished(page);
            await page.shot("scratched-case");
            await page.close();
        }));
        for (const i of Object.keys(marks)) delete reviews[listings[i].id].result.slabLabel.holderWarning;
    });
});

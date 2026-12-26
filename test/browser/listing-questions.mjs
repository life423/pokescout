import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { fixtureServer } from "./fixture-server.mjs";
import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";

// Asking about one copy: the starters fit the card, the newest answer and the box stay in view, and a copy that can't be asked about says why.
test("questions about a copy stay in view, keep the box ready and say when they can't be asked", async t => {
    const server = await fixtureServer(t), browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const origin = server.resolvedUrls.local[0];
    for (const width of [360, 390, 820, 1440, 2560]) {
        const height = width < 700 ? 800 : width < 2000 ? 900 : 1416, page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
        page.setDefaultTimeout(15_000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(origin).origin) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="950" height="1600"><rect width="100%" height="100%" fill="#7a6a50"/></svg>' });
            return url.pathname === "/" ? route.fulfill({ contentType: "text/html", body: '<meta name="viewport" content="width=device-width"><main id="root"></main>' }) : route.continue();
        });
        await page.goto(origin);
        await page.evaluate(async () => {
            const { React, createRoot, flushSync, SearchListingCard } = await import("/test/browser/raw-fixture.jsx");
            const root = createRoot(document.getElementById("root")), at = "2026-12-24T12:00:00Z";
            window.show = (set, reason) => {
                const listing = { id: "v1|123456789012|0", sourceFingerprint: "one", title: "Growlithe 28/102", url: "https://www.ebay.com/itm/123456789012", price: 4, shipping: 1, total: 5, condition: "Ungraded", images: ["https://i.ebayimg.com/a.jpg"], reasons: [], match: "candidate", checkedAt: at, seller: { username: "seller", feedbackPercentage: 100, feedbackScore: 3081 } };
                const result = { sourceFingerprint: "one", listingId: listing.id, checkedAt: at, verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed", mode: "deep", reviewStage: "condition", reviewStatus: "complete", printingStatus: "not-required", summary: "", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [], limitations: "",
                    resolvedIdentity: [{ field: "set", value: set, source: "photo", photoIndices: [1], evidence: "The set symbol.", sellerCorrections: [] }], photos: [{ url: listing.images[0], index: 1 }], reviewedPhotoCount: 1, availablePhotoCount: 1, photoCoverage: { attempted: 1, failed: 0, omitted: 0, duplicates: 0 }, eligibleForComparison: true,
                    conditionStatus: "complete", conditionAssessment: { condition: "near-mint", grade: 7, summary: "Light wear on the back.", findings: [{ area: "corners", severity: "minor", photoIndices: [1], detail: "Light whitening." }] } };
                const onAsk = question => new Promise((resolve, reject) => { window.answer = () => /fail/.test(question) ? reject(new Error("The answer didn't load. Try again in a moment.")) : resolve({ answer: "The back corners show light whitening, most visible at the lower left. The front corners look sharp.", photoIndices: [1] }); });
                flushSync(() => root.render(React.createElement(SearchListingCard, { key: set + reason, listing, review: { state: { screened: true, result }, onStop() {} }, onAsk, chatDisabled: Boolean(reason), chatDisabledReason: reason })));
            };
        });
        await page.evaluate(() => window.show("Base Set"));
        await page.getByRole("button", { name: "Ask about this copy" }).click();
        const field = page.getByLabel("Your question about this copy"), starters = page.getByLabel("Suggested questions").getByRole("button");
        await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
        assert.deepEqual(await starters.allInnerTexts(), ["How are the back corners?", PHOTO_GRADES_SHOWN ? "What holds the grade back?" : "Where is the wear?", "Is this the 1st Edition?"]);
        for (const [index, question] of ["Is it creased?", "How are the corners?", "Would it grade a 9?", "please fail"].entries()) {
            await field.fill(question);
            if (index % 2) await field.press("Enter"); else await page.getByRole("button", { name: "Ask", exact: true }).click();
            await page.getByText("Reading what the photos showed…").waitFor();
            // A phone closes the keyboard for a box that is read-only or loses the cursor.
            assert.deepEqual(await field.evaluate(box => [box === document.activeElement, box.readOnly, box.disabled]), [true, false, false], "the keyboard stays up while an answer loads");
            await page.evaluate(() => window.answer());
            if (index < 3) await page.waitForFunction(count => document.querySelectorAll('[role="log"] > div').length === count, (index + 1) * 2);
            else await page.getByRole("alert").waitFor();
            await page.waitForFunction(() => { const box = document.querySelector("textarea").getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; });
        }
        assert.equal(await field.inputValue(), "please fail", "a question that failed can be sent again");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}: no sideways scroll`);
        if (process.env.POKESCOUT_UI_AUDIT === "1") await page.screenshot({ path: `output/questions-${width}.png` });
        // A set with one edition isn't asked about editions.
        await page.evaluate(() => window.show("Obsidian Flames"));
        await page.getByRole("button", { name: "Ask about this copy" }).click();
        assert.equal(await starters.count(), 2);
        // No button leads to a box that can't answer; the opened listing says why.
        await page.evaluate(() => window.show("Base Set", "You can ask when the search is done."));
        assert.equal(await page.getByRole("button", { name: "Ask about this copy" }).count(), 0);
        await page.getByRole("button", { name: "View listing details" }).click();
        await page.getByText("You can ask when the search is done.").waitFor();
        assert.deepEqual(errors, []);
        await page.close();
    }
});

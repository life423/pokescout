import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const page = await fs.readFile(new URL("../../client/public/ebay-return.html", import.meta.url), "utf8");
const script = await fs.readFile(new URL("../../client/public/ebay-return.js", import.meta.url), "utf8");

function land(query: string) {
    let target: string | null = null;
    const status = { textContent: "" };
    vm.runInNewContext(script, {
        URL, URLSearchParams,
        location: { search: query, pathname: "/ebay-return.html", replace: (href: string) => { target = href; } },
        history: { replaceState() {} },
        document: { getElementById: () => status },
    });
    return { target: target as string | null, status: status.textContent };
}

test("the return page has no inline script, which the app's Content-Security-Policy would block", () => {
    assert.doesNotMatch(page, /<script>/);
    assert.match(page, /<script src="\/ebay-return\.js"><\/script>/);
});

test("the shared eBay return page sends each sign-in back only to the hosted app or this computer", () => {
    assert.equal(land("?state=h.abc&code=xyz").target, "https://pokescout.drewclark.io/ebay/connection/callback?state=h.abc&code=xyz");
    assert.equal(land("?state=l3019.abc&code=xyz").target, "http://localhost:3019/ebay/connection/callback?state=l3019.abc&code=xyz");
    assert.equal(land("?state=abc&error=access_denied").target, "http://localhost:3017/ebay/connection/callback?state=abc&error=access_denied");
    // Anything else in the state cannot pick another host.
    assert.equal(new URL(land("?state=l3019@evil.example.abc&code=x").target!).host, "localhost:3017");
    assert.equal(new URL(land("?state=hevil.example&code=x").target!).host, "localhost:3017");
    assert.equal(land("?state=h.abc").target, null);
    assert.match(land("").status, /Open Pokescout/);
    assert.doesNotMatch(page + land("").status, /snip/i);
});

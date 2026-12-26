import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { builtPageName, namePage } from "../../server/lib/page-build.ts";

test("the server names the page it was built with, and says nothing when there is none", t => {
    const folder = mkdtempSync(path.join(tmpdir(), "page-build-")), file = path.join(folder, "index.html");
    t.after(() => rmSync(folder, { recursive: true }));
    assert.equal(builtPageName(file), undefined);
    writeFileSync(file, "<head></head>");
    assert.equal(builtPageName(file), undefined);
    writeFileSync(file, '<head><meta name="pokescout-page" content="0f1e2d3c4b5a6978"></head>');
    assert.equal(builtPageName(file), "0f1e2d3c4b5a6978");
    const sent: string[] = [], res = { set: (name: string, value: string) => sent.push(`${name}: ${value}`) } as never;
    let passed = 0;
    namePage(undefined)({} as never, res, () => { passed++; });
    namePage("abc")({} as never, res, () => { passed++; });
    assert.deepEqual([sent, passed], [["X-Pokescout-Page: abc"], 2]);
});

/** Replays every saved search in which Find once picked wrongly, free of charge.
 * The saved searches hold listing data, so they live outside the repository:
 *   npm run find:cases -- <folder>        (or POKESCOUT_FIND_CASES, or data/find-cases)
 * Exit code 1 means a case that used to pass is broken. */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { forListing, recommendations } from "../server/search/deal-evaluation.ts";
import type { CardSearchRequest } from "../shared/card-search.ts";
import { supportedQuality } from "../shared/deals.ts";
import type { ConditionCode } from "../shared/photo-grade.ts";
import { isModernSet } from "../shared/sets.ts";
import { fillPrices } from "../server/search/final-order.ts";

export interface FindCase {
    card: string;
    /** What must be true, in plain words, and who said so. */
    must: string;
    source: string;
    /** Item numbers that may come first. Any other first pick needs a look before it counts. */
    first: string[];
    /** Item numbers known to be a worse buy than one in `first`. */
    worse?: string[];
    /** Item numbers that must be somewhere in the five. */
    inFive?: string[];
    /** The case fails today. It is reported and stops nothing. */
    knownFailing?: boolean;
    /** Nobody has settled which copy is right. What leads is reported and stops nothing. */
    notSettled?: boolean;
    criteria: Required<CardSearchRequest>;
    /** What the card sold for in each condition at the time. Without them only the usual gaps between conditions are known. */
    prices?: Partial<Record<ConditionCode, number>>;
    copies: Parameters<typeof recommendations>[0];
}
export interface CaseResult { card: string; faults: string[]; outcome: "passes" | "known failing" | "broken" | "fixed" | "not settled" }

const itemNumber = (id: string) => id.split("|")[1] ?? id;

export function checkCase(item: FindCase): CaseResult {
    const pool = item.copies.map(copy => ({ ...copy, review: forListing(copy.review, copy.details) }))
        // As in a search, a copy below the condition asked for is never compared.
        .filter(copy => supportedQuality(copy.review, item.criteria) !== null);
    const compared = new Map(pool.map(copy => [itemNumber(copy.details.id), copy]));
    const faults = new Set<string>(), prices = item.prices ? fillPrices(item.prices, isModernSet(item.criteria.set)) : null;
    const name = (id: string) => `$${compared.get(id)?.review.refreshedTerms?.total ?? "?"} (${id})`;
    for (const id of [...item.first, ...item.inFive ?? []]) if (!compared.has(id)) faults.add(`${id} was never compared`);
    const picks = recommendations(pool, item.criteria, () => prices).picks.map(pick => itemNumber(pick.listingId)), first = picks[0];
    if (!first) faults.add("nothing is shown");
    else if (item.worse?.includes(first)) faults.add(`${name(first)} leads, a worse buy`);
    else if (!item.first.includes(first)) faults.add(`${name(first)} leads, and nobody has judged it`);
    for (const id of item.inFive ?? []) if (compared.has(id) && !picks.includes(id)) faults.add(`${name(id)} is not in the five`);
    if (item.notSettled) return { card: item.card, faults: [first ? `${name(first)} leads` : "nothing is shown"], outcome: "not settled" };
    const outcome = faults.size ? item.knownFailing ? "known failing" : "broken" : item.knownFailing ? "fixed" : "passes";
    return { card: item.card, faults: [...faults], outcome };
}

function main(folder: string) {
    const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter(file => file.endsWith(".json")).sort() : [];
    if (!files.length) throw new Error(`No saved cases in ${folder}`);
    const results = files.map((file): CaseResult => {
        const item = JSON.parse(fs.readFileSync(path.join(folder, file), "utf8")) as FindCase;
        try { return checkCase(item); }
        catch (error) { return { card: item.card, faults: [String(error)], outcome: "broken" }; }
    });
    for (const { card, outcome, faults } of results) console.log(`${outcome.toUpperCase().padEnd(15)}${card}${faults.length ? `: ${faults.join("; ")}` : ""}`);
    const count = (outcome: CaseResult["outcome"]) => results.filter(result => result.outcome === outcome).length;
    console.log(`\n${results.length} cases: ${count("passes") + count("fixed")} pass, ${count("known failing")} known failing, ${count("not settled")} not settled, ${count("broken")} broken.`);
    if (count("fixed")) console.log("Remove knownFailing from the fixed ones, so they can't break again unseen.");
    if (count("broken")) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    main(process.argv[2] ?? process.env.POKESCOUT_FIND_CASES ?? path.join("data", "find-cases"));

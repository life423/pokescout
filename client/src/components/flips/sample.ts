import type { FlipCard, FlipMarket } from "../../../../shared/calculators/market.ts";
import { auctionBatch, isNewQuery, popularBatch, popularQuery } from "../../../../shared/flips.ts";
import type { LoadOptions } from "./load.ts";
import popular from "../../popular-cards.json" with { type: "json" };

// Made-up prices for real cards, so the screens can be used before eBay and the
// Pokescout price feed them. The page labels them, and production never loads this.

type Ask = [itemCents: number, shippingCents: number | null, acceptsOffers?: boolean];
const card = (id: string, condition: string, resaleCents: number, sales: number, asks: Ask[], likelySales?: number): FlipCard => {
    const { name, set, number } = popular.cards.find(entry => entry.id === id)!;
    const slab = /^(PSA|CGC) (.+)$/.exec(condition);
    return {
        id, name, set, number, imageUrl: `/favorites/${id}.png`,
        condition: slab ? { kind: "graded", grader: slab[1], grade: slab[2] } : { kind: "raw", label: condition },
        resale: { cents: resaleCents, source: "sample", sales, windowDays: 30, ...(likelySales && { likelySales }) },
        listings: asks.map(([itemCents, shippingCents, acceptsOffers = false], index) => ({
            itemId: `${id}-${index}`, itemCents, shippingCents, acceptsOffers,
            url: "https://www.ebay.com/sch/i.html?_nkw=" + encodeURIComponent(`${name} ${set} ${number} ${condition}`),
        })),
    };
};

const CARDS: FlipCard[] = [
    card("me6-136", "PSA 10", 23500, 17, [[12900, 0], [22000, 0], [22900, 0], [23900, 0]]),
    card("me6-138", "Near Mint", 34200, 41, [[18400, 499], [32900, 0], [33500, 0], [34500, 0]]),
    card("me6-117", "Near Mint", 11400, 58, [[4700, 450], [5400, 0], [6200, 0, true], [11800, 0]]),
    card("me6-111", "Near Mint", 9900, 36, [[3700, 425], [9200, 0], [9400, 0], [9900, 0]]),
    card("me6-114", "Near Mint", 12900, 49, [[6200, 0], [11900, 0], [12500, 0], [13500, 0]]),
    card("me6-141", "Lightly Played", 44500, 9, [[26900, 0, true], [45900, 0]], 12),
    card("me6-106", "Near Mint", 7900, 28, [[3000, 399, true], [8100, 0]]),
    card("me6-137", "Near Mint", 5200, 22, [[4300, 0], [4650, 0]]),
    card("me55-154", "Near Mint", 23200, 30, [[15900, 0], [22500, 0]]),
    card("me55-152", "Near Mint", 16500, 30, [[11400, 0], [15900, 0]]),
    card("me55-149", "Near Mint", 12300, 30, [[7900, 0], [11800, 0]]),
    card("me55-151", "Near Mint", 19800, 26, [[17400, 0], [18900, 0]]),
    card("me55c-4", "Near Mint", 28900, 64, [[17900, 0], [27500, 0], [28500, 0]]),
    card("me55c-203", "PSA 10", 41000, 12, [[27400, 1200], [39900, 0]]),
    card("me55c-58", "Near Mint", 8800, 33, [[3650, null], [8500, 0]]),
    card("mcd26-4", "Near Mint", 1450, 71, [[699, 0], [899, 0]]),
    card("mcd26-9", "Near Mint", 620, 25, [[350, 0]]),
];

const plain = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9/]+/g, " ").trim();

/** The last card of these sets starts out unpriced, so "Price 1 more card" can be tried. */
const UNPRICED = ["me55-151", "mcd26-9"];

export async function sampleMarket(query: string, { more = false }: LoadOptions = {}): Promise<FlipMarket> {
    if (isNewQuery(query)) {
        const listed = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
        return { label: "new listings", sample: true, watch: { checkedAt: listed(12), cards: 110 }, cards: [["me6-138", 25], ["me6-117", 130], ["me6-114", 260]].map(([id, minutes]) => {
            const card = CARDS.find(entry => entry.id === id)!, [first, ...rest] = card.listings;
            return { ...card, listings: [{ ...first!, listedAt: listed(minutes as number) }, ...rest] };
        }) };
    }
    if (auctionBatch(query) !== null) {
        const bids: [id: string, minutes: number, cents: number, bids: number][] = [["me6-138", 38, 2450, 11], ["me6-117", 134, 1825, 6], ["me55-154", 415, 999, 0]];
        return { label: "auctions ending soon", sample: true, auctions: true, searchedAt: new Date().toISOString(), cards: bids.map(([id, minutes, cents, count]) => {
            const card = CARDS.find(entry => entry.id === id)!;
            return { ...card, listings: [{ ...card.listings[0]!, itemCents: cents, shippingCents: 499, acceptsOffers: false, auction: { endsAt: new Date(Date.now() + minutes * 60_000).toISOString(), bids: count } }] };
        }) };
    }
    const batch = popularBatch(query);
    if (batch !== null) return { label: "popular cards", sample: true, cards: [...CARDS].sort((a, b) => b.resale!.sales - a.resale!.sales).slice((batch - 1) * 9, batch * 9), ...(batch * 9 < CARDS.length && { next: popularQuery(batch + 1) }) };
    const wanted = plain(query), words = wanted.split(" ").filter(Boolean);
    const sets = [...new Set(CARDS.map(entry => entry.set))];
    const set = sets.find(name => plain(name) === wanted) ?? (wanted.length >= 4 ? sets.find(name => plain(name).includes(wanted)) : undefined);
    if (set) {
        const cards = CARDS.filter(entry => entry.set === set), left = more ? [] : cards.filter(({ id }) => UNPRICED.includes(id));
        return { label: set, sample: true, searchedAt: new Date().toISOString(), cards: cards.map(card => left.includes(card) ? { ...card, resale: null } : card),
            ...(left.length > 0 && { coverage: { priced: cards.length - left.length, cards: cards.length, next: left.length, uncheckedCopies: 0 } }) };
    }
    const cards = words.length ? CARDS.filter(entry => { const text = ` ${plain(`${entry.name} ${entry.set} ${entry.number}`)}`; return words.every(word => text.includes(` ${word}`)); }) : [];
    return { label: cards.length ? cards[0].name : query, sample: true, searchedAt: new Date().toISOString(), cards };
}

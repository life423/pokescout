import assert from "node:assert/strict";
import test from "node:test";
import { saysOtherCopy, sharedGalleries, unprovenCopy } from "../../server/search/exact-copy.ts";

const photo = (name: string) => `https://i.ebayimg.com/images/g/${name}/s-l1600.jpg`;
const listing = { images: [photo("front"), photo("back")], buyingOption: "FIXED_PRICE" as const, title: "Alakazam 1/110 Holo" };

test("a Buy It Now listing must show the very copy the buyer gets", () => {
    assert.equal(unprovenCopy(listing), null);
    assert.match(unprovenCopy({ ...listing, images: [photo("front")] })!, /only one photo/);
    // Alakazam 1/110, December 26: a photo graded 9 led with 4 for sale.
    assert.match(unprovenCopy({ ...listing, copies: 4 })!, /several of these/);
    assert.match(unprovenCopy({ ...listing, otherCopy: true })!, /may not show the card you get/);
    assert.match(unprovenCopy({ ...listing, title: "Alakazam 1/110 Holo (stock photo)" })!, /may not show the card you get/);
    assert.equal(unprovenCopy({ ...listing, images: [] }), null, "eBay left the photos out: the listing is opened first");
    assert.equal(unprovenCopy({ ...listing, images: [photo("front")], copies: 4, buyingOption: "AUCTION" }), null);
});

test("a seller's words about another copy are told from a shop's standing text", () => {
    for (const text of ["Stock photo. Card is near mint.", "You will receive one of these cards, picked at random", "You will receive 1 of the cards in the photo",
        "Photos are for reference only", "The card you receive may vary slightly from the picture", "This is not the exact card you will receive", "Picture is a sample",
        "The card you receive may not be the exact card shown", "Images are stock images", "Card received: the photo isn’t the actual card"])
        assert.equal(saysOtherCopy(text), true, text);
    for (const text of ["Near mint, see photos for condition", "We never use stock photos", "No stock photos: you will receive the exact card pictured", "This is not a stock photo",
        "If a stock photo is used, the card is near mint or better", "Some listings use stock photos", "Our listings may contain stock photos",
        "You will receive the card shown in the photos", "Stock photos are for other listings. The card pictured is the exact card you will receive.",
        "Colours may vary slightly due to lighting", "We don't use sample images", "Unless otherwise noted, the photo is a stock photo"])
        assert.equal(saysOtherCopy(text), false, text);
});

const listed = { title: "Blissey 2/64 Neo Revelation Holo", condition: "Ungraded", buyingOption: "FIXED_PRICE" as const, price: 30, shipping: 5 as number | null, seller: "one" as string | null };

test("a card its seller listed twice keeps its cheaper listing, delivery counted", () => {
    const images = ["front", "back"].map(photo), left = (...rows: Partial<typeof listed>[]) => [...sharedGalleries(rows.map((row, i) => ({ ...listed, ...row, id: "abc"[i]!, images })))];
    // One real card each, seen listed twice by one seller on December 26.
    for (const title of ["Blissey 2/64 Neo Revelation", "Pichu 12/111 Neo Genesis", "Dark Charizard 4/82 Team Rocket", "Alakazam 1/110 Legendary Collection"]) {
        assert.deepEqual(left({ title, price: 32 }, { title: `${title} Holo`, price: 30 }), ["a"], title);
        assert.deepEqual(left({ title, price: 30, shipping: 9 }, { title, price: 32, shipping: 0 }), ["a"], "the delivered price decides");
        assert.deepEqual(left({ title, price: 30, shipping: null }, { title, price: 32, shipping: 0 }), ["a"], "a known delivered price stays: the other could cost more to ship, or never say");
        assert.deepEqual(left({ title, price: 30, shipping: null }, { title, price: 32, shipping: null }), ["b"], "the asking price when neither says");
        assert.deepEqual(left({ title }, { title, seller: "two" }), ["a", "b"], "two sellers can't both have it");
    }
    assert.deepEqual(left({ seller: null }, { seller: null }), ["a", "b"], "an unknown seller proves nothing");
    assert.deepEqual(left({}, {}, {}), ["a", "b", "c"], "three listings are several copies");
    assert.deepEqual(left({ title: "Pinsir 9/64 #1" }, { title: "Pinsir 9/64 #2" }), ["a", "b"], "numbered copies");
    assert.deepEqual(left({ title: "Pinsir 9/64 LP" }, { title: "Pinsir 9/64 MP" }), ["a", "b"], "two conditions");
    const pair = ["a", "b"].map(id => ({ ...listed, id, images }));
    assert.deepEqual([...sharedGalleries(pair, true)], [], "neither is doubtful once the search has opened one");
});

test("one gallery used for two listings shows neither copy", () => {
    const row = (id: string, ...names: string[]) => ({ ...listed, id, seller: `seller-${id}`, images: names.map(photo) });
    assert.deepEqual([...sharedGalleries([row("a", "front", "back"), row("b", "back", "front"), row("c", "front", "other"), row("d", "one"), row("e", "one")])], ["a", "b"]);
});

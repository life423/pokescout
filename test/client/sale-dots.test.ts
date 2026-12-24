import assert from "node:assert/strict";
import test from "node:test";
import { placeDots, type SaleDot } from "../../client/src/components/value/sale-dots.ts";

const PLOT = { left: 0, right: 300, top: 0, bottom: 200 };
const dot = (soldOn: string, price: number) => ({ kind: "auction", sale: { soldOn, price } }) as SaleDot;
const place = (...dots: SaleDot[]) => placeDots(dots, date => Number(date), price => 200 - price, value => `$${value}`, PLOT);

test("a dot is named above itself, and at the edges its label stays inside the chart", () => {
    const [middle, left, right] = place(dot("150", 100), dot("0", 50), dot("300", 150)).map(item => item.label!);
    assert.deepEqual([middle!.text, middle!.anchor, middle!.x], ["Auction $100", "middle", 150]);
    assert.ok(middle!.y < 100);
    assert.deepEqual([left!.anchor, left!.x], ["start", 0]);
    assert.deepEqual([right!.anchor, right!.x], ["end", 300]);
});

test("crowded labels go below, then shorten to the price, and never cover a dot or each other", () => {
    assert.ok(place(dot("150", 195))[0]!.label!.y > 5, "no room above the top dot");
    const same = place(...Array.from({ length: 4 }, () => dot("150", 100))).map(item => item.label);
    assert.equal(same.filter(Boolean).length, 2, "one above, one below, the rest in the tooltip");
    const near = place(dot("100", 100), dot("145", 122)).map(item => item.label);
    assert.ok(near.every(Boolean));
    assert.equal(new Set(near.map(label => `${label!.x},${label!.y}`)).size, 2);
});

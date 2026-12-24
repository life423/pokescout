import type { CheckedSale } from "../../../../shared/market-value.ts";

// With fewer than five sales of a kind there is no line on the auction and Buy It Now chart, so each sale is a dot. This places the dots' labels.

export type SaleKind = "auction" | "fixed";
export const KIND_NAMES: Record<SaleKind, string> = { auction: "Auction", fixed: "Buy It Now" };
export type SaleDot = { kind: SaleKind; sale: CheckedSale };
export type PlacedDot = SaleDot & { x: number; y: number; label: { text: string; x: number; y: number; anchor: "start" | "middle" | "end" } | null };

const RADIUS = 7, LINE = 15, CHARACTER = 7.2;
type Box = { left: number; right: number; top: number; bottom: number };
const meet = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Names each dot "Auction $2,150", above it or below it. Where that would cover another dot or label only the price is written, and where even that doesn't fit the tooltip has it. */
export function placeDots(dots: readonly SaleDot[], x: (date: string) => number, y: (price: number) => number, price: (value: number) => string, plot: Box): PlacedDot[] {
    const points = dots.map(dot => ({ ...dot, x: x(dot.sale.soldOn), y: y(dot.sale.price) }));
    const taken: Box[] = points.map(point => ({ left: point.x - RADIUS, right: point.x + RADIUS, top: point.y - RADIUS, bottom: point.y + RADIUS }));
    return points.map(point => {
        for (const text of [`${KIND_NAMES[point.kind]} ${price(point.sale.price)}`, price(point.sale.price)]) for (const above of [true, false]) {
            const wide = text.length * CHARACTER, top = above ? point.y - RADIUS - LINE : point.y + RADIUS;
            const left = Math.max(plot.left, Math.min(point.x - wide / 2, plot.right - wide)), box = { left, right: left + wide, top, bottom: top + LINE };
            if (box.top < plot.top || box.bottom > plot.bottom || taken.some(other => meet(box, other))) continue;
            taken.push(box);
            const anchor = left > point.x - wide / 2 ? "start" as const : left < point.x - wide / 2 ? "end" as const : "middle" as const;
            return { ...point, label: { text, x: anchor === "start" ? box.left : anchor === "end" ? box.right : point.x, y: top + 12, anchor } };
        }
        return { ...point, label: null };
    });
}

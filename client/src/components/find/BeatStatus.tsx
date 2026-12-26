import type { Left } from "./cards-to-beat.ts";
import { CardBack } from "../common/CardBack.tsx";

/** The line beside "Cards to beat": what is left while the search runs, then what to know about its prices. */
export function BeatStatus({ left, unchecked, notWorthOpening, unquoted, back }: { left?: Left; unchecked: number; notWorthOpening: number; unquoted: boolean; back: string }) {
    const count = (value: number) => value.toLocaleString("en-US");
    if (left) return left.count > 0 ? <><CardBack className={back} />{count(left.count)} {left.label}</> : "Picking the best deal";
    return unchecked > 0 ? `${count(unchecked)} not checked` : notWorthOpening > 0 ? `${count(notWorthOpening)} ${notWorthOpening === 1 ? "wasn’t" : "weren’t"} worth opening` : unquoted ? "+ ship means shipping is unknown" : "Prices include shipping";
}

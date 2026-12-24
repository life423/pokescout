import { createPortal } from "react-dom";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { PokescoutPrice, ValueTarget } from "../../../../shared/market-value.ts";
import { CONDITION_CODES } from "../../../../shared/photo-grade.ts";
import { compareToMarket } from "../../../../shared/shop/compare.ts";
import { bandLabel } from "../../../../shared/shop/condition.ts";
import type { ActiveMarket, OfferStance, ValueBand } from "../../../../shared/shop/contracts.ts";
import { usd } from "../../../../shared/shop/money.ts";
import { offerPricesFrom, suggestOffer } from "../../../../shared/shop/offer.ts";
import { referenceFrom } from "../../../../shared/shop/pokescout.ts";
import { useBack } from "../../back.ts";
import { ago, clock, offerView, parseDollars } from "./store-view.ts";
import styles from "./StoreOffer.module.css";

/** What an eBay check returns: the answer for the band, and when eBay calls come back if they ran out. */
export interface CopyCheck { market: ActiveMarket | null; resetsAt: string | null }
export type CheckCopies = (band: ValueBand, signal: AbortSignal) => Promise<CopyCheck>;

const PHONE = "(max-width: 47.99rem)";
function usePhone(): boolean {
    return useSyncExternalStore(change => {
        const query = matchMedia(PHONE);
        query.addEventListener("change", change);
        return () => query.removeEventListener("change", change);
    }, () => matchMedia(PHONE).matches);
}

const STANCES: [OfferStance, string][] = [["quick", "Quick deal"], ["fair", "Fair"], ["firm", "Firm"]];

/**
 * The in-store offer, opened from the Pokescout price: a bottom sheet as tall as its content on a phone, a small panel
 * under the price on a bigger screen. Its answer comes straight from the Pokescout price; checking eBay copies is a
 * separate tap because it spends a search, and is offered only when `checkCopies` is given. What the buyer typed and
 * chose stays put when the condition changes.
 */
export function StoreOffer({ target, pokescout, settling, onPick, onClose, checkCopies, now = Date.now }: {
    target: ValueTarget;
    /** Check value's Pokescout price for `target`; undefined while it loads. */
    pokescout: PokescoutPrice | null | undefined;
    settling: boolean;
    onPick: (target: ValueTarget) => void;
    onClose: () => void;
    checkCopies?: CheckCopies;
    now?: () => number;
}) {
    const id = useId();
    const phone = usePhone();
    const input = useRef<HTMLInputElement>(null);
    const [typed, setTyped] = useState("");
    const [stance, setStance] = useState<OfferStance>("fair");
    const [check, setCheck] = useState<{ band: ValueBand; state: "checking" | "done" | "error"; result: CopyCheck | null } | null>(null);
    const running = useRef<AbortController | null>(null);
    useBack(true, onClose);
    useEffect(() => {
        // Heard first, and kept: one press closes the offer, not the price lookup around it as well.
        const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } };
        document.addEventListener("keydown", key, true);
        return () => document.removeEventListener("keydown", key, true);
    }, [onClose]);
    useEffect(() => { input.current?.focus({ preventScroll: !phone }); }, [phone]);
    useEffect(() => () => running.current?.abort(), []);

    const reference = settling ? null : referenceFrom(target, pokescout);
    const band: ValueBand | null = target.kind === "raw" ? { kind: "raw", condition: target.condition }
        : target.qualifier === null ? { kind: "graded", grader: target.grader, grade: target.grade } : null;
    const shopCents = parseDollars(typed);
    const badPrice = typed.trim() !== "" && shopCents === null;
    const market = check?.result?.market ?? null;
    const comparison = band && compareToMarket({ card: { band, range: null, source: target.kind === "graded" ? "label" : "user" }, reference, market, now: new Date(now()) });
    const result = comparison ? suggestOffer({ ...offerPricesFrom(comparison), stance, shopPriceCents: shopCents }) : null;
    const loading = pokescout === undefined || settling;
    const label = band ? bandLabel(band) : "";
    const checkedThisBand = check && band && JSON.stringify(check.band) === JSON.stringify(band) ? check : null;

    async function runCheck() {
        if (!checkCopies || !band) return;
        running.current?.abort();
        const controller = new AbortController();
        running.current = controller;
        setCheck({ band, state: "checking", result: null });
        try {
            const answer = await checkCopies(band, controller.signal);
            if (!controller.signal.aborted) setCheck({ band, state: "done", result: answer });
        } catch {
            if (!controller.signal.aborted) setCheck({ band, state: "error", result: null });
        }
    }

    let answer: React.ReactNode;
    if (!band || (target.kind === "raw" && target.condition === "any")) answer = <p className={styles.note}>Pick a condition to get an offer. Worn and clean copies sell for very different amounts.</p>;
    else if (loading) answer = <div className={styles.waiting} aria-hidden="true"><span /><span /></div>;
    else if (!result?.ok) answer = <p className={styles.note}>{result?.headline ?? ""}</p>;
    else {
        const view = offerView(result.offer, label);
        answer = <>
            <div className={styles.verdict} data-tone={view.tone}>
                {view.line && <p className={styles.line}>{view.line}</p>}
                <p className={styles.say}>{view.bigLabel}</p>
                <p className={styles.big} key={view.bigCents} data-reveal>{usd(view.bigCents)}</p>
                <p className={styles.most}>Most to pay <strong>{usd(view.mostCents)}</strong></p>
            </div>
            <p className={styles.why}>{view.sentence}</p>
            <details className={styles.reasons}><summary>Why this price?</summary><ul>{result.offer.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></details>
        </>;
    }

    let copies: React.ReactNode = null;
    if (checkCopies && band && !loading && result?.ok) {
        const c = comparison!;
        if (!checkedThisBand || checkedThisBand.state === "error") copies = <>
            {checkedThisBand?.state === "error" && <p className={styles.note} role="alert">The eBay check didn't finish. Try again.</p>}
            <button type="button" className={styles.check} onClick={runCheck}>Check eBay copies<span>Uses one search. Lowers the most to pay if a {label} copy is cheaper.</span></button>
        </>;
        else if (checkedThisBand.state === "checking" || c.status === "checking") copies = <p className={styles.status} aria-live="polite">Checking {label} copies on eBay…{c.lowestSoFarCents !== null ? ` Lowest so far ${usd(c.lowestSoFarCents)} delivered.` : ""}</p>;
        else {
            const reset = checkedThisBand.result?.resetsAt;
            const pausedEmpty = !checkedThisBand.result?.market && reset;
            copies = <>
                {pausedEmpty ? <p className={styles.status}>eBay checks are used up until {clock(reset)}. The offer uses the Pokescout price until then.</p>
                    : c.buyNow ? <div className={styles.copy}>
                        <div><p className={styles.copyWhat}>Cheapest checked {label} copy on eBay</p>
                            <p className={styles.copyPrice}>{usd(c.buyNow.deliveredCents)}<span>delivered · checked {ago(c.buyNow.checkedAt, now())}</span></p></div>
                        <a href={c.buyNow.url} target="_blank" rel="noopener noreferrer">Open</a>
                    </div>
                    : <p className={styles.status}>No {label} copy is for sale on eBay right now.{c.otherBands ? ` ${c.otherBands}` : ""}</p>}
                {c.status === "partial" && <p className={styles.small}>eBay stopped before every copy was checked, so a cheaper one may be missing.</p>}
                {c.status === "paused" && c.cachedAt && <p className={styles.small}>From a check {ago(c.cachedAt, now())}. eBay checks are used up{reset ? ` until ${clock(reset)}` : ""}.</p>}
            </>;
        }
    }

    const body = <section className={styles.store} data-phone={phone || undefined} role={phone ? "dialog" : "region"} aria-modal={phone || undefined} aria-labelledby={`${id}-title`}>
        <header className={styles.head}>
            <h3 id={`${id}-title`}>In a store</h3>
            <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>×</button>
        </header>
        {target.kind === "raw" ? <div className={styles.field} role="group" aria-labelledby={`${id}-condition`}>
            <span id={`${id}-condition`} className={styles.label}>Condition</span>
            <div className={styles.chips}>{CONDITION_CODES.map(code => <button key={code} type="button" aria-pressed={target.condition === code} onClick={() => onPick({ kind: "raw", condition: code })}>{code}</button>)}</div>
        </div> : <p className={styles.slab}><span className={styles.label}>Grade</span>{label}</p>}
        <div className={styles.inputs}>
            <label className={styles.field}><span className={styles.label}>Shop's price</span>
                <span className={styles.dollar} data-invalid={badPrice || undefined}><span aria-hidden="true">$</span>
                    <input ref={input} type="text" inputMode="decimal" autoComplete="off" value={typed} placeholder="0" aria-invalid={badPrice || undefined}
                        aria-describedby={badPrice ? `${id}-bad` : undefined} onChange={event => setTyped(event.target.value)} /></span>
                {badPrice && <span id={`${id}-bad`} className={styles.small}>Type a price above $0, like 45 or 45.50.</span>}
            </label>
            <div className={styles.field} role="group" aria-labelledby={`${id}-stance`}>
                <span id={`${id}-stance`} className={styles.label}>How hard to push</span>
                <div className={styles.segment}>{STANCES.map(([key, name]) => <button key={key} type="button" aria-pressed={stance === key} onClick={() => setStance(key)}>{name}</button>)}</div>
            </div>
        </div>
        <div className={styles.answer} aria-live="polite">{answer}</div>
        {copies}
    </section>;

    return phone ? createPortal(<>
        <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
        <div className={styles.sheet}>{body}</div>
    </>, document.body) : body;
}

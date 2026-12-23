import { useEffect, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import type { CardPeek } from "../../../shared/card-peek.ts";
import { isVerifiedCatalogPhoto, editionsOf, isLibraryImage, isTwoEditionSet, type PhotoEdition } from "../../../shared/catalog-photo.ts";
import type { PhotoGap, PhotoStandIn } from "../../../shared/catalog-photo-gap.ts";
import { labelGrades, type RawConditionFilter } from "../../../shared/card-search.ts";
import { conditionNames, editionLabels, finishLabels, type ChoiceKind, type SearchInput } from "../search-fields.ts";
import { ListingTypeSwitch, type ListingType } from "./auctions/ListingTypeSwitch";
import { ChoiceCard, type Spot } from "./ChoiceCard";
import { StatusIcon } from "./StatusIcon";
import { reportPhotoGap } from "./StockPhoto.tsx";
import { WornCard } from "./WornCard";
import styles from "./SearchChoices.module.css";

type Finish = keyof typeof finishLabels;
const FINISHES = Object.keys(finishLabels) as Finish[];
const finishNotes: Record<Finish, string> = { holo: "Shiny picture", "reverse-holo": "Shiny border", "non-holo": "No shine" };
const WEAR: [RawConditionFilter, string][] = [["mint", "PSA 9–10 look"], ["near-mint", "PSA 7–8 look"], ["lightly-played", "Small wear"], ["moderately-played", "Clear wear"], ["heavily-played", "Rough"], ["damaged", "Creased, torn"]];
const AMOUNTS = ["50", "100", "200", "300", "500", "1000"];
const GRADE_WORDS: Record<string, string> = { "10": "Gem mint", "9": "Mint", "8": "NM-MT", "7": "NM", "6": "EX-MT", "5": "EX", "4": "VG-EX", "3": "VG", "2": "Good", "1": "Poor" };

// Where early cards print the marks that tell their editions apart, measured on Raichu 14/102's scans.
const STAMP: Spot = { x: .081, y: .553, zoom: 5.2 }, SHADOW: Spot = { x: .895, y: .52, zoom: 5.2 };
/** The picture's lower right edge, where a Shadowless card is bare. A 1st Edition Base Set scan shows the same edge. */
const BARE_EDGE: Spot = { x: .8, y: .45, zoom: 2.7 };
/** Only the artwork, with no edition mark in sight. */
const ARTWORK: Spot = { x: .52, y: .32, zoom: 2.5 };

const allowed = (url: string) => isLibraryImage(url) || isVerifiedCatalogPhoto(url) || /^https:\/\/(?:images\.pkmnprices\.com|assets\.tcgdex\.net)\/[^?#]*$/.test(url);

/** The true picture of one version, the closest honest stand-in, or nothing. */
function pictureOf(card: CardPeek | null, edition: PhotoEdition | undefined, finish?: Finish) {
    if (!card) return { sources: [], exact: false };
    const only = card.finishes.length === 1 ? card.finishes[0] : undefined;
    const scans = card.scans.filter(scan => scan.edition === edition && scan.finish === (finish ?? only)).map(scan => scan.url);
    // A catalog photo doesn't say which finish it shows, so it is only exact for a card printed in one.
    return { sources: [...scans, ...edition && card.photos[edition] || []].filter(allowed), exact: scans.length > 0 || Boolean(edition && card.photos[edition] && (!finish || finish === only)) };
}
/** Record each version shown without its own picture, so our own photo library knows what to add. */
function useMissingPictures(card: CardPeek | null, ready: boolean, gaps: { edition: PhotoEdition | undefined; finish?: Finish; shown: PhotoStandIn }[]) {
    const list = card && ready ? gaps.filter(gap => gap.edition).map(({ edition, finish, shown }) => gapFor(card, edition!, finish, "no-source", shown)) : [];
    const key = JSON.stringify(list);
    useEffect(() => { for (const gap of list) reportPhotoGap(gap); }, [key]);
}
const gapFor = (card: CardPeek, edition: PhotoEdition, finish: Finish | undefined, reason: PhotoGap["reason"], shown: PhotoStandIn): PhotoGap => ({ where: "search-choices", reason, shown,
    printing: { catalogId: card.catalogId, name: card.name, set: card.set, number: card.number || null, edition, finish: finish ?? (card.finishes.length === 1 ? card.finishes[0]! : null) } });

interface ChoiceProps { shown: SearchInput; card: CardPeek | null; /** The lookup is finished, so a missing picture really is missing. */ settled: boolean; /** `typed` keeps a value being typed in its field; a tapped choice becomes a word in the box. */ choose: (kind: Exclude<ChoiceKind, "type">, changes: Partial<SearchInput>, typed?: boolean) => void }

/** The choices for one word of the search, right under the box. */
export function SearchChoices({ panelRef, kind, onClose, budgetError, listingType, onListingType, ...choice }: ChoiceProps & {
    panelRef: Ref<HTMLDivElement>; kind: ChoiceKind; onClose: () => void; budgetError: string; listingType: ListingType; onListingType: (value: ListingType) => void;
}) {
    const { shown, choose } = choice;
    const titles: Record<ChoiceKind, string> = { printing: "Which card?", condition: "Condition", edition: "Which edition?", finish: "Which finish?", price: "Price with shipping", type: "What to search" };
    const any = kind === "edition" ? { label: "Any edition", on: shown.edition === "any", clear: { edition: "any" } }
        : kind === "finish" ? { label: "Any finish", on: shown.finish === "any", clear: { finish: "any" } }
        : kind === "price" ? { label: "Any price", on: !shown.minPrice && !shown.maxPrice, clear: { minPrice: "", maxPrice: "" } }
        : kind === "condition" ? { label: "Any condition", on: shown.grader === "raw" && shown.condition === "any", clear: { condition: "any", grader: "raw" } } : null;
    return <div ref={panelRef} id="search-option-panel" role="group" aria-label={titles[kind]} data-option={kind} className={styles.panel}>
        <div className={styles.head}><p>{titles[kind]}</p>
            {any && <button type="button" className={styles.any} aria-pressed={any.on} onClick={() => choose(kind as "price", any.clear)}>{any.label}</button>}
            <button type="button" className={styles.close} aria-label="Close options" onClick={onClose}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" /></svg></button></div>
        {kind === "condition" && <ConditionChoices {...choice} />}
        {kind === "edition" && <EditionChoices {...choice} />}
        {kind === "finish" && <FinishChoices {...choice} />}
        {kind === "price" && <PriceChoices {...choice} error={budgetError} />}
        {kind === "printing" && <><div className={styles.fields}>
            <label>Set<input name="card-set" placeholder="e.g. 151" maxLength={80} value={shown.set} onChange={event => choose("printing", { set: event.target.value }, true)} /></label>
            <label>Card number<input name="card-number" placeholder="e.g. 173/165" maxLength={25} value={shown.number} onChange={event => choose("printing", { number: event.target.value }, true)} /></label>
        </div><p className={styles.note}>The card number is the surest way to find one printing.</p></>}
        {kind === "type" && <ListingTypeSwitch value={listingType} onChange={onListingType} />}
    </div>;
}

/** A picture choice: the card on top, its name and what to look for underneath. */
const Tile = ({ label, note, on, onChoose, children }: { label: string; note: string; on: boolean; onChoose: () => void; children: ReactNode }) =>
    <button type="button" className={styles.tile} aria-pressed={on} aria-label={label} onClick={onChoose}>{children}<span className={styles.caption}><b>{label}</b><small>{note}</small></span></button>;

function EditionChoices({ shown, card, settled, choose }: ChoiceProps) {
    const set = card?.set || shown.set, base = !set || !isTwoEditionSet(set) || editionsOf(set).includes("shadowless");
    // A set printed once still shows the choices when asked for, as outlines: the person may know better than the catalog.
    const editions = (set && isTwoEditionSet(set) ? editionsOf(set) : ["first-edition", "shadowless", "unlimited"]) as PhotoEdition[];
    const known = card && isTwoEditionSet(card.set) ? card : null;
    const views = editions.map(edition => {
        const { sources } = pictureOf(known, edition);
        const lens = edition === "first-edition" || !base ? { ...STAMP, side: "left" as const } : { ...SHADOW, side: "right" as const };
        if (sources.length) return { edition, sources, lens, gap: null };
        // 1st Edition Base Set was printed without the shadow too, so its scan's bare edge is a true close-up of Shadowless.
        const first = known?.photos["first-edition"]?.filter(allowed) ?? [];
        if (first.length && edition === "shadowless") return { edition, sources: first, crop: BARE_EDGE, gap: "close-up" as const };
        if (first.length && edition === "unlimited" && !base) return { edition, sources: first, crop: ARTWORK, gap: "close-up" as const };
        return { edition, sources: [], gap: "outline" as const };
    });
    useMissingPictures(known, settled, views.flatMap(view => view.gap ? [{ edition: view.edition, shown: view.gap }] : []));
    const notes: Record<PhotoEdition, string> = { "first-edition": "Has the stamp", shadowless: "No shadow", unlimited: base ? "Has a shadow" : "No stamp" };
    return <div className={styles.tiles}>{views.map(({ edition, sources, lens, crop, gap }) => <Tile key={edition} label={editionLabels[edition]!} note={notes[edition]} on={shown.edition === edition} onChoose={() => choose("edition", { edition })}>
        <ChoiceCard sources={sources} lens={lens} crop={crop} mark={edition === "first-edition" ? "stamp" : edition === "unlimited" && base ? "shadow" : undefined}
            onMissing={() => { if (known && !gap) reportPhotoGap(gapFor(known, edition, undefined, "load-failed", "outline")); }} />
    </Tile>)}</div>;
}

/** The edition a picture may show here: the one chosen, or the only one there is. */
const editionFor = (card: CardPeek | null, shown: SearchInput) => !card ? undefined : !isTwoEditionSet(card.set) ? card.edition ?? "unlimited" : shown.edition !== "any" ? shown.edition as PhotoEdition : card.edition;

function FinishChoices({ shown, card, settled, choose }: ChoiceProps) {
    const edition = editionFor(card, shown), finishes = card?.finishes.length ? FINISHES.filter(finish => card.finishes.includes(finish)) : FINISHES;
    const views = finishes.map(finish => ({ finish, ...pictureOf(card, edition, finish) }));
    useMissingPictures(card, settled, views.flatMap(view => view.exact ? [] : [{ edition, finish: view.finish, shown: view.sources.length ? "drawn-shine" as const : "outline" as const }]));
    return <><div className={styles.tiles}>{views.map(({ finish, sources, exact }) => <Tile key={finish} label={finishLabels[finish]} note={finishNotes[finish]} on={shown.finish === finish} onChoose={() => choose("finish", { finish })}>
        <ChoiceCard sources={sources} shine={exact || finish === "non-holo" ? undefined : finish} onMissing={() => { if (card && edition) reportPhotoGap(gapFor(card, edition, finish, "load-failed", "outline")); }} />
    </Tile>)}</div>
        {views.some(view => view.sources.length && !view.exact) && <p className={styles.note}>Same photo, with the shine added.</p>}</>;
}

function ConditionChoices({ shown, card, settled, choose }: ChoiceProps) {
    const graded = shown.grader !== "raw";
    const extra = (["lightly-played-or-better", "moderately-played-or-better"] as const).filter(value => shown.condition === value);
    return <>
        <div className={styles.graders} role="group" aria-label="Card type">{["raw", "PSA", "CGC", "BGS"].map(grader => <button key={grader} type="button" aria-pressed={shown.grader === grader}
            onClick={() => choose("condition", grader === "raw" ? { grader, condition: shown.condition } : { grader, grade: labelGrades(grader).includes(shown.grade) ? shown.grade : "9", condition: "any" })}>{grader === "raw" ? "Ungraded" : grader}</button>)}</div>
        {graded ? <GradeChoices shown={shown} card={card} settled={settled} choose={choose} /> : <>
            <div className={styles.tiles} data-wear="">{WEAR.map(([condition, note], wear) => <button key={condition} type="button" className={styles.wear} style={{ "--m": `${34 - wear * 5}%` } as CSSProperties} aria-label={conditionNames[condition]}
                aria-pressed={shown.condition === condition} onClick={() => choose("condition", { grader: "raw", condition })}><WornCard wear={wear} /><span><b>{conditionNames[condition]}</b><small>{note}</small></span></button>)}</div>
            <div className={styles.wide}>{(["mint-or-near-mint", "exclude-damaged", ...extra] as const).map(condition => <button key={condition} type="button" className={styles.wear} style={{ "--m": "20%" } as CSSProperties}
                aria-pressed={shown.condition === condition} onClick={() => choose("condition", { grader: "raw", condition })}><b>{conditionNames[condition]}</b></button>)}</div>
            <p className={styles.note}>We estimate condition from seller photos.</p></>}
    </>;
}

/** The card inside a slab whose label follows the grade. Before the edition is known, the well shows only the artwork. */
function GradeChoices({ shown, card, settled, choose }: ChoiceProps) {
    const grades = labelGrades(shown.grader), top = grades.slice(0, 11);
    const [all, setAll] = useState(false), whole = all || !top.includes(shown.grade);
    const edition = editionFor(card, shown), { sources } = pictureOf(card, edition), art = !sources.length && card?.art && allowed(card.art.url) ? [card.art.url] : [];
    useMissingPictures(card, settled, sources.length ? [] : [{ edition, shown: art.length ? "close-up" : "outline" }]);
    return <div className={styles.graded}>
        <div className={styles.slab} aria-hidden="true">
            <div className={styles.label}><span>{card ? <>{card.year} <br />{card.name}<br />#{card.number.split("/")[0]}</> : <>Your<br />card</>}</span><span>{shown.grader}<b>{shown.grade}</b>{GRADE_WORDS[shown.grade]}</span></div>
            <div className={styles.well}><ChoiceCard sources={sources.length ? sources : art} crop={sources.length ? undefined : ARTWORK}
                onMissing={() => { if (card && edition && sources.length) reportPhotoGap(gapFor(card, edition, undefined, "load-failed", "outline")); }} /></div>
        </div>
        <div className={styles.grades} role="group" aria-label="Grade on the label">{(whole ? grades : top).map(grade => <button key={grade} type="button" aria-pressed={shown.grade === grade} onClick={() => choose("condition", { grader: shown.grader, grade, condition: "any" })}>{grade}</button>)}
            {!whole && <button type="button" data-lower="" onClick={() => setAll(true)}>Lower</button>}</div>
    </div>;
}

function PriceChoices({ shown, choose, error }: ChoiceProps & { error: string }) {
    return <>
        <div className={styles.amounts}>{AMOUNTS.map(amount => <button key={amount} type="button" aria-pressed={shown.maxPrice === amount && !shown.minPrice} onClick={() => choose("price", { minPrice: "", maxPrice: amount })}>${Number(amount).toLocaleString("en-US")}</button>)}</div>
        <div className={styles.fields} data-money="">
            <label htmlFor="card-min-price">From ($)<input id="card-min-price" name="card-min-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No minimum" value={shown.minPrice} onChange={event => choose("price", { minPrice: event.target.value }, true)} /></label>
            <label htmlFor="card-max-price">Up to ($)<input id="card-max-price" name="card-max-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No maximum" value={shown.maxPrice} aria-invalid={error ? true : undefined} aria-describedby={error ? "price-range-error" : undefined} onChange={event => choose("price", { maxPrice: event.target.value }, true)} /></label>
        </div>
        {error && <p id="price-range-error" className={styles.error} role="status"><StatusIcon tone="error" />{error}</p>}
    </>;
}

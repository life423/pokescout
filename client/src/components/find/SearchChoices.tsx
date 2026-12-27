import { isBackupScan } from "../../../../shared/backup-scan.ts";
import { useEffect, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import type { CardPeek } from "../../../../shared/card-peek.ts";
import { isVerifiedCatalogPhoto, editionsOf, isAppImage, isTwoEditionSet, type PhotoEdition } from "../../../../shared/catalog-photo.ts";
import type { PhotoGap, PhotoStandIn } from "../../../../shared/catalog-photo-gap.ts";
import { labelGrades, type RawConditionFilter } from "../../../../shared/card-search.ts";
import { conditionNames, editionLabels, finishLabels, type ChoiceKind, type SearchInput } from "./search-fields.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import type { SetPick } from "../../../../shared/card-sets.ts";
import { ListingTypeSwitch, type ListingType } from "../auctions/ListingTypeSwitch";
import { ChoiceCard, type Spot } from "./ChoiceCard";
import { SetPicks, type ChosenSet } from "./SetPicks.tsx";
import { StatusIcon } from "../common/StatusIcon";
import { reportPhotoGap } from "../common/StockPhoto.tsx";
import { WornCard } from "./WornCard";
import styles from "./SearchChoices.module.css";

type Finish = keyof typeof finishLabels;
const FINISHES = Object.keys(finishLabels) as Finish[];
const finishNotes: Record<Finish, string> = { holo: "Shiny picture", "reverse-holo": "Shiny border", "non-holo": "No shine" };
const WEAR: [RawConditionFilter, string][] = [["mint", PHOTO_GRADES_SHOWN ? "PSA 9–10 look" : "Like new"], ["near-mint", PHOTO_GRADES_SHOWN ? "PSA 7+ look" : "Tiny flaws"], ["lightly-played", "Small wear"], ["moderately-played", "Clear wear"], ["heavily-played", "Rough"], ["damaged", "Creased, torn"]];
const AMOUNTS = ["50", "100", "200", "300", "500", "1000"];

/** The picture's lower right edge, where a Shadowless card is bare. A 1st Edition Base Set scan shows the same edge. */
const BARE_EDGE: Spot = { x: .8, y: .45, zoom: 2.7 };
/** Only the artwork, with no edition mark in sight. */
const ARTWORK: Spot = { x: .52, y: .32, zoom: 2.5 };

const allowed = (url: string) => isAppImage(url) || isVerifiedCatalogPhoto(url) || isBackupScan(url) || /^https:\/\/(?:images\.pkmnprices\.com|assets\.tcgdex\.net)\/[^?#]*$/.test(url);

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
    printing: { catalogId: card.records?.[edition] ?? card.catalogId, name: card.name, set: card.set, number: card.number || null, edition, finish: finish ?? (card.finishes.length === 1 ? card.finishes[0]! : null) } });

interface ChoiceProps { shown: SearchInput; card: CardPeek | null; /** The lookup is finished, so a missing picture really is missing. */ settled: boolean; /** `typed` keeps a value being typed in its field; a tapped choice becomes a word in the box. */ choose: (kind: Exclude<ChoiceKind, "type">, changes: Partial<SearchInput>, typed?: boolean) => void }

/** The choices for one word of the search, right under the box. */
export function SearchChoices({ sets, panelRef, kind, onClose, budgetError = "", listingType = "buy-now", onListingType = () => {}, gradesOnly, priced, ...choice }: ChoiceProps & {
    sets: { name: string; picks: SetPick[]; loading: boolean; chosen: string; onPick: (choice: ChosenSet) => void }; panelRef: Ref<HTMLDivElement>; kind: ChoiceKind; onClose: () => void; budgetError?: string; listingType?: ListingType; onListingType?: (value: ListingType) => void; /** Only a grade can be asked for, not a raw condition. */ gradesOnly?: boolean; /** One copy is being priced: a single condition, and only the editions it has prices for. */ priced?: { editions: readonly PhotoEdition[]; closeups?: boolean };
}) {
    const { shown, choose } = choice;
    const titles: Record<ChoiceKind, string> = { printing: `${sets.name || "Card"} sets`, condition: gradesOnly ? "Graded or not" : "Condition", edition: "Which edition?", finish: "Which finish?", price: "Price with shipping", type: "What to search" };
    const any = kind === "edition" && priced ? null : kind === "edition" ? { label: "Any edition", on: shown.edition === "any", clear: { edition: "any" } }
        : kind === "finish" ? { label: "Any finish", on: shown.finish === "any", clear: { finish: "any" } }
        : kind === "price" ? { label: "Any price", on: !shown.minPrice && !shown.maxPrice, clear: { minPrice: "", maxPrice: "" } }
        : kind === "condition" && !gradesOnly ? { label: "Any condition", on: shown.grader === "raw" && shown.condition === "any", clear: { condition: "any", grader: "raw" } } : null;
    return <div ref={panelRef} id="search-option-panel" role="group" aria-label={titles[kind]} data-option={kind} className={styles.panel}>
        <div className={styles.head}><p>{titles[kind]}</p>
            {/* "Any" is an answer even when it already applies, so it always closes the choices. */}
            {any && <button type="button" className={styles.any} aria-pressed={any.on} onClick={() => { if (!any.on) choose(kind as "price", any.clear); onClose(); }}>{any.label}</button>}
            <button type="button" className={styles.close} aria-label="Close options" onClick={onClose}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" /></svg></button></div>
        {kind === "condition" && <ConditionChoices {...choice} gradesOnly={gradesOnly} priced={!!priced} />}
        {kind === "edition" && <EditionChoices {...choice} picks={sets.picks} only={priced?.editions} closeups={priced?.closeups} />}
        {kind === "finish" && <FinishChoices {...choice} />}
        {kind === "price" && <PriceChoices {...choice} error={budgetError} />}
        {kind === "printing" && <SetPicks key={sets.name} picks={sets.picks} loading={sets.loading} chosen={sets.chosen} onPick={sets.onPick} />}
        {kind === "type" && <ListingTypeSwitch value={listingType} onChange={onListingType} />}
    </div>;
}

/** A picture choice: the card on top, its name and any note underneath. */
const Tile = ({ label, note, on, onChoose, children }: { label: string; note?: string; on: boolean; onChoose: () => void; children: ReactNode }) =>
    <button type="button" className={styles.tile} aria-pressed={on} aria-label={label} onClick={onChoose}>{children}<span className={styles.caption}><b>{label}</b>{note && <small>{note}</small>}</span></button>;

const EDITIONS: PhotoEdition[] = ["first-edition", "shadowless", "unlimited"];
function EditionChoices({ shown, card, settled, choose, picks, only, closeups }: ChoiceProps & { closeups?: boolean; picks: readonly SetPick[]; only?: readonly PhotoEdition[] }) {
    // With no set chosen, only the editions the named card was printed in. A set printed once still shows every choice when asked
    // for, as outlines: the person may know better than the catalog.
    const set = card?.set || shown.set, named = picks.filter(pick => pick.exact), sets = set ? [set] : (named.length ? named : picks).map(pick => pick.set);
    const printed = new Set(sets.filter(isTwoEditionSet).flatMap(editionsOf)), editions = EDITIONS.filter(edition => only ? only.includes(edition) : !printed.size || printed.has(edition) || edition === shown.edition);
    const base = editions.includes("shadowless");
    const known = card && isTwoEditionSet(card.set) ? card : null;
    const views = editions.map(edition => {
        const { sources } = pictureOf(known, edition);
        if (sources.length) {
            const crop = !closeups || !base ? undefined : edition === "first-edition"
                ? { x: .1, y: .55, zoom: 4.5 } : { x: .87, y: .43, zoom: 3.7 };
            return { edition, sources, crop, gap: null };
        }
        // 1st Edition Base Set was printed without the shadow too, so its scan's bare edge is a true close-up of Shadowless.
        const first = known?.photos["first-edition"]?.filter(allowed) ?? [];
        if (first.length && edition === "shadowless") return { edition, sources: first, crop: BARE_EDGE, gap: "close-up" as const };
        if (first.length && edition === "unlimited" && !base) return { edition, sources: first, crop: ARTWORK, gap: "close-up" as const };
        return { edition, sources: [], gap: "outline" as const };
    });
    useMissingPictures(known, settled, views.flatMap(view => view.gap ? [{ edition: view.edition, shown: view.gap }] : []));
    return <div className={styles.tiles}>{views.map(({ edition, sources, crop, gap }) => <Tile key={edition} label={editionLabels[edition]!} on={shown.edition === edition} onChoose={() => choose("edition", { edition })}>
        <ChoiceCard sources={sources} crop={crop} mark={edition === "first-edition" ? "stamp" : edition === "unlimited" && base ? "shadow" : undefined}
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

function ConditionChoices({ shown, card, settled, choose, gradesOnly, priced }: ChoiceProps & { gradesOnly?: boolean; priced?: boolean }) {
    const graded = shown.grader !== "raw";
    const extra = (["lightly-played-or-better", "moderately-played-or-better"] as const).filter(value => shown.condition === value);
    return <>
        <div className={styles.graders} role="group" aria-label="Card type">{["raw", "PSA", "CGC", "BGS", ...priced ? ["SGC"] : []].map(grader => <button key={grader} type="button" aria-pressed={shown.grader === grader}
            onClick={() => choose("condition", grader === "raw" ? { grader, condition: shown.condition } : { grader, grade: labelGrades(grader).includes(shown.grade) ? shown.grade : "9", condition: "any" })}>{grader === "raw" ? "Ungraded" : grader}</button>)}</div>
        {graded ? <GradeChoices shown={shown} card={card} settled={settled} choose={choose} /> : !gradesOnly && <>
            <div className={styles.tiles} data-wear="">{WEAR.map(([condition, note], wear) => <button key={condition} type="button" className={styles.wear} style={{ "--m": `${34 - wear * 5}%` } as CSSProperties} aria-label={conditionNames[condition]}
                aria-pressed={shown.condition === condition} onClick={() => choose("condition", { grader: "raw", condition })}><WornCard wear={wear} /><span><b>{conditionNames[condition]}</b><small>{note}</small></span></button>)}</div>
            {!priced && <><div className={styles.wide}>{(["mint-or-near-mint", "exclude-damaged", ...extra] as const).map(condition => <button key={condition} type="button" className={styles.wear} style={{ "--m": "20%" } as CSSProperties}
                aria-pressed={shown.condition === condition} onClick={() => choose("condition", { grader: "raw", condition })}><b>{conditionNames[condition]}</b></button>)}</div>
            <p className={styles.note}>We grade condition from seller photos.</p></>}</>}
    </>;
}

/** The real card beside the grades, with no slab drawn around it: we have no photo of this card in each grade.
 * Before the edition is known, only the artwork shows. */
function GradeChoices({ shown, card, settled, choose }: ChoiceProps) {
    const grades = labelGrades(shown.grader), top = grades.slice(0, 11);
    const [all, setAll] = useState(false), whole = all || !top.includes(shown.grade);
    const edition = editionFor(card, shown), { sources } = pictureOf(card, edition), art = !sources.length && card?.art && allowed(card.art.url) ? [card.art.url] : [];
    useMissingPictures(card, settled, sources.length ? [] : [{ edition, shown: art.length ? "close-up" : "outline" }]);
    return <div className={styles.graded}>
        <div className={styles.card} aria-hidden="true"><ChoiceCard sources={sources.length ? sources : art} crop={sources.length ? undefined : ARTWORK}
            onMissing={() => { if (card && edition && sources.length) reportPhotoGap(gapFor(card, edition, undefined, "load-failed", "outline")); }} /></div>
        <div className={styles.grades} role="group" aria-label="Grade on the label">{(whole ? grades : top).map(grade => <button key={grade} type="button" aria-pressed={shown.grade === grade} onClick={() => choose("condition", { grader: shown.grader, grade, condition: "any" })}>{grade}</button>)}
            {!whole && <button type="button" data-lower="" onClick={() => setAll(true)}>Lower</button>}</div>
    </div>;
}

function PriceChoices({ shown, choose, error }: ChoiceProps & { error: string }) {
    return <>
        <div className={styles.amounts}>{AMOUNTS.map(amount => <button key={amount} type="button" aria-pressed={shown.maxPrice === amount && !shown.minPrice} aria-label={`Up to $${Number(amount).toLocaleString("en-US")}`} onClick={() => choose("price", { minPrice: "", maxPrice: amount })}><small>up to</small>${Number(amount).toLocaleString("en-US")}</button>)}</div>
        <div className={styles.fields} data-money="">
            <label htmlFor="card-min-price">From ($)<input id="card-min-price" name="card-min-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No minimum" value={shown.minPrice} onChange={event => choose("price", { minPrice: event.target.value }, true)} /></label>
            <label htmlFor="card-max-price">Up to ($)<input id="card-max-price" name="card-max-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No maximum" value={shown.maxPrice} aria-invalid={error ? true : undefined} aria-describedby={error ? "price-range-error" : undefined} onChange={event => choose("price", { maxPrice: event.target.value }, true)} /></label>
        </div>
        {error && <p id="price-range-error" className={styles.error} role="status"><StatusIcon tone="error" />{error}</p>}
    </>;
}

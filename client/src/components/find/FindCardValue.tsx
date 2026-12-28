import { useEffect, useState, type ComponentProps } from "react";
import type { CatalogChoice } from "../../../../shared/search-plan";
import { fetchPrintingOptions } from "../../api";
import { AnyCardValue } from "../value/CardValue";
import styles from "./CardSearch.module.css";

type Props = Omit<ComponentProps<typeof AnyCardValue>, "catalogId" | "finishes"> & { card: CatalogChoice };
const numberKey = (value: string) => value.trim().replace(/^0+(?=\d)/, "").replace(/\/102$/, "");

// The Base Set search result can represent any edition. The price catalog stores
// 1st Edition and Shadowless together on a different record from Unlimited.
export function FindCardValue({ card, ...props }: Props) {
    const { edition, finish } = props;
    const { set, name, number, catalogId, finishes } = card;
    const wanted = edition === "unlimited" ? "Base Set" : "Base Set (Shadowless)";
    const resolve = edition && /^base set(?: \(shadowless\))?$/i.test(set) && set.toLowerCase() !== wanted.toLowerCase();
    const [attempt, retry] = useState(0);
    const [record, setRecord] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!resolve) return;
        const controller = new AbortController();
        fetchPrintingOptions({ name, number, set: wanted }, controller.signal).then(({ options }) => {
            if (controller.signal.aborted) return;
            const ids = new Set(options.filter(option => option.set.toLowerCase() === wanted.toLowerCase()
                && option.name.toLowerCase() === name.toLowerCase() && numberKey(option.number) === numberKey(number)
                && (!finish || option.finish === finish) && option.firstEdition === (edition === "first-edition"))
                .map(option => option.catalogId));
            setRecord(ids.size === 1 ? [...ids][0]! : "");
        }, () => { if (!controller.signal.aborted) setFailed(true); });
        return () => controller.abort();
    }, [resolve, name, number, wanted, finish, edition, attempt]);

    if (resolve && failed) return <div role="alert">Couldn’t load this edition.
        <button type="button" className={styles.textButton} onClick={() => { setFailed(false); retry(n => n + 1); }}>Try again</button></div>;
    if (resolve && record === null) return <p role="status">Finding this edition…</p>;
    if (resolve && !record) return <p role="status">We couldn’t match this edition to a single price record.</p>;
    return <AnyCardValue {...props} catalogId={resolve ? record! : catalogId} finishes={finishes} />;
}

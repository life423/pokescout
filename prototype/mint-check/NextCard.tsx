import guide from "../../client/src/components/scanner/GradeGuide.module.css";

/** The result's last buttons. While the closer look is on offer it holds the screen's one filled button, so these stay outlined. */
export function NextCard({ main, onAgain }: { main: boolean; onAgain: () => void }) {
    return <div className={guide.resultActions}><div className={guide.buttons}>
        <button type="button" className={main ? guide.primary : guide.secondary} onClick={onAgain}>Grade another card</button>
        <button type="button" className={guide.secondary} disabled>View my grades</button>
    </div></div>;
}

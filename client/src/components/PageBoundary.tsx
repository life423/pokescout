import { Component, type ReactNode } from "react";
import styles from "./PageBoundary.module.css";

interface Props {
    children: ReactNode;
    /** The whole app rather than one page: starting over at the home page, since there's no nav left to leave by. */
    whole?: boolean;
}

/** Shows a way forward in place of a page that broke. Without it React removes everything, header included. */
export class PageBoundary extends Component<Props, { broken: boolean }> {
    state = { broken: false };
    static getDerivedStateFromError() { return { broken: true }; }
    render() {
        const { children, whole } = this.props;
        if (!this.state.broken) return children;
        return <section className={styles.broken} role="alert">
            <h2>{whole ? "Pokescout stopped working" : "This page didn’t open"}</h2>
            <p>{whole ? "Reload to start again." : "Reload to try again. The other pages still work."}</p>
            <button type="button" onClick={() => whole ? window.location.assign("/") : window.location.reload()}>Reload Pokescout</button>
        </section>;
    }
}

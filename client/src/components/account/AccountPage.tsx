import { ShippingDestination } from "./ShippingDestination";
import styles from "./AccountPage.module.css";

/** The phone's Account page: who is signed in, the searches left and where orders ship. Wider screens keep these in their menu and Settings. */
export function AccountPage({ email, balanceLine }: { email: string; balanceLine: string | null }) {
    return <div className={styles.page}>
        <h2>Account</h2>
        <dl className={styles.card}>
            <div><dt>Signed in as</dt><dd>{email}</dd></div>
            {balanceLine && <div><dt>Searches</dt><dd>{balanceLine}</dd></div>}
        </dl>
        <section className={styles.card} aria-labelledby="account-delivery"><h3 id="account-delivery">Delivery</h3><ShippingDestination /></section>
    </div>;
}

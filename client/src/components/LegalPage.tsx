import type { ReactNode } from "react";
import styles from "./LegalPage.module.css";

// The Terms of Service and Privacy Policy, at /terms and /privacy. They open
// signed in or out, so anyone can read them before signing in. The text was
// approved by Andrew on December 18, 2026; keep it in step with what the app
// really collects (see the draft doc linked in the project's memory).
export type LegalDoc = "terms" | "privacy";
export const LEGAL_PATHS: Record<string, LegalDoc> = { "/terms": "terms", "/privacy": "privacy" };

const UPDATED = "December 18, 2026";
const CONTACT = "drew@drewclark.io";
const Mail = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;

function Section({ title, children }: { title: string; children: ReactNode }) {
    return <section className={styles.section}><h2>{title}</h2>{children}</section>;
}

function Terms() {
    return <>
        <p>These terms are an agreement between you and Andrew Clark ("Pokescout", "we", "us"), who runs Pokescout at pokescout.drewclark.io and in the Pokescout Android app. By signing in or using Pokescout, you agree to these terms and to our <a href="/privacy">Privacy Policy</a>. If you don't agree, please don't use Pokescout.</p>
        <Section title="What Pokescout does">
            <p>Pokescout helps you research Pokémon cards. It can search eBay listings, estimate what a card is worth from recent sales, estimate a card's grade from your photos, save favorites, and remind you before auctions end.</p>
        </Section>
        <Section title="Who can use it">
            <p>You must be at least 18, or the age of majority where you live, to use Pokescout. You sign in with a Google account, and you're responsible for what happens under your account. Tell us right away at <Mail /> if you think someone else has used it.</p>
        </Section>
        <Section title="Values and grades are estimates">
            <p>Card values in Pokescout are estimates built from other people's sales. They come from PKMNPrices, which reports TCGplayer and eBay sold prices, and from the eBay APIs. Sales data can be late, incomplete or wrong, and a card's real price depends on things we can't see.</p>
            <p>Photo grades are estimates made by software from your photos. They are not grades from PSA, CGC, Beckett or any other grading company, and a grading company may grade the same card differently.</p>
            <p>No value or grade in Pokescout is an appraisal, an offer to buy, or financial advice. Decide for yourself before you buy, sell, bid or send a card for grading.</p>
        </Section>
        <Section title="Bids and purchases">
            <p>Pokescout never places a bid, buys an item or spends your money without you taking the action yourself. Reminders and suggestions are only suggestions: you bid and buy on eBay, under eBay's own rules, and any deal is between you and the seller. We aren't a party to any sale and aren't responsible for listings, sellers, items or shipping.</p>
        </Section>
        <Section title="Your photos">
            <p className={styles.callout}>When you use Grade a card, the photos you upload are always saved and used to improve Pokescout's grading, including training our own grading software. This happens for every graded photo, and there is no setting to turn it off. Don't use Grade a card for photos you don't want kept.</p>
            <p>You keep ownership of your photos. By uploading them, you give us a worldwide, royalty-free, permanent license to store, copy, analyze and use them to run and improve Pokescout, including building and training our grading models. You confirm that you took the photos or have the right to share them, and that they show cards, not people or private information.</p>
        </Section>
        <Section title="Fair use of Pokescout">
            <p>Please don't:</p>
            <ul>
                <li>break the law or other people's rights while using Pokescout;</li>
                <li>try to get around free search limits, for example with extra accounts, VPNs or scripts;</li>
                <li>scrape, copy or resell Pokescout's data, values or grades;</li>
                <li>probe, overload or break Pokescout or the services it uses;</li>
                <li>upload anything that isn't a photo of a card.</li>
            </ul>
            <p>We may limit, suspend or close an account that breaks these rules.</p>
        </Section>
        <Section title="Other services">
            <p>Pokescout relies on services run by others, including Google (sign-in), eBay, PKMNPrices, OpenAI and Microsoft Azure. Your use of eBay is governed by eBay's own terms. Those services can change or stop, and when they do, parts of Pokescout may change or stop too.</p>
            <p>Pokescout isn't affiliated with or endorsed by eBay, TCGplayer, PKMNPrices, PSA, CGC, Nintendo, The Pokémon Company or Game Freak. Pokémon names and images belong to their owners.</p>
        </Section>
        <Section title="Subscriptions and payment">
            <p>Pokescout has no paid plans yet. Before any paid plan starts, we'll update these terms with its price, billing, renewal, cancellation and refunds, and tell you first.</p>
        </Section>
        <Section title="Changes and ending">
            <p>We may change Pokescout or these terms. If a change matters, we'll tell you in the app or by email before it takes effect, and using Pokescout afterward means you accept it. You can stop using Pokescout at any time and ask us to delete your account. We may stop offering Pokescout, or end your access if you break these terms.</p>
        </Section>
        <Section title="No warranty, limited liability">
            <p>Pokescout is provided "as is" and "as available", without warranties of any kind. To the fullest extent the law allows, we aren't liable for indirect or consequential losses, or for any loss from a value, a grade, a missed auction, a purchase or a sale. Our total liability to you for anything is limited to the greater of what you paid us in the 12 months before the claim or $50.</p>
        </Section>
        <Section title="Law and contact">
            <p>These terms are governed by the laws of Texas, USA. Questions: <Mail />.</p>
        </Section>
    </>;
}

function Privacy() {
    return <>
        <p>This policy explains what Pokescout collects, why, who it's shared with, and your choices. Pokescout is run by Andrew Clark; the <a href="/terms">Terms of Service</a> say more about using it.</p>
        <Section title="What we collect">
            <ul>
                <li><strong>From Google sign-in:</strong> your name, email address and profile picture, plus Google's account id for you. We don't see your Google password.</li>
                <li><strong>Grade a card photos:</strong> every photo you upload to Grade a card, and the grade and any correction you make. These are always kept and used to improve Pokescout's grading.</li>
                <li><strong>What you do in Pokescout:</strong> your searches, the cards you look up, favorites, auction reminders, and how many searches you've used.</li>
                <li><strong>If you connect eBay:</strong> a token from eBay that lets Pokescout read your eBay account id. We store it encrypted. We never see your eBay password.</li>
                <li><strong>Technical data:</strong> your IP address, browser and device type, and the cookies below. We use your IP address and network to limit free searches and to stop abuse.</li>
            </ul>
        </Section>
        <Section title="Cookies and sessions">
            <p>Pokescout uses only cookies it needs to work. There are no advertising or analytics cookies.</p>
            <ul>
                <li><strong>ps_session</strong> keeps you signed in. It lasts up to 30 days and renews while you use Pokescout.</li>
                <li><strong>ps_signin</strong> is used for a few minutes while you sign in with Google, to make the sign-in safe.</li>
                <li><strong>ps_device</strong> recognizes your browser so free searches can be counted fairly. It lasts up to 400 days.</li>
            </ul>
            <p>If you block these cookies, you won't be able to sign in.</p>
        </Section>
        <Section title="How we use it">
            <ul>
                <li>To sign you in and run your account.</li>
                <li>To search listings, estimate values and grade your photos.</li>
                <li><strong>To improve Pokescout's grading.</strong> Grade a card photos are always saved and used to check and improve our grading, including training our own grading models. There is no opt-out. If you don't want a photo kept, don't upload it.</li>
                <li>To count free and paid searches and prevent abuse of free searches.</li>
                <li>To keep Pokescout secure, fix problems, and follow the law.</li>
            </ul>
            <p>We don't sell your personal information, and we don't use it for advertising.</p>
        </Section>
        <Section title="Who we share it with">
            <p>We share data only with services that help run Pokescout:</p>
            <ul>
                <li><strong>Microsoft Azure</strong> hosts Pokescout and stores its data.</li>
                <li><strong>Google</strong> handles sign-in.</li>
                <li><strong>OpenAI</strong> receives your Grade a card photos to produce your grade, and the titles of eBay sales to help read each card's condition.</li>
                <li><strong>eBay</strong> receives searches for listings, and your sign-in if you connect your eBay account.</li>
                <li><strong>PKMNPrices</strong> receives the cards you look up, to return TCGplayer and eBay sold prices.</li>
                <li><strong>PSA</strong> receives a certification number when you look one up.</li>
                <li><strong>ProxyCheck (proxycheck.io)</strong> may receive your IP address to check for VPNs before giving a free search.</li>
            </ul>
            <p>Each of these handles data under its own privacy policy. We may also share information if the law requires it, to protect Pokescout or its users, or as part of selling or transferring Pokescout.</p>
        </Section>
        <Section title="How long we keep it">
            <ul>
                <li>Account details: while your account is open.</li>
                <li>Sign-in sessions: up to 30 days.</li>
                <li>Free search records: about 30 days.</li>
                <li>Grade a card photos and grades: kept indefinitely to improve grading.</li>
            </ul>
        </Section>
        <Section title="Your choices">
            <ul>
                <li>You can sign out at any time.</li>
                <li>You can disconnect your eBay account in Pokescout.</li>
                <li>You can ask us to see, correct or delete your personal information by emailing <Mail />. We'll answer within 30 days. Depending on where you live, you may have more rights under local law.</li>
            </ul>
        </Section>
        <Section title="Security">
            <p>Data is sent over HTTPS and stored on Azure, and eBay tokens are encrypted. No system is perfectly secure, so we can't promise data will never be exposed. If a breach affects you, we'll tell you as the law requires.</p>
        </Section>
        <Section title="Children">
            <p>Pokescout isn't for children. We don't knowingly collect information from anyone under 13, and we'll delete it if we learn we have.</p>
        </Section>
        <Section title="Changes and contact">
            <p>If we change this policy in a way that matters, we'll tell you in the app or by email first. Questions or requests: <Mail />.</p>
        </Section>
    </>;
}

export function LegalPage({ doc }: { doc: LegalDoc }) {
    const title = doc === "terms" ? "Terms of Service" : "Privacy Policy";
    return <article className={styles.page} aria-labelledby="legal-title">
        <header className={styles.head}>
            <h1 id="legal-title" className={styles.title}>{title}</h1>
            <p className={styles.updated}>Last updated {UPDATED}</p>
        </header>
        <div className={styles.body}>{doc === "terms" ? <Terms /> : <Privacy />}</div>
        <p className={styles.back}><a href="/">Back to Pokescout</a></p>
    </article>;
}

export function LegalLinks({ className }: { className?: string }) {
    return <nav className={className} aria-label="Legal">
        <a href="/terms">Terms of Service</a><a href="/privacy">Privacy Policy</a>
    </nav>;
}

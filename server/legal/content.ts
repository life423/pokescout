// The words of the Terms of Service and Privacy Policy. Andrew approved the
// text on December 18, 2026 and asked on December 19 for the terms to claim
// as much of Pokescout as possible as ours. Keep it in step with what the app
// really collects. These strings are trusted HTML written here, never user input.

export const UPDATED = "December 25, 2026";
export const OWNER = "Andrew Clark";
export const CONTACT = "drew@drewclark.io";
const mail = `<a href="mailto:${CONTACT}">${CONTACT}</a>`;

export interface LegalSection { title: string; html: string }
export interface LegalDocument { title: string; intro: string; sections: LegalSection[] }

export const TERMS: LegalDocument = {
    title: "Terms of Service",
    intro: `<p>These terms are an agreement between you and ${OWNER} ("Pokescout", "we", "us"), who runs Pokescout at pokescout.drewclark.io and in the Pokescout Android app. By signing in or using Pokescout, you agree to these terms and to our <a href="/privacy">Privacy Policy</a>. If you don't agree, please don't use Pokescout.</p>`,
    sections: [
        { title: "What Pokescout does", html: `<p>Pokescout helps you research Pokémon cards. It can search eBay listings, estimate what a card is worth from recent sales, estimate a card's grade from your photos, save favorites, and remind you before auctions end.</p>` },
        { title: "Who can use it", html: `<p>You must be at least 18, or the age of majority where you live, to use Pokescout. You sign in with a Google account, and you're responsible for what happens under your account. Tell us right away at ${mail} if you think someone else has used it.</p>` },
        { title: "Values and grades are estimates", html: `<p>Card values in Pokescout are estimates built from other people's sales. They come from PKMNPrices, which reports TCGplayer and eBay sold prices, and from the eBay APIs. Sales data can be late, incomplete or wrong, and a card's real price depends on things we can't see.</p>
<p>Photo grades are estimates made by software from your photos. They are not grades from PSA, CGC, Beckett or any other grading company, and a grading company may grade the same card differently.</p>
<p>No value or grade in Pokescout is an appraisal, an offer to buy, or financial advice. Decide for yourself before you buy, sell, bid or send a card for grading.</p>` },
        { title: "Bids and purchases", html: `<p>Pokescout never places a bid, buys an item or spends your money without you taking the action yourself. Reminders and suggestions are only suggestions: you bid and buy on eBay, under eBay's own rules, and any deal is between you and the seller. We aren't a party to any sale and aren't responsible for listings, sellers, items or shipping.</p>` },
        { title: "Your photos", html: `<p class="callout">When you use Grade a card, the photos you upload are always saved and used to improve Pokescout's grading, including training our own grading software. This happens for every graded photo, and there is no setting to turn it off. Don't use Grade a card for photos you don't want kept.</p>
<p>You keep ownership of your photos. By uploading them, you give us a worldwide, royalty-free, permanent, irrevocable license to store, copy, analyze, modify and use them to run and improve Pokescout, including building and training our grading models. Models, data and other work we create from them belong to us. You confirm that you took the photos or have the right to share them, and that they show cards, not people or private information.</p>` },
        { title: "Pokescout belongs to us", html: `<p>Pokescout and everything in it is owned by ${OWNER} and protected by United States and international copyright, trademark, trade secret and other laws. That includes its software, source code and object code; its screens, layouts, look and feel and the Holo foil design; its name, logo, icons, graphics and text; the values, grades and other results it produces; its methods for finding listings and estimating values and grades, including its condition and printing models, grading models and training data; and the way it selects, arranges and compiles information. © 2026 ${OWNER}. All rights reserved.</p>
<p>We give you a limited, personal, non-exclusive, non-transferable and revocable license to use Pokescout for your own card research, as these terms allow. We keep every right we don't expressly give you.</p>
<p>Unless we agree in writing, you may not:</p>
<ul>
<li>copy, modify, translate or make derivative works of Pokescout or any part of it;</li>
<li>reverse engineer, decompile or disassemble it, or try to find its source code, models or methods, except where the law allows this despite these terms;</li>
<li>scrape, crawl or bulk export its values, grades or other data, or access it with bots or scripts;</li>
<li>republish, sell, license or share its values, grades or other results, beyond telling someone about a card you looked up;</li>
<li>frame or mirror Pokescout, or remove or hide any copyright or ownership notice;</li>
<li>use Pokescout or anything it produces to build a competing product, or to train or improve any AI or machine learning model;</li>
<li>use the Pokescout name or logo without our permission.</li>
</ul>
<p>Some of Pokescout's source code may be publicly viewable. Being able to see it gives you no license to it: it is all rights reserved, and you may not copy, run, modify or distribute it without our written permission.</p>
<p>This section doesn't claim what belongs to others: eBay listings and photos, sales data from PKMNPrices, TCGplayer and eBay, and Pokémon names and images stay with their owners. If you send us ideas or feedback, we may use them freely, without owing you anything.</p>` },
        { title: "Fair use of Pokescout", html: `<p>Please don't:</p>
<ul>
<li>break the law or other people's rights while using Pokescout;</li>
<li>try to get around free search limits, for example with extra accounts, VPNs or scripts;</li>
<li>probe, overload or break Pokescout or the services it uses;</li>
<li>upload anything that isn't a photo of a card.</li>
</ul>
<p>We may limit, suspend or close an account that breaks these rules or the section above.</p>` },
        { title: "Other services", html: `<p>Pokescout relies on services run by others, including Google (sign-in), eBay, PKMNPrices, OpenAI and Microsoft Azure. Your use of eBay is governed by eBay's own terms. Those services can change or stop, and when they do, parts of Pokescout may change or stop too.</p>
<p>Pokescout isn't affiliated with or endorsed by eBay, TCGplayer, PKMNPrices, PSA, CGC, Nintendo, The Pokémon Company or Game Freak. Pokémon names and images belong to their owners.</p>` },
        { title: "Subscriptions and payment", html: `<p>Pokescout has no paid plans yet. Before any paid plan starts, we'll update these terms with its price, billing, renewal, cancellation and refunds, and tell you first.</p>` },
        { title: "Changes and ending", html: `<p>We may change Pokescout or these terms. If a change matters, we'll tell you in the app or by email before it takes effect, and using Pokescout afterward means you accept it. You can stop using Pokescout at any time and ask us to delete your account. We may stop offering Pokescout, or end your access if you break these terms. The sections on your photos, our ownership, warranties and liability still apply after your access ends.</p>` },
        { title: "No warranty, limited liability", html: `<p>Pokescout is provided "as is" and "as available", without warranties of any kind. To the fullest extent the law allows, we aren't liable for indirect or consequential losses, or for any loss from a value, a grade, a missed auction, a purchase or a sale. Our total liability to you for anything is limited to the greater of what you paid us in the 12 months before the claim or $50.</p>` },
        { title: "Law and contact", html: `<p>These terms are governed by the laws of Texas, USA. Questions: ${mail}.</p>` },
    ],
};

export const PRIVACY: LegalDocument = {
    title: "Privacy Policy",
    intro: `<p>This policy explains what Pokescout collects, why, who it's shared with, and your choices. Pokescout is run by ${OWNER}; the <a href="/terms">Terms of Service</a> say more about using it.</p>`,
    sections: [
        { title: "What we collect", html: `<ul>
<li><strong>From Google sign-in:</strong> your name, email address and profile picture, plus Google's account id for you. We don't see your Google password.</li>
<li><strong>Grade a card photos:</strong> every photo you upload to Grade a card, and the grade and any correction you make. These are always kept and used to improve Pokescout's grading.</li>
<li><strong>What you do in Pokescout:</strong> your searches, the cards you look up, favorites, auction reminders, and how many searches you've used.</li>
<li><strong>Your shipping ZIP:</strong> We save your ZIP and send it to eBay for shipping estimates. Until you enter one, we use a ZIP in Kansas City, MO. If you tap "Use my location", your browser sends your location to Pokescout to find the nearest ZIP. We don't store those coordinates. We look up ZIP and town names on our server using data from <a href="https://www.geonames.org/">GeoNames</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>).</li>
<li><strong>If you connect eBay:</strong> a token from eBay that lets Pokescout read your eBay account id. We store it encrypted. We never see your eBay password.</li>
<li><strong>Technical data:</strong> your IP address, browser and device type, and the cookies below. We use your IP address and network to limit free searches and to stop abuse.</li>
</ul>` },
        { title: "Cookies and sessions", html: `<p>Pokescout uses only cookies it needs to work. There are no advertising or analytics cookies.</p>
<ul>
<li><strong>ps_session</strong> keeps you signed in. It lasts up to 30 days and renews while you use Pokescout.</li>
<li><strong>ps_signin</strong> is used for a few minutes while you sign in with Google, to make the sign-in safe.</li>
<li><strong>ps_device</strong> recognizes your browser so free searches can be counted fairly. It lasts up to 400 days.</li>
<li>Microsoft Azure, which hosts Pokescout, sets its own sign-in cookies to check that you're signed in before the app opens.</li>
</ul>
<p>If you block these cookies, you won't be able to sign in.</p>` },
        { title: "How we use it", html: `<ul>
<li>To sign you in and run your account.</li>
<li>To search listings, estimate values and grade your photos.</li>
<li><strong>To improve Pokescout's grading.</strong> Grade a card photos are always saved and used to check and improve our grading, including training our own grading models. There is no opt-out. If you don't want a photo kept, don't upload it.</li>
<li>To count free and paid searches and prevent abuse of free searches.</li>
<li>To keep Pokescout secure, fix problems, and follow the law.</li>
</ul>
<p>We don't sell your personal information, and we don't use it for advertising.</p>` },
        { title: "Who we share it with", html: `<p>We share data only with services that help run Pokescout:</p>
<ul>
<li><strong>Microsoft Azure</strong> hosts Pokescout and stores its data.</li>
<li><strong>Google</strong> handles sign-in.</li>
<li><strong>OpenAI</strong> receives your Grade a card photos to produce your grade, and the titles of eBay sales to help read each card's condition.</li>
<li><strong>eBay</strong> receives listing searches and your ZIP for shipping estimates. If you connect your eBay account, you sign in with eBay.</li>
<li><strong>PKMNPrices</strong> receives the cards you look up, to return TCGplayer and eBay sold prices.</li>
<li><strong>PSA</strong> receives a certification number when you look one up.</li>
<li><strong>ProxyCheck (proxycheck.io)</strong> may receive your IP address to check for VPNs before giving a free search.</li>
</ul>
<p>Each of these handles data under its own privacy policy. We may also share information if the law requires it, to protect Pokescout or its users, or as part of selling or transferring Pokescout.</p>` },
        { title: "How long we keep it", html: `<ul>
<li>Account details: while your account is open.</li>
<li>Sign-in sessions: up to 30 days.</li>
<li>Free search records: about 30 days.</li>
<li>Your past searches and what they found: kept indefinitely. One you delete is hidden from your lists right away and leaves the live site after about 30 days. We keep a private copy in our records unless you ask us to erase it. The eBay listings in them are shown for about six hours.</li>
<li>Grade a card photos and grades: kept indefinitely to improve grading. A saved grade you delete is hidden from your lists right away and leaves the live site after about 30 days. We keep a private copy in our records unless you ask us to erase it.</li>
</ul>` },
        { title: "Your choices", html: `<ul>
<li>You can sign out at any time.</li>
<li>You can disconnect your eBay account in Pokescout.</li>
<li>You can ask us to see, correct or delete your personal information by emailing ${mail}. We'll answer within 30 days. Depending on where you live, you may have more rights under local law.</li>
</ul>` },
        { title: "Security", html: `<p>Data is sent over HTTPS and stored on Azure, and eBay tokens are encrypted. No system is perfectly secure, so we can't promise data will never be exposed. If a breach affects you, we'll tell you as the law requires.</p>` },
        { title: "Children", html: `<p>Pokescout isn't for children. We don't knowingly collect information from anyone under 13, and we'll delete it if we learn we have.</p>` },
        { title: "Changes and contact", html: `<p>If we change this policy in a way that matters, we'll tell you in the app or by email first. Questions or requests: ${mail}.</p>` },
    ],
};

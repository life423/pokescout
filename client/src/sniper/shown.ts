/** Off until eBay approves our bidding access: no Sniper page, and no auction reminders, which only that page shows.
 * Build with VITE_SHOW_SNIPER=1 to bring both back. */
export const SNIPER_SHOWN = import.meta.env.VITE_SHOW_SNIPER === "1";

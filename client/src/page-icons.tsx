/** Each page's picture, on the bar, in the menu and on History's rows. Drawn as lines on a 24 by 24 grid. */
export const PAGE_ICONS = {
    search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
    value: <><path d="M3.5 12.5V4.5a1 1 0 0 1 1-1h8l8 8-9 9z" /><circle cx="8.5" cy="8.5" r="1.6" /></>,
    flip: <><path d="M4 9h13l-3.5-3.5" /><path d="M20 15H7l3.5 3.5" /></>,
    movers: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
    grade: <><rect x="3" y="6.5" width="18" height="13" rx="2.5" /><path d="M8.5 6.5 10 4h4l1.5 2.5" /><circle cx="12" cy="13" r="3.5" /></>,
    auctions: <><circle cx="12" cy="12" r="7.5" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /></>,
    history: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
};

/** The phone's tabs fill in when open (Flip's arrows, with no inside, thicken), so the open one reads by shape as well as color. Holes are cut with the even-odd rule. */
export const OPEN_ICONS: Partial<Record<keyof typeof PAGE_ICONS, React.ReactNode>> = {
    search: <><path fill="currentColor" fillOpacity=".3" d="M17.5 11a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z" /><path d="m16 16 4.5 4.5" /></>,
    value: <path fill="currentColor" fillRule="evenodd" d="M3.5 12.5V4.5a1 1 0 0 1 1-1h8l8 8-9 9zM10.7 8.5a2.2 2.2 0 1 0-4.4 0 2.2 2.2 0 0 0 4.4 0z" />,
    flip: <g strokeWidth="2.8"><path d="M4 9h13l-3.5-3.5" /><path d="M20 15H7l3.5 3.5" /></g>,
    grade: <path fill="currentColor" fillRule="evenodd" d="M5.5 6.5h3L10 4h4l1.5 2.5h3A2.5 2.5 0 0 1 21 9v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17V9a2.5 2.5 0 0 1 2.5-2.5zM16 13a4 4 0 1 0-8 0 4 4 0 0 0 8 0z" />,
};

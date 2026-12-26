import type { ReactNode } from "react";

/** Check value: a trading card with a dollar sign, for what a card is worth. */
export const VALUE_ICON = "M7.4 2.8h9.2A2.4 2.4 0 0 1 19 5.2v13.6a2.4 2.4 0 0 1-2.4 2.4H7.4A2.4 2.4 0 0 1 5 18.8V5.2a2.4 2.4 0 0 1 2.4-2.4zM14.7 9.55c-.3-1.15-1.4-1.65-2.7-1.65-1.55 0-2.7.75-2.7 2.05 0 2.8 5.5 1.4 5.5 4.2 0 1.3-1.3 2.05-2.8 2.05-1.4 0-2.45-.65-2.85-1.8M12 6.35V7.9M12 16.2v1.55";

/** Each page's picture, on the bar and on Recent cards' rows. Drawn as lines on a 24 by 24 grid. */
export const PAGE_ICONS = {
    search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
    value: <path d={VALUE_ICON} />,
    flip: <><path d="M4 9h13l-3.5-3.5" /><path d="M20 15H7l3.5 3.5" /></>,
    movers: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
    grade: <><rect x="3" y="6.5" width="18" height="13" rx="2.5" /><path d="M8.5 6.5 10 4h4l1.5 2.5" /><circle cx="12" cy="13" r="3.5" /></>,
    auctions: <><circle cx="12" cy="12" r="7.5" /><path d="M12 2v5M12 17v5M2 12h5M17 12h5" /></>,
};

/** The open page's picture on the phone's tabs, filled in. Pages drawn with open lines have none and only get bolder. */
export const SOLID_ICONS: Partial<Record<keyof typeof PAGE_ICONS, ReactNode>> = {
    // The dollar sign is cut out as a shape: a stroke here would close it up.
    value: <path fill="currentColor" stroke="none" fillRule="evenodd" d="M7.4 1.95h9.2a3.25 3.25 0 0 1 3.25 3.25v13.6a3.25 3.25 0 0 1-3.25 3.25H7.4a3.25 3.25 0 0 1-3.25-3.25V5.2A3.25 3.25 0 0 1 7.4 1.95zM11.05 7.06L10.14 7.33L9.59 7.64L9.12 8.05L8.73 8.56L8.47 9.17L8.37 9.85L8.39 10.21L8.63 11.08L8.9 11.53L9.79 12.29L10.8 12.71L12.75 13.25L13.43 13.54L13.73 13.82L13.83 14.39L13.63 14.74L13.43 14.9L12.83 15.17L12.1 15.27L11.6 15.26L10.96 15.09L10.5 14.8L9.83 13.76L9.52 13.56L9.16 13.49L8.79 13.57L8.49 13.78L8.29 14.09L8.22 14.45L8.47 15.22L8.88 15.85L9.29 16.27L9.76 16.61L10.28 16.87L11.05 17.09L11.05 17.75L11.12 18.11L11.33 18.42L11.64 18.63L12 18.7L12.36 18.63L12.67 18.42L12.88 18.11L12.95 17.75L12.95 17.08L14.02 16.75L14.59 16.41L15.08 15.96L15.35 15.61L15.63 15L15.75 14.3L15.73 13.93L15.49 13.06L15.22 12.61L14.6 12.03L13.44 11.48L11.37 10.9L10.7 10.61L10.39 10.32L10.27 9.89L10.36 9.54L10.65 9.22L11.19 8.97L12.01 8.86L12.7 8.94L13 9.02L13.43 9.27L13.69 9.59L13.99 10.22L14.29 10.43L14.65 10.52L15.02 10.46L15.34 10.27L15.55 9.97L15.64 9.61L15.58 9.24L15.34 8.66L14.73 7.88L14.25 7.53L13.74 7.27L12.95 7.05L12.95 6.35L12.88 5.99L12.67 5.68L12.36 5.47L12 5.4L11.64 5.47L11.33 5.68L11.12 5.99L11.05 6.35z" />,
    grade: <><path data-solid="" d="M8.5 6.5 10 4h4l1.5 2.5h3A2.5 2.5 0 0 1 21 9v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17V9a2.5 2.5 0 0 1 2.5-2.5zM12 8.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 1 0 0-8.8z" /><circle data-solid="" cx="12" cy="13" r="1" /></>,
};

/** How far back one day of the "Any condition" eBay line looks: the shortest of these that holds enough sales. */
export const WINDOWS_DAYS = [14, 30, 60, 90] as const;
export const WINDOW_SALES = 10;

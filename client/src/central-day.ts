const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" });
/** The day it is in Chicago, like the daily price scan. In UTC, tomorrow starts at 6 or 7 in the evening there. */
export const centralDay = (when: string | number | Date) => DAY.format(new Date(when));

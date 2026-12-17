/** Lowercase ASCII words with accents removed, for comparing label, seller and catalog text. */
export const plainText = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

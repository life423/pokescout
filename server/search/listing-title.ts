import { plainText } from "../../shared/text.ts";
import { compareCardNumbers } from "../../shared/card-number.ts";

export const foreignLanguageTitle = (title: string) => /\b(?:japanese|japan|jpn|korean|chinese|german|french|italian|spanish|portuguese)\b/.test(plainText(title));

export function numberInTitle(title: string): string[] {
    // Letters belong to the number only when they touch it, as in H9/H32, or both halves have them, as in TG-05/TG-30.
    // "Speon-Aquapolis-Holo-H9/H32" is the number H9/H32 after words joined by hyphens.
    return [...title.matchAll(/\b([a-zA-Z]{1,4}-\d+[a-zA-Z]*\s*\/\s*[a-zA-Z]{1,4}-?\d+[a-zA-Z]*|[a-zA-Z]{0,5}\d+[a-zA-Z]*\s*\/\s*[a-zA-Z]{0,5}\d+[a-zA-Z]*)\b/g)].map(match => match[1]!);
}

/** A missing number is neutral. Multiple printed numbers can include the target. */
export function titleNumberConflict(numbers: string[], target: string): boolean {
    return numbers.length > 0 && numbers.every(number => compareCardNumbers(number, target) === false);
}

/** Whether the title says 1st Edition, in words or as "1st Ed", without denying or questioning it. */
export const claimsFirstEdition = (title: string) => [...title.matchAll(/\b(?:1st|first)[ -]*ed(?:ition)?\b/gi)].some(match =>
    !/\b(?:not|non|no|without)(?: an?)?[\s-]*$/i.test(title.slice(0, match.index)) && !/^\.?\s*\?/.test(title.slice(match.index + match[0].length)));

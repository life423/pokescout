/** Opens the computer's file picker for one picture. Null when it was closed without choosing. */
export function pickPhoto(): Promise<File | null> {
    return new Promise(done => {
        const input = document.createElement("input");
        input.type = "file"; input.accept = "image/*";
        input.onchange = () => done(input.files?.[0] ?? null);
        input.oncancel = () => done(null);
        input.click();
    });
}

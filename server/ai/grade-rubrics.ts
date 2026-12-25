// Grading standards for the shared grade store (grade-store.ts).
//
// Each output schema has numbered rubrics. A rubric lists the sha256 of every
// set of instructions that grades the same way. Grades made under any of a
// rubric's instructions answer requests made under any other of them.
//
// When grading instructions change, the server logs their new hash once. Then:
//   - the change keeps grades the same (rewording, a clearer example, a typo):
//     add the hash to the current rubric, and every saved grade keeps working;
//   - the change should move grades (a new rule, a stricter standard): add a
//     new rubric number with the hash, and listings are graded again.
// An unregistered hash is safe: its grades are reused only for exactly the
// same instructions, the way saved answers worked before the grade store.
// Rubric 1 of each schema is the instructions in use on December 18, 2026.
export const GRADE_RUBRICS: Record<string, Record<string, string[]>> = {
    // Stage 1: card identity from the lead photo.
    listing_identity_reading_v2: {
        1: ["7613b23bd7d79888ff2656a3df7e0a9da0458a8e94384d904b980c036155f09f",
            // December 19: shorter evidence (same triage outcomes on 60 copies)
            "f7cc627dab460138fcceb255bcc46a07a4f85b9705a9c746489c75548204a415"],
        // Distinguish ordinary printed graphics from added stamps and verify foil placement.
        2: ["dc04aa69a8994f3b89f0cf5ac35a7d1e2f0ffe843957e305919e45a2364ac6f7"],
    },
    // Stage 2: full identity and condition assessment (also the finalist second look).
    listing_full_assessment_v2: {
        1: ["038af804b434b5d54c98a845c9b2a228a6c86bddda6f5e821bfca65dea8e3c95",
            // December 19: shorter identity evidence (grades within run-to-run noise on 40 copies)
            "56a3d1ed627ff3a0f4b239d5ee58da41e0f16cb989c26b458680c9591df685de"],
        2: ["6b68c10312cbca10d7ea813f9b58a6e9bea7898fb9ccac2ef4bf52aee0e7df59"],
        // Inspect mirrored corners and distinguish scan lines from creases.
        3: ["484e55170f41ab9836d5c958e642154a1edabf99373831bad827471994321b3f"],
        // Explicit, cited special-stamp evidence in the full photo review.
        4: ["06da25376442bbad892f283ad96b214aa336f754d6919cd20f1863da98bde3a8"],
        // Same printing guidance, plus cross-view border and fold assessment.
        5: ["d7c0aaf000b9c9cce8864b214d083777bbbf7415172203e934394c8307c55555"],
    },
    // Graded slabs: label read.
    listing_slab_label_v3: {
        1: ["e36ba52d0f4a9f70557a6158f4fe925983f046302dbe8bbdfd581e31a34f798f"],
    },
    // The in-person grader: a user's own photos of their own card (server/grading/photo-grade.ts).
    user_photo_grade_v1: {
        1: ["0d99755926a76d9c5630593c79eb1bf843cae3c91d6741f08b5a2decd807500b"],
    },
    // A finer wear scale: "trace" separates barely visible flaws from light wear.
    user_photo_grade_v3: {
        1: ["34bd9235c8acf9cceb6b4457f278742f3f0ef969048030c325175c647ddedb67"],
        // Marks are traced across photos first; reflections and marks on plastic are not wear.
        2: ["0b690f22fd75baf5925f199f4677819567f51bce72c993609746e5d6b6389f2a"],
    },
    // The Grade page's own copy of the grader above, which also says what the card is in and where it sits in the photos.
    user_photo_grade_page_v1: {
        1: ["d3c7b93d37c5341160f0975536ec7623cc0d2b2aaa9f40cb06cfafbb6e42625c"],
    },
    // Front, back and up to ten close-ups, with a numbered photo to retake.
    user_photo_grade_v2: {
        1: ["dc581168532d5e38d4366026172af2a3dd1385ba85cfa8a2119d830856035374"],
        2: ["30f559c5cd8360f31b1f89b62b8c52403fe0f470bfa27ce6c73aaca43b52e152"],
        3: ["347ac21699ef364c4a35eb530f19ea77396d6a49f60b800613914f3b623fd050"],
        4: ["312baac751c1075a8009c629c3ac84a6fe8994c7e7a4eb1f2b521ffb7250bea8"],
        // Every answer cites the front and the back, within the lengths the server accepts.
        5: ["001edf4b9360466e22a657a2d7e6cc45baf480927af67fc0861024d1254ae5a1"],
    },
};

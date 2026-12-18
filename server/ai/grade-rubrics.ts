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
        1: ["7613b23bd7d79888ff2656a3df7e0a9da0458a8e94384d904b980c036155f09f"],
    },
    // Stage 2: full identity and condition assessment (also the finalist second look).
    listing_full_assessment_v2: {
        1: ["038af804b434b5d54c98a845c9b2a228a6c86bddda6f5e821bfca65dea8e3c95"],
    },
    // Graded slabs: label read.
    listing_slab_label_v3: {
        1: ["e36ba52d0f4a9f70557a6158f4fe925983f046302dbe8bbdfd581e31a34f798f"],
    },
    // The in-person grader: a user's own photos of their own card (server/grading/photo-grade.ts).
    user_photo_grade_v1: {
        1: ["0d99755926a76d9c5630593c79eb1bf843cae3c91d6741f08b5a2decd807500b"],
    },
    // Front, back and up to ten close-ups, with a numbered photo to retake.
    user_photo_grade_v2: {
        1: ["dc581168532d5e38d4366026172af2a3dd1385ba85cfa8a2119d830856035374"],
    },
};

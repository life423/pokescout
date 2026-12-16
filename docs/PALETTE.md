# Pokescout palette

The user's purple and lavender identity remains the primary visual language. The values below are defined in `client/src/styles/tokens.css`; components should use those tokens instead of adding one-off colors.

| Role | Color | Token and use |
| --- | --- | --- |
| Primary purple | `#7C3AED` | `--accent-strong`: retained brand and app-action color; the current Find a card search action uses semantic green |
| Lavender | `#A78BFA` | `--accent`: focus rings, selected states, restrained highlights |
| Green | `#22C55E` | `--success`, `--tone-buy`: search/buy actions and supported recommendations |
| Amber | `#F59E0B` | `--warning`: review, uncertain matches and changed or stopped searches |
| Red | `#EF4444` | `--danger`: actual errors and invalid fields |
| Slate | `#94A3B8` | `--grade`: neutral grading information |
| Background | `#0F1017` | `--bg` |
| Surface | `#171923` | `--surface` |
| Border | `#353344` | `--border`: grouping; controls use the existing stronger `--border-control` |
| Main text | `#F3F0FA` | `--text` |
| Muted text | `#B6B2C7` | `--text-muted` |

Purple actions use white `--on-accent` text. Green filled actions use dark `--on-success` text (`#10281F`), since white text on this green does not meet normal-text contrast. Error copy uses the existing lighter `--pass-text` (`#FCA5A5`) on dark surfaces; red itself marks the border. Lavender links use `--action-text` (`#C4B5FD`). Semantic surface tints are derived with `color-mix` from the same palette.

The Pokescout icon uses a teal ring and lavender center. The wordmark and search headline share a teal, green, violet and light lavender gradient. Both use solid text in forced-color mode. Search filter pills keep a subtle multicolor rim at rest and a brighter violet, green and teal highlight on interaction. Lavender marks keyboard focus, selected controls, running analysis and secondary links; it does not compete with the green buying/search action. AI condition and estimated-grade information remains neutral/slate, including a high estimated grade. Grade color must not imply a profitable purchase or certification.

For graded results, reserve the green star, **Best deal** badge and green price for the first pick. Keep the second and third labels neutral and identify ties in words. Use **Best deal so far** while the comparison is incomplete. The price includes quoted shipping before tax.

Every status also has visible text. A green Best overall deal or Good deal label reflects the final comparison of supported quality and current item-plus-shipping cost within the reviewed sample. It does not mean lowest price, authentication, below-market value or guaranteed profit. Stopping a search is a neutral review state, not an error. The search button switches to the lavender running treatment while work is pending; error and warning colors retain their distinct meanings.

The three automatic stages share one progress hierarchy: confirm identity, assess condition, then choose deals. Do not add a competing Deep dive button or a separate color-coded workflow. Keep **Ask about this card** as a secondary disclosure inside the listing; chat and evidence links use the existing lavender action treatment.

An incorrect seller field resolved by clear photo evidence is a correction, not a persistent amber failure. Show the supported card identity first and retain the original claim in expanded evidence. Amber remains appropriate for unresolved or genuinely conflicting evidence. Stronger automatic identity analysis belongs to the same running progress state; it does not need another button or accent color.

## Price range controls

Min ($) and Max ($) stay visible beneath the card details and remain optional. The range includes item price and quoted shipping before tax, with inclusive endpoints. A blank endpoint has no limit. Unknown shipping cannot establish that a listing fits the range.

Budget values persist when changing the card name, selecting an example, choosing another catalog match and reviewing AI-interpreted details. Explicit manual fields remain overrides. Invalid reversed ranges are identified next to the fields and blocked before starting a request. Mobile inputs use decimal keyboards and keep the existing visible focus, 46px controls and reduced-motion support.

The card search retains the existing layout and brand. Broad palette or auction-tool redesign is outside this change. Rendered phone, tablet and desktop checks should accompany UI changes; a build alone does not establish layout or accessibility quality.

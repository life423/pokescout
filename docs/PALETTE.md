# Pokémon Flipper palette

The user's purple and lavender identity remains the primary visual language. The values below are defined in `client/src/styles/tokens.css`; components should use those tokens instead of adding one-off colors.

| Role | Color | Token and use |
| --- | --- | --- |
| Primary purple | `#7C3AED` | `--accent-strong`: search and other primary app actions |
| Lavender | `#A78BFA` | `--accent`: focus rings, selected states, restrained highlights |
| Green | `#22C55E` | `--success`: supported positive results, the lowest checked total and its eBay link |
| Amber | `#F59E0B` | `--warning`: review, uncertain matches and changed or stopped searches |
| Red | `#EF4444` | `--danger`: actual errors and invalid fields |
| Slate | `#94A3B8` | `--grade`: neutral grading information |
| Background | `#0F1017` | `--bg` |
| Surface | `#171923` | `--surface` |
| Border | `#353344` | `--border`: grouping; controls use the existing stronger `--border-control` |
| Main text | `#F3F0FA` | `--text` |
| Muted text | `#B6B2C7` | `--text-muted` |

Purple actions use white `--on-accent` text. Green filled actions use dark `--on-success` text (`#10281F`), since white text on this green does not meet normal-text contrast. Error copy uses the existing lighter `--pass-text` (`#FCA5A5`) on dark surfaces; red itself marks the border. Lavender links use `--action-text` (`#C4B5FD`). Semantic surface tints are derived with `color-mix` from the same palette.

Every status also has visible text. A green checked match means the lowest current item-plus-shipping total among the checked comparable listings; it is not an authentication, value or profit guarantee. Stopping a search is a neutral review state, not an error.

## Price range controls

Min ($) and Max ($) stay visible beneath the card details and remain optional. The range includes item price and quoted shipping before tax, with inclusive endpoints. A blank endpoint has no limit. Unknown shipping cannot establish that a listing fits the range.

Budget values persist when changing the card name, selecting an example, choosing another catalog match and reviewing AI-interpreted details. Explicit manual fields remain overrides. Invalid reversed ranges are identified next to the fields and blocked before starting a request. Mobile inputs use decimal keyboards and keep the existing visible focus, 46px controls and reduced-motion support.

The card search retains the existing layout and brand. Broad palette or auction-tool redesign is outside this change. Rendered phone, tablet and desktop checks should accompany UI changes; a build alone does not establish layout or accessibility quality.

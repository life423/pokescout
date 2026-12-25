# Peel the corner: a phone menu for Pokescout

Open `index.html` in Chrome. Press F12, turn on the phone view, and pick a phone about 390 wide.
Everything is in that one file: no build, no libraries, no connection needed. The cards are made up.

- `peel-closed.png`, `peel-open.png`: the two states
- `peel-moving.gif`: how it moves
- `index.html`: the working version

## What was decided
1. The page starts completely flat. The only sign of the menu is a plain three-line button in the top right. No folded corner, no word "Menu" on screen, and nothing moves by itself.
2. Tapping it folds the page back from that corner. The links appear near the finger. The same spot, now an X, closes it.
3. It has two resting states only: closed, or fully open with every link in view. It never stops partway, and it doesn't follow the thumb.
4. The open menu is big: large words, large icons, room between them.
5. Every link must fit on a small phone (320 x 568), sideways, and with text at twice the size.
6. The fold should bend like a real card, not a flat triangle. This version is still too flat.

## What must keep working
- Android's Back button, Escape and a tap on the page all close it.
- Keyboard and screen readers: the button says "Menu" or "Close menu" and whether it is open. Links can't be reached while it is closed.
- With "reduce motion" on, it appears without the fold.
- Words sit on the dark layer underneath, never on the foil.
- Smooth on a mid-range phone: no blur filters on moving parts.

## Where ideas would help most
- How will people know the plain button is worth tapping, without adding a word or a movement?
- How can the bend look like a stiff, glossy trading card?
- What should the back of the page look like: foil, a card back, or something calmer?
- What makes this unmistakably Pokescout's, and still obvious to someone who has never seen it?

## Where to work
Write only inside the `antigravity` folder next to this file. Copy `index.html` there and change the copy.
Please don't change the files here or anything in the Pokescout repository. Nothing goes into the app until Andrew picks a final version.

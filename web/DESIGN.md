# Lamp: design

A chat that answers from the Bible and the user's books. Built from real references, not invented:

- **YouVersion Bible reader** (bible.com, measured): Scripture in Source Serif 4, 20px on 36px; interface in a plain grotesk.
- **Perplexity** (awesome-design-md analysis): near-white canvas, teal-navy ink instead of black, graphite for the one committed action, teal only in small doses.
- **Kombai gallery, "AI chat reasoning response"**: answer as plain text, question in a tinted bubble on the right, a quiet "Worked for 12s" line, sources as small inline chips.
- **Kombai gallery, Skervald** (live preview, measured): white composer, 28px radius, 1px ink hairline at 10%, layered soft shadow, tools row inside.

- **ChatGPT's sidebar** (measured live): icon + label rows at 36px, 8px radius, 14px text; the sidebar one step darker than the page. Lamp's rail: New chat and Search chats on top, chats grouped by day, a "Save your chats" card with Google's button for guests, an avatar + name + questions-left row for members. On phones it is a drawer behind a menu button.

## The one rule
Quoted sources (verses, book excerpts) are set in **Source Serif 4**. Everything Lamp writes, and every control, is set in **Hanken Grotesk**. The reader can always tell God's word and the books from the AI's words.

## Tokens
| Role | Light | Dark |
|---|---|---|
| canvas | #f6f7f6 | #111516 |
| surface | #ffffff | #181d1f |
| ink | #142227 | #e4eaeb |
| ink-2 (secondary) | #3f5056 | #b3c0c3 |
| ink-3 (captions, placeholder, AA on canvas) | #5f6f75 | #8a999e |
| hairline | ink at 10% | ink at 10% |
| tint (chips, starters) | ink at 5% | ink at 7% |
| bubble | #e6eef0 | #22302f |
| accent (citations only) | #0b5f68 | #7cc8cd |
| primary (send) | #1d2a2f | #e4eaeb |

## Type
Answer 17/28, bubble 16/24, heading 28/36 at 500, labels 13/20 at 600, captions 12/16. Scripture 18/32, book excerpts 16/28. Sentence case everywhere, no uppercase labels, no em or en dashes in interface copy.

## Shape
Chips 6px; icon buttons 10px; cards 16px; bubbles 18px; composer 24px; send button and starter questions fully round.

## States
- At the daily limit, a card above the composer says why and when questions come back; guests also see Google's sign-in button there. The composer stays: a message asking for help is answered at any limit, so the page never hides the way to send one.
- Deleting a chat asks first, in a dialog shaped like Perplexity's sign-in card.

## Don't
No glow, no gradients, no serif in controls, no second accent, no decorative dots, no dead controls.

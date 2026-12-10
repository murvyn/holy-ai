# One profile per person: design

## Why

Every answer, guide and lesson should be written for this person: what they've read, what they've
asked before, what's going on in their life. Like ChatGPT's and Claude's memory. Today each feature
sees only a slice (audit, 2026-12-10):

| Feature | Reading | Journal | Past questions | Other chats | About you |
|---|---|---|---|---|---|
| App guide | last 10 chapters | if allowed | no | no | no |
| App Ask | chapter names | no | not saved | no | no |
| App topic lessons | yes | if allowed | no | no | no |
| Lamp chat | no | no | this chat, last 6 | no | browser only |

Lamp and the app share one account (`LampSession.userId` → `User`), so one profile can serve both.

## What the profile holds

- **About you**: what the person writes about themselves (≤500 characters). Moves from Lamp's
  browser storage to the server.
- **Memories**: short facts the AI saves from Lamp chats and app Ask questions ("new believer",
  "praying for a job", "asked about forgiveness twice"). ≤50 per person, each ≤160 characters.
  This list is for the person to see and delete; the model never gets it whole.
- **Profile card**: one summary of the memories, ≤400 characters (about 100 tokens), rewritten
  with them. This is what the model gets.
- **Recent questions**: the last 3 across Lamp and Ask, each cut to 120 characters.
- **Recent reading**: the last 10 chapters (exists).
- **Journal**: the last 5 notes (exists), cut to 300 characters each, for guides and lessons only.

## Kept small on purpose

Every call pays for what the profile adds, so it has a budget: **at most about 350 tokens** (About you
≤500 characters, card ≤400, 3 questions ≤120 each, chapter names). Sending the whole list and full
journal notes would be about 4,500 tokens a call. Journal excerpts (≤1,500 characters) go only to
guides and lessons, which are made once per chapter per person.

## The switch

One switch, **"Remember me"**, replaces "Let the guide read my notes" and keeps its stored column
(`User.claudeReadsNotes`). With it on: memories are saved and used, questions are kept, journal notes
are read. With it off: none of those is saved or sent. About you (typed for this purpose) and recent
reading (chapter names only, used today without a switch) are always used.

*My call:* new accounts start with it **on**; existing accounts keep what they chose, so nobody who
said no has their journal read. The apps' existing `notes/consent` endpoints keep working as this
switch.

## Where it's used

- Lamp chat, the app's Ask (via Holy AI and its fallback), guides, topic plans and lessons.
- Not study notes (word-by-word reference, the same for everyone and cheapest shared).
- Notes "write" already builds on the personal guide; "improve" already reads the person's writing.

## How memories are made

After a Lamp question or an Ask question, when the switch is on **and the question is about the
person** (it says I, me, my, I'm, I've…), a light model call reads the card, the memory list and the
new question (not the answer: facts about the person are in what they ask), and returns up to 3
memories to add, any to drop (outdated or duplicate), and the rewritten card. Most questions ("What
does John 3:16 mean?") skip the call. It runs after the reply is sent and never delays or fails it. Nothing is saved from a
crisis exchange. Rules for the model: only lasting facts about this person; no details about other
people; no health, crisis or abuse details beyond "going through a hard time".

*My call:* journal entries don't make memories in this version; the last 5 notes are already read
directly.

## The person stays in control

Lamp Settings gets a **Memory** section: the switch, the list of memories with a delete button on
each, and "Forget everything". Export includes memories. Deleting the account deletes them.
App (iOS/Android) screens for the list are a follow-up; their switch already works.

## How the AI is told

Each prompt gets one block, "About this person", with About you, the card and recent questions, and
these rules: use it to pick emphasis, examples and questions; never recite it or say "I remember";
never let it override the grounding rules; never invent a fact that isn't there.

## Approaches considered

1. **Profile on Quiet Time's server, passed to each call** (chosen): one store, the person's data
   stays in one place, Holy AI stays stateless.
2. Memory inside Holy AI: would need its own database and accounts; Holy AI has neither.
3. Send whole chat histories instead of memories: costs grow with every chat and the model drowns
   in old text.

## Not in this version

App screens for the memory list; memories from journal entries; letting the person add a memory
by hand (they can write it in About you).

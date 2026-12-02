# Agent guide

This folder is a rig collection: several rigs that belong together — cut from
one group painting, sharing outfits, a pose and a lineup. Read this page before
you touch anything. What a person decided is in `collection.json` and in each
member's `members/<name>/project.json`, and nowhere else.

## Start here

1. Read `collection.json` first. Its `interview` holds the answers given once
   for every member; `members[]` lists the members; `versions[]` holds each
   collection version with the member builds it pins.
2. A member is an ordinary project under `members/<name>/`, with its own
   `AGENTS.md`. Work on one member from inside its folder.
3. The layout, the inherited answers and the pins are explained in
   {{COLLECTIONS_LINK}}.

## The order, and what you may not do

`interview` → `plan-approved` → `reference` (one member goes first and sets the
direction) → `members` (the rest, in parallel; hold owner conversations one
member at a time) → `post-interview` → `post` → `direction-review` → `accepted`.
Any stage can become `paused`.

- No stage waits on a recorded approval gate: tell the owner each stage's plan
  once in chat and move on; record any owner words verbatim with attribution.
- A member's answer that the collection gave is inherited, not copied. Never
  copy a collection answer into a member; an override names what it overrides
  and why, in the user's words.
- Composition (lineup, overlaps, collection takes) belongs here, never in a
  member.
- A collection output is made from pinned member builds. Make it, then record
  it: `rig-create collection pin`. Before showing one, run
  `rig-create collection --check`: a member rebuilt since the pins is refused
  by name, and its output is stale.
- Derive before asking: take every answer the record already gives (earlier
  answers, an intake note, a reviewer's past verdicts), recorded as
  {{DERIVED_LINK}}, and ask only what is left, in one short message. This holds
  for the collection interview and for each member's.
- A group painting smaller than the members need is upscaled before it goes
  into `inputs/`.
- The rest of what to do before asking, planning or showing (the crux bar, no
  unnamed motion, re-run the split first, overlaps, pairs, looking before the
  user does) is in each member's `AGENTS.md` and applies to the member's work
  unchanged.

## Where things go

| Path | Lifetime | In git |
| --- | --- | --- |
| `collection.json`, `shared/` | forever | yes |
| `members/<name>/` | as in a project | as in a project |
| `inputs/` | forever, never edited: the group painting, shared references | yes |
| `evidence/v<N>/` | forever: what a collection verdict rested on | yes |
| `derived/` | until regenerated | no |
| `outputs/v<N>/` | until discarded; frozen when pinned | no |
| `scratch/` | none; deleting it must lose nothing | no |

## What to read, and why

Read in this order, for the collection and in each member, each before the step
it names:

{{READ_FIRST}}

These are installed here at the versions `package.json` pins, once for every
member:

{{PACKAGE_DOCS}}

How a collection and its members are organised is documented in rig-c/create:

{{CREATE_DOCS}}

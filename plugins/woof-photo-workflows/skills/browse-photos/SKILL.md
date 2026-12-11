---
name: browse-photos
description: Search a photo library and show the matching photos and videos in the Woof gallery. Use this whenever someone asks to see, show, find, browse, look at or pull up photos or videos; when they describe photos by date, place, trip, camera, lens, person, tag, rating or file type; when they ask how many photos match something; and when they ask to open or reopen the gallery. Read-only: nothing is moved or rewritten. For sorting, tagging or captioning, use the sort-enrich-photos skills.
---

# Showing photos in the gallery

The person wants to *see* their photos. The answer is the gallery, not a list:
a description of fifty file names is no substitute for fifty thumbnails they
recognise in a second.

Searching and displaying are separate operations. `search_photos` only
prepares a result; nothing appears until `browse_gallery` is called with it.
**Always end with `browse_gallery`.** Never stop at search results, and never
list photos as text instead.

Read-only: nothing here moves or rewrites a file. To sort, tag or caption, use
`sort-enrich-photos-interactive-clusters` or `sort-enrich-photos-strava`.

## 1. Pick the library

`list_libraries`.

- One library: use it.
- Several: use the one the person named. If they didn't, ask which one; don't
  guess.
- None: say that a photos folder has to be registered first
  (`register_library`, then `index_library`), and stop.

## 2. Learn the fields before filtering

`list_search_fields` for that library gives the field names and the format each
filter expects. The filter syntax itself is in the `search_photos` description;
follow it rather than guessing.

Map the request onto **values the library actually uses**. `get_summary` with
no filter returns the tag facets, cameras and date range: use the existing
spelling (`Holiday`, not `Holidays`), and the hierarchy when tags have one —
"Savoie" may be `Places|France|Savoie`, and searching an ancestor tag finds
everything below it.

Dates: when the exact range is known (an outing's start and end), give full
timestamps on both bounds; otherwise year or month strings (`"2026-07"`).

## 3. Size it when unsure

When the mapping is a guess, `get_summary` with the same filters tells how many
match before anything is shown.

- **Nothing matches:** loosen — a wider date range, the ancestor tag, a
  full-text search instead of a tag — and say what you changed. Don't open an
  empty gallery. If still nothing, say so plainly.
- **The whole library is empty** (no filter, zero items): it was probably never
  indexed, or not since the folder was filled. Offer `index_library`; don't
  start it unasked.
- **A count question** ("how many photos from 2024?"): `mediaCount` is the
  answer. Give it, then show them as below.

## 4. Search

`search_photos`, one call per distinct query. A request that joins different
things ("the Nikon shots, and anything tagged Alps") can be a single `any`
group or two calls: the gallery merges results and drops duplicates, so two
calls are fine.

## 5. Show

`browse_gallery` with **every** `session_id` from step 4, and a short
`query_summary` in the person's own words: "Alps, July 2026", not the filter
expression.

## 6. Reply

One or two lines: what was searched, in plain words; how many matched; and any
loosening from step 3. The gallery shows the photos — don't describe them.

## Follow-ups

"Only the ones with GPS", "add August", "now the videos": search again with the
new filters and open a new gallery. Don't speak of the previous gallery as if
it had changed.

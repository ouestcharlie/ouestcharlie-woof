---
name: browse-photos
description: Search a photo library and show the matching photos and videos in the Woof gallery. Use this whenever someone asks to see, show, find, browse, look at or pull up photos or videos; when they describe photos by date, place, trip, camera, lens, person, tag, rating or file type; when they ask how many photos match something; and when they ask to open or reopen the gallery. Read-only: nothing is moved or rewritten. For sorting, tagging or captioning, use the sort-enrich-photos skills.
---

# Showing photos in the gallery

Aim for three calls: library → `search_photos` → `browse_gallery`.
Make no other call unless a step below asks for it. Always end with
`browse_gallery`. Never list photos as text instead.

1. **Library.** Pick the first call by how sure you are of the search terms:
   - **Clear request** (dates, camera, lens, rating, photo or video): call
     `list_libraries`.
   - **Unsure of the terms** (a place, person, event or theme that must match
     the library's own tags, possibly in another language): call
     `get_summary` with no arguments. It returns each library's name with
     its tag facets and date range, so one call both picks the library and
     gives the exact tag spelling.

   If there is one library, use it. If there are several, use the one the
   person named, or ask. If there are none, say a folder must be registered
   first (`register_library` then `index_library`), and stop.
2. **Search.** Call `search_photos`. Use the fields below and the tags you
   saw in step 1. Don't call `list_search_fields`. Make one call per distinct
   query, and send them in parallel.
3. **Show.** Call `browse_gallery` with every `session_id` you got, and a
   short `query_summary` in the person's words, such as "Alps, July 2026".
4. **Reply** in one line: what you searched and `totalCount`. Mention any
   loosening you did. Don't describe the photos.

## Fields

| Need | Filter |
|---|---|
| Date | `{"dateTaken": {"min": "2024-07", "max": "2024-08"}}`. Use a year, month, day or full timestamp. |
| Tag, place, person, trip | `{"tags": ["Alps"]}`. Matching ignores case, a bare name matches at any depth, and the list is ANDed. |
| Camera | `make`, `model` (substring match) |
| Lens | `lensModel` (substring match) |
| Rating | `{"rating": {"min": 4}}` |
| Photos or videos | `{"mediaType": "video"}` or `"photo"` |
| Folder | `directory` (substring match) |
| Resolution, length | `width`, `height`, `durationSeconds` as `{min, max}` ranges |
| Exposure | `isoSpeed`, `aperture`, `focalLength`, `focalLength35mm`, `exposureTime` as ranges |
| Caption words | `full_text_filter: {"query": "canyon", "columns": ["description"]}` |

Combine fields with `{"all": [...]}` or `{"any": [...]}`. Call
`list_search_fields` only when you need the GPS box format or a field that is
not in this table.

## Zero results

If `totalCount` is 0, retry once with a looser search. For example, widen the
date range, move a tag word into `full_text_filter`, or drop one condition. If you
haven't seen the tag facets yet, call `get_summary` first to check how the
library spells its tags. Say what you changed. Don't open an empty gallery. If there
are still no matches, say so. If the whole library returns nothing even with
no filter, it is probably not indexed: offer `index_library`, but don't start
it.

## Follow-ups

For requests such as "only the videos" or "add August", run a new search and
open a new gallery. Keep the library you already chose and don't call
`list_libraries` again.

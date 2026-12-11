---
name: sort-enrich-photos-interactive-clusters
description: Sort a camera roll into per-event folders by grouping photos into day clusters, asking the person to identify each one, and writing a description and tags into their XMP sidecars. Use this whenever someone wants to tidy, sort, file, organise or clean up a folder of photos or videos; whenever they mention a camera roll, import folder, staging folder or unsorted photos; whenever they want media moved into year or date folders; whenever they want to bulk-tag or caption a folder; whenever they ask which photos are still unsorted; and whenever they say "process this folder" about a pile of photos. Also use it for photos that no activity log can explain — family, home, holidays.
---

# Sorting a camera roll by day clusters

A classification problem, not a file-moving one. Moving files is trivial;
deciding where each photo belongs is the hard part, and the person you're
working with is the only one who knows what a given Tuesday was.

Do all the mechanical work and bring them in only where their knowledge is
required. Their attention is the scarce resource — spend it on the biggest
groups first.

Files move and metadata is rewritten in place, so: **show the plan, get
approval, execute.**

For photos an activity log can match automatically, use
`sort-enrich-photos-strava`. To only look at photos, use `browse-photos`.

## Conventions come from the library

No settings file. Tunable knobs and per-run decisions live in
`scripts/sort_photos.py` — read it before filling it in.
If the skill folder is read-only, copy the whole `scripts/` folder and work
there: the scripts share `media_ext.py` (the media extensions) and fail without it.

Everything else comes from looking at the library:

- **Copy the folder layout already in use.** Don't assume a shape — it might be
  `<year>/<date>_<place>/`, `Events/<name>/`, or a flat pile. The script takes a
  literal relative path of any depth, so any layout works. Sample a few places;
  conventions drift over years.
- **Read the tag facets** before inventing a tag, to avoid `Holidays` next to an
  established `Holiday`.

**Tags can be hierarchical**: levels separated by `|`, e.g. `Places|Canada|Ontario`
or `Activities|Hiking` — the darktable and Lightroom convention. A search for
`Places|Canada` finds everything below it, and a search for `Ontario` finds it at
any level. Matching ignores case, and the scripts never add a tag the sidecar
already has in another case: they keep the existing spelling. Facet keys are paths, ancestors included, so the facets show which
hierarchy the library already uses. Put a new tag under an existing root rather
than starting a parallel tree; keep hierarchies short and stable, and don't
invent deep trees nobody asked for. A flat tag is fine when the library has no
hierarchy for it.

**Nothing to copy** — empty library, first sort — means proposing two or three
concrete shapes with examples and confirming once. It's the hardest decision to
undo: a thousand files under a disliked scheme is a thousand files to move again.

**Near-duplicate tags** accumulate: `Oliv` beside `Olivier`, an accented and
unaccented spelling. The tell is a pair differing by accent or prefix with
lopsided counts (case differences are already merged in search and facets) — the rare one is usually the mistake. Ask which is canonical,
then *retag the smaller set* (see Renaming a tag) rather than remembering an alias. A correction in a
config file must be re-read forever; one applied to the photos is simply true.

## 1. Index and size up

Index the staging partition, get a count and date range, and **also list the
folder directly** — the index and filesystem disagree in informative ways.

**Indexing is asynchronous.** The tool returns immediately; Woof posts
*"Indexing complete."* into the conversation. Say you're waiting and stop.
Polling can read a half-built index, whose counts look real and are wrong.

**Scoping is not recursive.** A partition is one folder, not its children.
List every folder you touched plus the source, so departed files are dropped
from it. A scope matching nothing looks exactly like a successful run.

Count and report rather than skip silently: files with **no sidecar** (metadata
goes nowhere), **unparseable names**, and **cloud placeholders** — a dehydrated
file has real size and magic bytes but no local content, so the indexer skips it.

**Sidecar naming is fixed**, so don't ask: `photo.jpg.xmp` is current and what
you write; `photo.xmp` is legacy and still read. Current first, legacy as
fallback — both scripts do this. Anything globbing one form sees half the files.

## 2. Group by day, densest first

Present the days with the most photos first. **This ordering is the method** —
a handful of dates usually accounts for most of the backlog, so identifying
three groups can file half the folder. Date order instead spends their attention
on stray singles while the big groups wait.

## 3. Show each cluster before asking

Open it in the gallery — searching and displaying are separate operations, so
make sure you've actually rendered it before referring to it.

People recognise their own photos in seconds. If they can't, that's informative:
the group probably doesn't deserve its own folder.

Two things help when a cluster isn't obvious:

- **GPS** from the sidecar. A centroid plus spread says whether it's one place
  or a day out and about. Many phone photos have none — say so rather than
  inventing a location.
- **Neighbouring dates.** Three consecutive days often means one trip. Ask
  *before* naming them separately; getting it wrong means redoing the name.

Ask for folder name, tags and description together — one exchange per cluster.

**Check whether the folder already exists**, searching loosely enough to catch
older spellings. **Mark derived names as guesses**: an invented name nobody
corrects because they didn't realise you made it up is worse than a question.

## 4. Rules for the common case, overrides for the rest

Real days aren't tidy. Express a mostly-one-thing day as a bucket plus an
exception rather than listing files:

> Put 12 and 13 July in the holiday folder, except the trail run.

`scripts/sort_photos.py` applies `OUTINGS`, then `MANUAL_GROUPS` (whole-day
buckets), then `FILE_OVERRIDES`. That precedence is what makes the above work
without enumerating anything.

**Resist adding configuration for a one-off.** An override visible in a plan is
clearer than a rule they'll have forgotten in a year.

## 5. Dry-run, execute, verify

Leave `DRY_RUN = True`, run, and check three things with them: **file counts per
folder** (far off means a cluster wasn't what they thought), **anything left
over**, and **files with no sidecar** — they'll move but stay uncaptioned.

Then flip `DRY_RUN = False` and run `scripts/verify_sort.py`: counts, XML
validity, orphans, legacy-named sidecars. A sidecar with no EXIF has a
self-closing `<rdf:Description/>`; naive insertion writes nothing while the move
still reports success.

Then refresh the index so search sees the new folders, descriptions and tags:
run `index_library` with `partition_scope` set to the source and destination
folders, and no force flag. An incremental run indexes the moved photos and
re-reads every sidecar whose modification time changed, which covers everything
the scripts wrote. It does not rebuild thumbnails.

**Stopping early is a legitimate outcome.** Filing the five biggest clusters and
leaving forty strays is a good result; those forty were never going to be found
by browsing anyway. Offer to stop rather than grinding to completion.

## Tagging folders already filed

Use `scripts/tag_files.py` — no moves, sidecars edited in place.

**Merge, never replace.** Add only what's missing to the existing `rdf:Bag`;
never write a second `lr:hierarchicalSubject` or `dc:subject`, or drop what's
there. The script also adds `lr:hierarchicalSubject` to sidecars that only had
`dc:subject`, carrying their existing tags over, so darktable still sees them.

**Be idempotent.** Skip files already carrying everything requested, so a second
run is a no-op and an interrupted run can be repeated. Verify by running twice
and confirming zero changes — the cheapest check there is.

**Refresh the index afterwards.** Run `index_library` with `partition_scope`
set to the tagged folders, no force flag: the incremental run re-reads exactly
the sidecars the script rewrote, so the new tags are searchable right away.

**Confirm scope before bulk operations.** "Tag all the holiday folders" can mean
four folders or forty. Enumerate, show the count, offer the narrower and wider
readings before touching a thousand files.

## Renaming a tag

Use `scripts/retag_files.py` to merge a near-duplicate into the canonical tag,
move a flat tag under an existing hierarchy, or fix a spelling. No moves; each
sidecar is edited in place.

```
python scripts/retag_files.py --lib <library> \
    --old-tag BackcountrySki --new-tag 'Sport|Ski|Backcountry' \
    [--folder 2024 --folder 2025/2025-02_Alps]
```

- **Dry run first**, then add `--go`. The live run backs up every sidecar it
  changes into `_sorting/xmp_backup_retagging_<stamp>.tar.gz`.
- **Scope**: without `--folder`, the whole library. Each `--folder` is relative
  to the library and includes its subfolders. Confirm the scope as for any bulk
  operation: show the dry-run count before `--go`.
- **One exact path per run.** `--old-tag Places|France` doesn't touch
  `Places|France|Paris`; renaming a branch means one run per path under it.
  Matching ignores case and spaces around `|`.
- The old path's levels leave `dc:subject` unless another path still uses them,
  the new path takes the spelling the sidecar already has, and a sidecar with
  only `dc:subject` gets `lr:hierarchicalSubject` too.
- A second run reports zero to change.

Then run `index_library` incrementally, with no force flag. Scoping isn't
recursive, so list every changed folder, or omit `partition_scope`: unchanged
sidecars are skipped at the cost of a directory listing.

## What gets written

```xml
<dc:description xmlns:dc="http://purl.org/dc/elements/1.1/">
  <rdf:Alt><rdf:li xml:lang="x-default">…</rdf:li></rdf:Alt>
</dc:description>
<lr:hierarchicalSubject xmlns:lr="http://ns.adobe.com/lightroom/1.0/">
  <rdf:Bag><rdf:li>Family</rdf:li><rdf:li>Places|Canada|Ontario</rdf:li></rdf:Bag>
</lr:hierarchicalSubject>
<dc:subject xmlns:dc="http://purl.org/dc/elements/1.1/">
  <rdf:Bag><rdf:li>Family</rdf:li><rdf:li>Places</rdf:li><rdf:li>Canada</rdf:li>
    <rdf:li>Ontario</rdf:li></rdf:Bag>
</dc:subject>
```

Tags are written the way darktable writes them, by the scripts: each tag path in
`lr:hierarchicalSubject` (flat tags too), every level of every path in
`dc:subject`. darktable reads only `lr:hierarchicalSubject` once it exists, so
never edit `dc:subject` alone.

- **Tags** reuse what the library already has; descriptions are whatever the
  person says, with no template to apply.
- **Keep accents.** Files are UTF-8.
- The exif prefix varies (`ext0`, `ext1`, `exif`) — detect it from the namespace
  URI.
- **Never overwrite an existing description.** Skip and report.

## Snapshot before anything destructive

`index_library` with `force_extract_exif=True` regenerates sidecars from the
media files and can discard descriptions and tags (`dc:` and
`lr:hierarchicalSubject`) silently while reporting success. A plain incremental
run or `force_full_index=True` only reads sidecars; the one exception is a
deleted sidecar, which is re-created without its metadata.

Another tool can also drop them: darktable rewrites the sidecar at every sync,
and if it never imported the description and tags, it writes the sidecar
without them. The next incremental index follows the sidecar, so they vanish
from search too. Restore from the snapshot if that happens. Take the snapshot
before any `force_extract_exif` run or before opening the folders in darktable.

```
python scripts/snapshot_sidecars.py --lib <library> snapshot
```

To recover: `diff` to see what was lost, then `restore`, which reinserts the
description and tag blocks into the *current* sidecars rather than overwriting files.
A plain incremental `index_library` afterwards makes the restored metadata
searchable again.

**Distinguish lost from never written.** Files with no sidecar at the time never
received anything — no backup will restore it.

## Reporting

Folder, file count, sidecar count — then what needs attention: metadata that
couldn't be written, files left behind, names you invented, duplicates now
separated from their originals. Surprises at the top.

If something changed on disk that you didn't do, say so plainly and stop.

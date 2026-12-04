# Want List: set picker + card selection (design)

**Intent:** When searching the homepage Want List by year/brand, see which sets match and choose which sets/cards are included in the view. View-only — nothing is saved; hit matching and counts elsewhere are unchanged.

**Goals**
- Set chips (checkbox + want count) between search box and results, listing only sets with want cards matching the search (all sets when search is empty). All checked by default; "All" / "None" links.
- Unchecked set → its cards removed from results.
- Per-card checkbox (new first column). Unchecked card stays in place, greyed, re-checkable.
- Group header checkbox toggles all cards in that year/brand group; header shows "N of M selected"; top count shows selected cards only.
- Selection resets each time the modal opens (component state only).

**Non-goals:** persisting selections; changing WantListHitsFeed matching, homepage counts, or PDF export.

**Approaches:** (picked) inline chips + dimmed rows. Rejected: hiding unchecked cards (no way back); separate set-picking step (extra click).

**Left to builder:** styling, using existing chip/btn classes.

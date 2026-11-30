# UI refresh — design analysis

Source: `~/Documents/saharanuidesign/` (not Downloads) — five single-page PDFs,
each a 1728pt-wide desktop frame: `Home2`, `SinglePost`, `SingleCategoryPage`,
`Contact`, `Privacy`.

Rendering them needs no install: macOS PDFKit via a small Swift script. poppler,
ImageMagick and ghostscript are all absent on this machine, and Quick Look caps
the long edge at 1400px (≈482px wide here), which is useless for pixel work.

```swift
// swift renderpdf.swift <in.pdf> <out.png> <scale> <sliceIndex> <sliceCount>
// Slicing matters: Home2 is 1728x5017, unreadable as one strip.
```

## This is a redesign, not a refresh

Almost nothing carries over from the current build.

| | Current (built from the Elementor original) | New design |
|---|---|---|
| Background | cream `#FDF7EE` | **white** |
| Header | logo left, nav right, no rules | **no logo**; nav left with vertical dividers between items, rules above and below, black Subscribe button right |
| Hero | overlay caption bottom-left | same, plus black "Read More →" button |
| Section heads | centered small caps | centered small caps **flanked by horizontal rules** |
| Cards | number, kicker, title, excerpt, rule, author + time | same anatomy, plus **vertical dividers between columns** |
| Dark band | 3-up grid | **asymmetric mosaic** — tall left card, two stacked right, one wide below |
| Contributors | text tiles | **4-up photo cards**: image, name, role |
| Footer | cream, 4 columns, links left | **centered logo**, 6 link columns, social icons left, copyright centered, "Built By Deao Studios" right |

### Single post — the biggest change

Currently one centred column. The design is **two columns**:

- **Left rail (~350px):** circular author avatar (~90px), author name (~22px),
  role beneath in grey ("Lead Writer, Saharan Styles"), rule, then pill chips —
  "8 Min Read", the category list, and a copy-link icon button — then
  "Published • April 13th", and lower down "Related Articles" with thumbnails.
- **Main column (~865px):** section heading, a blockquote with a left vertical
  rule, body copy in grey with generous leading. Images are **rounded** (~16px)
  and constrained to the column.
- Below the article: a category strip with dividers, then a newsletter CTA —
  "Get a Dose of What's Trending, Straight to Your Inbox."
- Title sits above the hero, with "← Back to home" above it. No kicker.

### Category page

Huge left-aligned title (~72px, light), a bordered **"Sort by Newest ▾"**
control, then the standard 3-up card grid. Sorting was a `jet-smart-filters`
feature on the old site and is not implemented in the current build.

### Contact

Enormous centred headline ("We'd love to hear from you."), intro paragraph,
then a labelled form — Your Full Name / Email Address / Write your message —
with a large decorative arrow glyph at the left.

## What blocks true pixel-perfection

These need data the WordPress migration does not contain:

1. **Author avatars.** The design shows circular author photos on every post
   and 4 contributor portraits on the homepage. No user in the source database
   has an avatar; `users.avatar_media_id` exists in the schema but is null for
   all 13.
2. **Author roles.** "Lead Writer, Saharan Styles" has no equivalent field.
   Would need a new column and someone to fill in 11 values.
3. **Nav categories.** The design shows FASHION / BEAUTY / CULTURE / RUNWAY.
   The real categories are Culture, Fashion, Featured, Guide, History, Social
   Justice, Travel, Be A Change, Food, TOP. "Beauty" and "Runway" do not exist.
4. **Footer links.** The design repeats "Shipping / Exchanges / Returns / FAQ /
   Contact Us / Follow my Order" across all six columns — e-commerce
   placeholder content, with no column headings. Reproducing it literally would
   put shipping and returns links on a magazine.

Items 3 and 4 are placeholder content in the mockup rather than design intent,
so they need a decision before being copied.

## Suggested order of work

1. Shell first — header, ticker, footer, section heads, colour and type tokens.
   Every page depends on it.
2. Card component with the dividers, then the homepage grid.
3. The dark mosaic band.
4. Single post two-column layout (largest piece; depends on the avatar decision).
5. Category page and sort control.
6. Contact and Privacy.

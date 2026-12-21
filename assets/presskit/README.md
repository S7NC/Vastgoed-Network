# Vastgoed.net presskit

Original artwork and background for stories, references, and introductions to Vastgoed.net.

## Contents

- `MISSION.md`: English mission and a short editorial note about signed listings.
- `README.md`: this guide.
- `Vastgoed.net.svg`: the complete original black-on-transparent wordmark.

## Using the artwork

Keep the original proportions and the full wordmark, including the .net domain. Leave breathing room around the artwork and ensure it contrasts with your background. The presskit previews use a light surface of `#f7f7f2` and a dark surface of `#102f28`.

The uploaded SVG has intrinsic dimensions of 2058 x 362 and the original close-cropped `viewBox="65 223 2058 362"`. The artwork and its small surrounding inset are preserved without trimming or redrawing. No font files are needed or included.

Both SVG download links on the presskit page provide this same original black-on-transparent file. To display it in white on a dark background, apply CSS `filter: brightness(0) invert(1)` to the image, as the site's footer and white presskit preview do. The CSS changes only the display; the SVG remains unchanged. No separate light-ink SVG is included or required.

## Sources and regeneration

In the theme repository, the uploaded SVG lives at `assets/images/Vastgoed.net.svg`. The documents live at `assets/presskit/MISSION.md` and `assets/presskit/README.md`.

Run `npm run generate:presskit` intentionally after changing these sources. It creates `assets/presskit/vastgoed-net-presskit.zip` with `Vastgoed.net.svg`, `MISSION.md`, and `README.md` at its root, copying the source files without modifying the artwork. Theme packaging also regenerates this archive; development startup does not. Archive timestamps are fixed for reproducible output.

Page copy lives in `presskit.hbs` and its matching preview renderer, `src/presskit.ts`. Keep their English text in sync with `MISSION.md` when editing the mission. The existing translation hook uses the Dutch, French, and German locale dictionaries in `src/locales/`; keep their presskit translations in sync when changing the page copy.

https://vastgoed.net/presskit/

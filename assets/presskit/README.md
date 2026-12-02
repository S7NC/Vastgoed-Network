# Vastgoed.net presskit

Original artwork and background for stories, references, and introductions to Vastgoed.net.

## Contents

- `MISSION.md`: English mission and a short editorial note about signed listings.
- `README.md`: this guide.
- `copperplate/vastgoed-net-dark-ink.svg`: complete wordmark for light backgrounds.
- `copperplate/vastgoed-net-light-ink.svg`: complete wordmark for dark backgrounds.

## Using the artwork

Keep the original proportions and the full wordmark, including the diamond and .net domain. Leave breathing room around the artwork and choose the ink that contrasts with your background. The presskit previews use a light surface of `#f7f7f2` and a dark surface of `#102f28`.

Both SVGs are original vector artwork with the complete `viewBox="33 17 1580 544"`. No font files are needed or included.

## Sources and regeneration

In the theme repository, the original SVGs live at `assets/images/copperplate/vastgoed-net-dark-ink.svg` and `assets/images/copperplate/vastgoed-net-light-ink.svg`. The documents live at `assets/presskit/MISSION.md` and `assets/presskit/README.md`.

Run `npm run generate:presskit` intentionally after changing these sources. It creates `assets/presskit/vastgoed-net-presskit.zip`, copying the source files without modifying the artwork. Theme packaging also regenerates this archive; development startup does not. Archive timestamps are fixed for reproducible output.

Page copy lives in `presskit.hbs` and its matching preview renderer, `src/presskit.ts`. Keep their English text in sync with `MISSION.md` when editing the mission. The preview renderer uses the existing translation hook so translations can be added to the main locale dictionaries later.

https://vastgoed.net/presskit/

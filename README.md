# Selah

A quiet, minimal Bible reader and study site (model).

Static site: no build step. Deploy the repository root.

Texts: KJV and ASV (public domain); Indian Revised Version Malayalam (c) Bridge Connectivity Solutions, CC BY-SA 4.0. Cross-references from OpenBible.info (CC BY).

## Licensed editions (YouVersion Platform)

The site lists every Bible the YouVersion App Key can open, by language, through a Netlify Function at `/api/*` (`netlify/functions/yv.mjs`).

- Set `YVP_APP_KEY` in Netlify → Site configuration → Environment variables. Never commit the key.
- `/api/bibles?lang=ml` lists versions; `/api/chapter?id=111&book=JHN&c=3` returns a chapter split into verses; `/api/search?id=111&q=light` returns references.
- `/api/debug?id=111&ref=JHN.1` shows the start of the raw chapter HTML, for checking how verses are split.
- Each edition's copyright line is shown with its text, as the licence requires.

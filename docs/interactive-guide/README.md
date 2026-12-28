# The screen guides

Guides that teach staff to use the Marble Park ERP on its own screens, in English, Hindi and Gujarati, with a captioned video of each.
A browser records them in a sample shop, so they always show the real app and never a real customer.

One guide is `flows/<id>.cjs` (what to press) plus `words/<id>.js` (what to say). First guide: `quote`, Make a quotation.

## Make or refresh a guide
Needs Node 22, Python 3 with Pillow, PostgreSQL with an empty database whose name contains `guide`, poppler (`pdftoppm`) and ffmpeg. Run `npm ci` at the root of the repository and `npm install` here.

```bash
cd docs/interactive-guide
. ./env.sh                              # the sample database and ports; set DATABASE_URL first to use another
./start.sh                              # builds the app, makes the sample shop, starts it (./start.sh fresh: only new data)
node flows/quote.cjs                    # records out/quote; start from fresh data
python3 sheet.py quote                  # all screens with the marked place, to look at
node check_words.mjs quote              # words and screens belong together
python3 player/build.py                 # out/site, the guide as it would be served
node player/try.cjs                     # presses through every screen, phone and desktop, 3 languages
node player/film.cjs quote gu out/quote-gu.mp4
python3 player/build.py --single quote  # one page that opens anywhere
```
`python3 player/build.py --publish` copies the guides into `apps/web/public/guide`. Do that only after the owner has approved them.
A change of words needs no recording: edit `words/<id>.js`, check, build.
`node peek.cjs sales desktop /dashboard/quotes` lists what can be pressed on a page.

## Rules
- `start.sh` deletes everything in its database. `shop.mjs` stops unless the name contains `guide`.
- Only made-up people, phone numbers, bank details and prices may be on a screen. The repository is public.
- One screen has one place to press, type or read. The picture is taken before the action.
- Title: what to do, at most 62 characters. Note: one or two short sentences, at most 190. Say only what the app really does.
- `TERMS.md` has the Hindi and Gujarati word for each thing. Names of buttons, pages and statuses stay in English.
- No dashes, no exclamation marks, no guess at anyone's gender.

# Marble Park website

A scroll-driven walk through the showroom. Stone surfaces are the ERP's own
catalogue slab photographs; the bath products (basins, mixers, WCs, flush
plates, rain heads, hand showers, ceiling panel) are real 3D models built to
the makers' catalogue dimensions and finishes, fitted where they would be
installed, with the water running.

```bash
npm install
npm run dev          # http://localhost:5173
npm run build        # static site in dist/
```

## Changing what is on show

- **Stone, doors, kitchen sinks:** edit `content/selection.json` (SKU, caption
  text and the catalogue image path from the ERP), then run
  `npm run sync:media` to download and prepare the photos into `public/media`.
- **Bath products:** the models are in `src/models.ts`; which products appear,
  with their sizes, finishes and captions, is the `PRODUCTS` table at the top
  of `src/world.ts`. Placement is in `buildRainBay`, `buildVanityBay` and
  `buildFormBay`.

- **The building front:** `src/facade.ts`. The stone panels, light strips and
  sign are tables of measurements at the top, taken off the elevation.
- **The arched wall of the gallery:** the `arch` relief in `src/lit.ts`.
- **The sign:** `src/logo.ts`, one sign used on the building and in the last room.
- **The kitchen and the last room:** modelled in Blender by `blender/kitchen.py`
  and `blender/finale.py`. Their light is worked out there and stored in a
  picture, so the page draws soft shadows without lighting anything itself.

  ```bash
  blender -b -P blender/kitchen.py -- look /tmp/k cook,wash   # pictures to judge it by
  blender -b -P blender/kitchen.py -- bake /tmp/bake 4096 128
  blender -b -P blender/finale.py  -- bake /tmp/bake 2048 256
  node blender/pack.mjs /tmp/bake                              # writes public/rooms
  ```

  How each material looks on the page is the `looks` table in `src/world.ts`.
  `scripts/textures.mjs` paints the walnut, quartz and plaster.
- **Where the camera goes:** `src/walk.ts`. Keyframes are written by hand; the
  scrolling each piece gets is worked out from how fast the picture moves.
- **Category pages, enquiry form, search data:** `site/`. The four pages and
  the sitemap are written by `site/pages.mjs` before every dev run and build.

In development, `?p=0.42` freezes the walk at that point of the rail, which
is handy for checking one room.

## Enquiries

The form posts to `/api/website/enquiry` on the site's own address. Caddy passes
that one path to the ERP's API, which keeps it as a website lead (ERP: Website
leads). In development the same path goes to `MP_API`, by default
`http://localhost:4170`. If sending fails the visitor can send the same words by
WhatsApp.

Release order: whenever `deploy/aws/Caddyfile` or the ERP side of enquiries
changed, release the ERP first (`deploy/aws/deploy.sh` also reloads Caddy), then
the website.

## Going live at www.marblepark.in

The site is served by the same Caddy that fronts the ERP on the Lightsail
server. One-time setup:

1. **DNS (GoDaddy):** set the `@` A record for `marblepark.in` to
   `65.1.24.110` (remove the two GoDaddy forwarding A records). `www` is
   already a CNAME to the bare domain, so it follows.
2. **Server:** deploy the updated `deploy/aws/Caddyfile` and
   `deploy/aws/compose.yaml` (they add the `www.marblepark.in` site block and
   mount `${DATA_ROOT}/website` into Caddy), and recreate the Caddy container.
   Caddy fetches the HTTPS certificates itself once DNS points at the server.

After that, every release is:

```bash
website/scripts/deploy.sh
```

It builds, uploads, swaps the new build in, and keeps the previous one at
`/srv/marble-park/website.previous` for rollback. `marblepark.in` redirects to
`www.marblepark.in`; unknown paths get a "not found" page with the way in.

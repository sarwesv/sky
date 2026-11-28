# Sky

An offline-first AR star map for phones. Hold your phone up to the sky and see stars, constellations, planets and the Moon labelled where they really are.

- **Motion-sensor aiming.** Uses the phone's fused gyroscope, accelerometer and compass, corrected to true north with the World Magnetic Model.
- **Camera passthrough.** Turn on the camera and the sky overlay sits on top of the live view.
- **Works with no signal.** After the first visit, everything is cached on the device, and all positions are computed locally from the clock and GPS.
- **Constellation figures.** Illustrations (a bear for Ursa Major, a hunter for Orion and so on) are drawn on the sky and aligned to the real stars. The selected constellation's figure and lines are highlighted.
- **Shows what you can't see.** If an object is below the horizon, washed out by daylight or too faint, the app turns the view to it on screen and makes the ground see-through, instead of pointing you somewhere you won't see it. For visible objects, an arrow guides you there physically. Tap the arrow, or "Show on screen", to jump there anyway.
- Tap anything to identify it. There's also search, a time-travel slider, red night mode and one-tap compass alignment.

See [PLAN.md](PLAN.md) for the design.

## Development

```sh
npm install
npm run dev        # HTTPS dev server on your LAN; open the "Network" URL on your phone
npm test           # unit tests (astronomy math, sensor conversions)
npm run build      # production build into dist/
npm run preview    # serve the build at /sky/
```

Phones only expose motion sensors and the camera to secure (HTTPS) pages. The dev server therefore uses a self-signed certificate, and your phone will warn about it once.

### Star data

`data/source/` holds the raw [d3-celestial](https://github.com/ofrohn/d3-celestial) data (BSD-3-Clause). `npm run build:catalog` regenerates the compact runtime files in `public/data/`.

## Deploying

`.github/workflows/deploy.yml` runs the tests, builds, and deploys to GitHub Pages on every push to `main`. One-time setup: in the repository's **Settings → Pages**, set **Source** to **GitHub Actions**.

The site is then served at `https://<user>.github.io/sky/`. For a custom domain, set `BASE=/` in the workflow.

## Layout

```
src/astro/      coordinate transforms, Sun/Moon/planets, star colours (pure, tested)
src/sensors/    orientation sources, smoothing, magnetic declination, location
src/camera/     rear-camera feed and FOV matching
src/render/     three.js scene, HTML label layer
src/main.ts     app controller and UI wiring
scripts/        catalog build
tests/          vitest
```

## Credits

Constellation illustrations by Johan Meuris (Free Art License), with placement data from Stellarium's western sky culture (CC BY-SA 4.0); see `data/source/stellarium-western/LICENSE.md`. Star, name and constellation data from d3-celestial by Olaf Frohn, derived from the Hipparcos and Yale Bright Star catalogs. Planetary positions by [Astronomy Engine](https://github.com/cosinekitty/astronomy) (MIT). Magnetic declination from the NOAA World Magnetic Model via [geomagnetism](https://github.com/naturalatlas/geomagnetism).

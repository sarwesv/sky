# Sky: AR Star Map Plan

Point your phone at the sky and see the stars, constellations and planets labeled where they really are. The phone's orientation sensors aim the view, and the camera feed shows behind the overlay.

---

## 1. Platform decision

| Option | Pros | Cons |
|---|---|---|
| **Web app / PWA (recommended for v1)** | One codebase for iOS and Android, nothing to install, fast to iterate, can work offline | Sensor fusion is weaker than native. iOS needs a tap before it grants motion access. WebXR AR doesn't run in iOS Safari. |
| Native (Swift/ARKit + Kotlin/ARCore) | Best sensor fusion (ARKit `.gravityAndHeading`), stable tracking, App Store presence | Two codebases, slower iteration |
| React Native / Flutter | One codebase, native sensors | AR and camera-overlay plugins are uneven; GL rendering adds friction |

**Recommendation:** build a **PWA** first. We don't need full 6-DoF AR, because the stars are effectively at infinity and the phone only has to know which way it points. Orientation plus a camera passthrough is enough, and the web handles that well. If sensor quality turns out to be the bottleneck, the astronomy and rendering code can be ported to a native shell (Capacitor, or real native) later.

---

## 2. How it works

```
GPS (lat, lon) ─┐
Clock (UTC) ────┼─► Local Sidereal Time ─► RA/Dec → Alt/Az ─► unit vectors in ENU world frame
Star catalog ───┘                                                        │
                                                                         ▼
Gyro + accel + magnetometer ─► device quaternion (world → device) ─► virtual camera
                                                                         │
Camera feed (getUserMedia, rear) ──► <video> background ◄── WebGL overlay (stars, lines, labels)
```

### 2.1 Astronomy
- **Frame:** convert every object to horizontal coordinates (altitude/azimuth) for the user's location and time. Then place it as a unit vector in an **East-North-Up (ENU)** world frame: `(cos(alt)·sin(az), cos(alt)·cos(az), sin(alt))`.
- **Stars:** catalog RA/Dec (J2000) → apply precession to date (small, but cheap to include) → hour angle from Local Sidereal Time → alt/az. We could also skip the per-star conversion: build one rotation matrix (equatorial → ENU) per frame and apply it in the vertex shader.
- **Sun, Moon, planets:** the [`astronomy-engine`](https://github.com/cosinekitty/astronomy) library (MIT), which gives accurate topocentric positions and Moon phase.
- **Atmospheric refraction:** optional correction near the horizon (about 0.5° at alt 0°).

### 2.2 Orientation sensing
- **Android Chrome:** `AbsoluteOrientationSensor` (Generic Sensor API) returns an Earth-referenced quaternion directly. Fallback: the `deviceorientationabsolute` event.
- **iOS Safari:** `DeviceOrientationEvent.requestPermission()`, called from a user tap. `alpha`/`beta`/`gamma` give the orientation and `webkitCompassHeading` gives the heading.
- Convert everything to one **quaternion (world ENU → device)** and adjust for `screen.orientation.angle`.
- **Smoothing:** slerp toward the target quaternion with an adaptive factor (strong smoothing when still, fast response when moving). This hides magnetometer jitter.
- **True north vs magnetic north:** compute magnetic declination from GPS with the World Magnetic Model (e.g. the `geomagnetism` npm package) and correct the heading.
- **Manual calibration:** "Tap a star you recognize" applies a yaw offset. Magnetometers are often off by 5–15°, especially indoors or near metal, so this matters.
- **Fallback:** if sensors are missing or denied (desktop, for example), drag and pinch to pan and zoom.

### 2.3 Rendering
- **Three.js** (or raw WebGL2). The camera looks along the device's −Z axis (rear camera) with the device quaternion.
- **Stars:** a single `THREE.Points` draw call with a custom shader. Point size and brightness come from magnitude, and color from the B−V color index. About 9k points costs nothing to draw.
- **Constellation lines:** one `LineSegments` buffer.
- **Labels:** an HTML/CSS overlay positioned by projecting vectors to screen space, with culling and collision avoidance. Alternative: SDF text sprites.
- **Camera passthrough:** a full-screen `<video>` behind a transparent canvas. **Matching the camera's field of view** to the virtual one matters for alignment. The web can't read the lens FOV, so default to about 65° vertical, store per-device overrides, and offer a pinch-to-calibrate step.
- **Horizon:** a ground tint below alt 0°, plus a compass ring with N/E/S/W.

---

## 3. Data

| Data | Source | License | Notes |
|---|---|---|---|
| Stars | [HYG database](https://github.com/astronexus/HYG-Database) (Hipparcos/Yale/Gliese) | CC BY-SA 4.0 | Filter to mag ≤ 6.5 (~9k naked-eye stars). Keep RA, Dec, mag, B−V, proper name, Bayer/Flamsteed designation. |
| Constellation lines, boundaries, names | [d3-celestial](https://github.com/ofrohn/d3-celestial) data | BSD-3 | Avoid Stellarium's sky-culture data unless we're fine with GPL. |
| Deep-sky objects (later) | Messier / OpenNGC | CC BY-SA 4.0 | |
| Satellites / ISS (later) | CelesTrak TLEs + `satellite.js` | public data / MIT | Needs network |

A build script (`scripts/build-catalog.ts`) converts the raw CSV into a compact binary (`Float32Array` of RA, Dec, mag, B−V) plus a small JSON name index. That should come to about 150–250 KB gzipped.

---

## 4. Features

### MVP (v0.1)
1. Live sky aimed by device orientation, with a drag fallback
2. Rear-camera passthrough with an "AR" toggle (off means a plain dark sky)
3. Stars to mag 6.5, sized and colored correctly
4. Constellation lines and names
5. Sun, Moon (with phase) and the five naked-eye planets
6. Tap an object for an info card: name, magnitude, distance, rise/set times
7. Location from GPS, with manual entry as a fallback
8. Night mode (red-on-black, keeps dark adaptation)

### v0.2
- Search, plus an on-screen arrow that guides you to an off-screen target
- Time travel slider: scrub hours and days, watch the sky move
- North calibration flow
- Installable PWA with full offline support (service worker caches the catalog)

### Later
- ISS and bright satellite passes
- Messier objects, Milky Way texture
- Constellation artwork
- Meteor shower radiants, eclipses, events calendar
- Light-pollution / limiting-magnitude slider

---

## 5. Project structure

```
sky/
├─ index.html
├─ vite.config.ts            # HTTPS dev server (sensors and camera require a secure context)
├─ scripts/
│  └─ build-catalog.ts       # raw catalogs → public/data/*.bin|json
├─ public/data/              # generated catalog assets
└─ src/
   ├─ main.ts
   ├─ astro/                 # pure math, fully unit-tested
   │  ├─ time.ts             # Julian date, GMST/LST
   │  ├─ coords.ts           # equatorial ↔ horizontal, precession, refraction
   │  └─ bodies.ts           # wraps astronomy-engine for Sun/Moon/planets
   ├─ sensors/
   │  ├─ orientation.ts      # platform-specific → unified quaternion stream
   │  ├─ smoothing.ts
   │  ├─ declination.ts
   │  └─ location.ts
   ├─ camera/passthrough.ts  # getUserMedia, FOV config
   ├─ render/
   │  ├─ scene.ts
   │  ├─ stars.ts            # Points + shader
   │  ├─ constellations.ts
   │  ├─ labels.ts
   │  └─ horizon.ts
   ├─ ui/                    # permission onboarding, info card, search, settings
   └─ state.ts               # time, location, toggles
```

**Stack:** Vite + TypeScript, Three.js, astronomy-engine, Vitest. Plain TS UI, or a light layer (Preact or Lit) if the UI grows.

---

## 6. Milestones

| # | Milestone | Done when |
|---|---|---|
| 0 | Scaffold | Vite + TS + Three.js. HTTPS dev server reachable from a phone on LAN (`@vitejs/plugin-basic-ssl`). CI runs lint and tests. |
| 1 | Astro core | `astro/` tests pass. Polaris altitude ≈ latitude. Alt/az of known stars matches Stellarium within 0.1°. |
| 2 | Static sky | Catalog pipeline built. Sky renders correctly for a given time and place with drag/zoom controls. |
| 3 | Sensors | Sky follows the phone on iOS and Android. Permission flow, screen-rotation handling, smoothing and declination all in place. |
| 4 | AR passthrough | Camera behind the overlay. FOV calibration. Bright stars line up with real ones on a clear night, after north calibration. |
| 5 | Content | Planets, Moon, Sun, constellations, labels, tap-to-identify. |
| 6 | v0.1 polish | Night mode, onboarding, offline PWA, a performance pass (steady 60 fps on a mid-range phone). |
| 7 | v0.2 | Search and guidance arrow, time slider. |

---

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Compass inaccuracy (±5–20°) | Smoothing, declination correction, one-tap star calibration, a "wave in a figure-8" hint when readings look noisy |
| iOS permission quirks | Explicit "Enable motion and camera" onboarding button. Test on real iOS Safari early, in milestone 3, not at the end. |
| Unknown camera FOV on the web | Per-device defaults table plus a user calibration slider |
| Sensor/camera access needs HTTPS | Local HTTPS dev server. Deploy to an HTTPS static host (GitHub Pages, Netlify, Cloudflare Pages). |
| Gimbal issues near zenith | Quaternions throughout, never Euler angles past the input stage |
| Battery and heat | Pause rendering when hidden, limit to 30 fps when still, stop the camera when AR is off |

---

## 8. Testing strategy
- **Unit:** astronomy math checked against published values and astronomy-engine. Orientation-to-quaternion conversion checked against known device poses.
- **Visual:** Playwright screenshots of the drag-mode sky for fixed time and location fixtures.
- **Field:** a checklist for real devices on a clear night: Polaris, Orion, the Moon, a bright planet; how far off each label is; drift over 60 seconds.

---

## 9. Open questions
1. Web/PWA first, or straight to native?
2. Which devices must work on day one (iOS version range, Android floor)?
3. Is offline use a requirement (stargazing sites often have no signal)?
4. Licensing: is CC BY-SA attribution for the catalog data acceptable?
5. Hosting and domain?

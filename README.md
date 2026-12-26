# OB Charges

Phone-only web app for logging the hospital charges from one call shift, so they can be copied onto the paper billing sheet. All patient data stays in the phone's browser storage (IndexedDB). There is no server, no analytics and no third-party code.

## Files

| File | What it is |
| --- | --- |
| `index.html`, `app.css`, `app.js` | The app |
| `db.js` | IndexedDB wrapper (shifts, patients, charges, settings) |
| `codes.json` | Starting charge-code list; edited afterwards in Settings |
| `sw.js` | Service worker that caches everything for offline use |
| `manifest.webmanifest`, `icons/` | Home-screen install |
| `tools/` | Local test server and icon generator; not needed on the host |

## Hosting

Hosted on GitHub Pages, served from the root of the `main` branch (repository Settings, Pages, "Deploy from a branch"). The app address is `https://<username>.github.io/<repository>/`. Pushing a change to `main` republishes it within a minute or two.

The repository is public, so the code is visible to anyone; it contains no patient data. Any other static HTTPS host works too, since all paths are relative.

The host only ever serves these code files. The one request a phone makes after install is the browser's own periodic check for a newer `sw.js`; it carries no patient data.

## Installing on the iPhone

1. Open the hosted address in **Safari** while online. Other iPhone browsers may not offer the next step.
2. Tap Share, then **Add to Home Screen**.
3. Open the app from its home-screen icon, still online, and wait a few seconds.
4. Go to Settings, About and check it says "Offline copy: ready". If not, close the app and open it once more.
5. Turn on airplane mode and open it again to confirm.

Things to know on iPhone:

- The home-screen app has its own storage, separate from Safari. Always use the icon; anything entered in the Safari tab is not visible in the app.
- Deleting the home-screen icon deletes the app's data.
- iOS can clear a web app's storage if it goes unused for several weeks. The app asks iOS to protect its storage when a shift starts; Settings, Retention shows whether that was granted.
- There is no vibration on iPhone, so a tap is confirmed by the button flash and the message at the bottom of the screen.

## First run on the phone: what to check

These could only be tested on a desktop browser, so they need a look on the real phone:

- Press and hold a code button opens "Add charge" without selecting text or popping up a system menu.
- Swiping a charge left deletes it, and scrolling the page up and down over the list still works.
- In Edit patient, Add a code and the PIN screens, the buttons stay visible above the keyboard.
- The date field in "Add charge" opens the iOS date wheel.
- Settings, Export opens the share sheet.
- After switching apps, the preview in the app switcher is blank.

## Changing things

- **Charge codes:** Settings, Charge codes. No source edit needed. Export and Import move the list between phones; the file holds codes only.
- **App update:** after changing any app file, bump `VERSION` at the top of `sw.js`, or installed phones keep the old copy. Stored data is untouched by an update.

## Testing on a computer

```powershell
.\tools\serve.ps1 -Port 8123
```

Then open `http://localhost:8123/`.

## Still open from the spec

- The sheet view is ordered patient (in the order added), then date of service, then code order from Settings. Re-order it in `viewSheet` in `app.js` once the paper sheet is scanned.
- The delivery and procedure codes (59502, 59503, 59433, 59434, 59504, 59300, 59414, 59623, 59160, 59350) and the consult (99252 to 99255) and OBED assessment (99282 to 99285) codes were entered as supplied by the practice. The postpartum level note is worded from the standard hospital E/M levels and should be checked against the CPT 2027 codebook.
- Every seed code should be checked against the billing sheet and the CPT 2027 codebook before first use.

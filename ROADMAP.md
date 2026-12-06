# Roadmap

Ideas that have been discussed but not built yet, roughly in the planned order.

## Next

### Face tracker
Follow a labeled face from frame to frame so fewer keyframes need to be placed by hand.
- A work-in-progress module exists: `js/tracker.js`. It tracks feature points between frames and aligns the face to a template of its first keyframe (`tests/trackertest.mjs`).
- To do: a key in the annotator that tracks the selected face forward and adds keyframes, marked not reviewed like detected faces (`auto: true`).
- Known problem: accuracy drops when the face turns away from the camera (2.6 px error in the test, which fails).

### Corner renumbering and an "up" arrow
When the cube turns out of view and comes back, the face's corners may be listed from a different image corner.
- Renumber the corners automatically, so the face's stickers stay assigned correctly without pressing R.
- Draw an arrow on each face showing which edge is its "up" edge.

## Later

### Anonymized export
Export the dataset with the person in the video hidden, for example by blurring faces and the background outside the cube.

### Per-recording colour calibration
Measure the six sticker colours under each recording's lighting, and use them for the face detector, the live colour check and Read colours (C), instead of fixed reference colours.

### Phone recorder (Android)
Chrome on Android can encode video but cannot write to a folder the user chooses.
- Record into the browser's private storage on the phone.
- A "Send to computer" button packages each recording as a zip, or shares it through Android's Share sheet.
- On the computer, bring the recording in with Import recordings…
- Caveats:
  - Clearing site data deletes recordings that haven't been sent yet.
  - Phone footage looks different from a webcam's, so use it for variety rather than as most of the dataset.

### Touch-friendly annotation
A phone or tablet layout for labeling:
- pinch to zoom
- corner dragging with an offset magnifier
- on-screen buttons for frame stepping, R, K and so on

### Combining labels from two computers
Import currently keeps one copy of a recording's labels or the other. Instead, combine two sets of labels for the same recording keyframe by keyframe, and show a short review list for real conflicts. Each copy has to remember which version it started from for this to be reliable.

### Restrict who can open the hosted app
The GitHub Pages site is public to anyone with the address. Search engines are already asked not to index it.
- **Rename the repository** to something random, e.g. `cc-n42odjfc97`, so the address can't be guessed from the username. This is done in GitHub under Settings → General. The installed app and the dataset folder choice then have to be redone once.
- **Cloudflare Pages + Access:** an email login (one-time code) in front of the app, free for up to 50 users. The step-by-step setup is in [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md). The app already handles an expired sign-in. After switching, unpublish GitHub Pages and delete `.github/workflows/pages.yml`.

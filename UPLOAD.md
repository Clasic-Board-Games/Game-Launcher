# Game Launcher: Family Hub sign-in

For the repo **Clasic-Board-Games/Game-Launcher**, built on main at d7255c3 (5 Dec).

Upload these files to main at the same paths:
- server/hub.js (new): connect a hub, kids signed in by a hub pass, the hub's manage calls and catalog
- server/index.js: wires it in (/api/hub, /hub-login)
- public/app.js: the "Sign in with Family Hub" card on the Family page (parents only)
- docs/FAMILY_HUB.md (new), README.md
- test/hub.test.js (new)

All 23 tests pass (`npm test`). If main has changed server/index.js or public/app.js since then,
use changes.patch (`git apply changes.patch`) instead of copying those two files.

Then update the server: `./scripts/setup.sh --update` in the launcher folder (the README's update step).

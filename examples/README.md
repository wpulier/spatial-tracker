# Try the web package

Use Node 24 and run these steps inside vanilla, react or next.

1. Run `npm install`, then `npm run dev` and open the localhost URL.
2. Try the button first. Select Start camera and allow access. Open and close your hand in the vanilla example or pinch and release in the React examples.
3. Stop camera to release the stream. Run `npm test` in vanilla to replay the gesture checks without a camera.

Before the npm release, build the archive from the repository root with `npm run web:pack`. Inside an example run `npm install --no-save ../../spatial-tracker-1.0.0.tgz` in place of npm install. The CI consumer check installs that archive in temporary copies.

# Try the browser SDK in an app

The examples use the local SDK archive so they work before publication to npm. Start with Node.js 24 at the repository root.

```sh
npm ci
npm run web:pack
cd examples/vanilla
npm install
npm run dev
```

Substitute `examples/react` or `examples/next` for `examples/vanilla` to try a different framework. If you already started the root gallery, you have the archive and can start at the `cd` step.

Open the printed URL and try the button first. Select **Start camera** and allow access. Open and close your hand in vanilla or pinch and release in React and Next.js. Select **Stop camera** to release the stream. Run `npm test` inside vanilla to replay its synthetic checks without a camera.

After changing the SDK, run `npm run web:pack` at the root. Inside an example, run `npm install --no-save ../../spatial-tracker-1.0.0.tgz` to refresh the dependency.

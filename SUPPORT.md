# Getting help

- [Try a recipe](https://wpulier.github.io/spatial-tracker/) without camera permission, then open the [setup guide](https://wpulier.github.io/spatial-tracker/?mode=docs#local) to run it locally.
- [Browse the examples](examples/) for JavaScript, React and Next.js. [Full SDK and Studio](docs/FULL_SDK.md) covers the optional local Hub.
- [Search existing issues](https://github.com/wpulier/spatial-tracker/issues) before [reporting a reproducible problem](https://github.com/wpulier/spatial-tracker/issues/new?template=bug.md). Include the command, OS, Node and browser versions, and the smallest synthetic example you can share.
- [Share a working interaction](https://wpulier.github.io/spatial-tracker/?mode=community) or [contribute a new recipe](CONTRIBUTING.md).
- Follow the [code of conduct](CODE_OF_CONDUCT.md). Send vulnerability details through [private reporting](SECURITY.md).

## Common local problems

| Symptom | What to do |
| --- | --- |
| Missing dev script | Run from the checkout root containing `gallery/` and `package.json`. The setup commands on the hosted Docs page select the exact source revision. |
| Missing modules or an old Node version | Check `node -v`, use Node 24, and run `npm ci` at the root with development dependencies enabled. |
| Port already in use | Use the Local URL printed by Vite or choose another port with `npm run dev -- --port 5180`. |
| SDK change missing in a recipe | Stop the server and run `npm run dev` again. To force a full SDK rebuild, run `npm run web:pack`. |
| Camera won't start | Use localhost or HTTPS in desktop Chrome, check camera permission and WebGL, and allow the first model download. Synthetic previews work without a camera. |
| Installing the SDK in another app fails | Keep the gallery server running for a localhost install. Copy the command from the running recipe, or install the generated archive by its absolute path. |

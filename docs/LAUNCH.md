# Spatial Tracker web launch

**Promise** — A developer can describe a camera interaction, add it to an app they already have, and test when it should and should not fire.

**First release** — Six editable recipes, a browser runtime, an optional coding skill, a local evaluation CLI and examples for vanilla JS, React and Next.js. The user owns the app UI. The full SDK, Studio and Hub stay available for deeper evaluation. Asynchronous AI, demonstration-based authoring and automated research are future work.

## Run the pilot before publishing

Use the [public browser preview](https://wpulier.github.io/spatial-tracker/) for onboarding. Recruit five developers who did not build this repository. Include all three example stacks, both agent clients if available, and at least one original request outside the gallery. A developer should bring an existing app with conventional controls. Give them the gallery link. An extracted CI artifact served on localhost also works. Provide the page and one task, with no live maintainer guidance.

> Add one camera-driven control to your own app. Keep the normal control working. Show what happens when you do the gesture, hold it, and do nothing. Show how to stop the camera.

Start the clock at the gallery. Stop once the developer has demonstrated a working camera action in their app, a working stop control, the original input still working, and a passing positive and negative fixture. Count installation, agent execution, permission and download time. Document anything that prevented completion, including hardware and model failures. Track only consented notes. Do not upload footage or copy private source code.

| Anonymous pilot | Stack and agent | Task | Elapsed | Camera, fallback, stop, tests | Blocker |
| --- | --- | --- | --- | --- | --- |
| 1 | | | | Pending | |
| 2 | | | | Pending | |
| 3 | | | | Pending | |
| 4 | | | | Pending | |
| 5 | | | | Pending | |

**Release threshold** — Four of five independent developers finish in under ten minutes without intervention. If fewer finish, fix the most frequent blocker and repeat with fresh participants. Record the evidence privately and share only aggregate results. This is an onboarding check. For any tracking accuracy claim, follow [the QA studies process](QA_STUDIES.md).

## GitHub Pages preview

The pilot site uses the root of the dedicated `gh-pages` branch, with a `.nojekyll` marker. It is separate from the npm and tagged release. Update it from the successful CI run for a reviewed source revision. Download the `spatial-tracker-web` artifact, verify SHA256SUMS and publish the site assets and the new sdk/<commit>/ archive plus the marker in a new commit on that branch. Preserve prior versioned archives and the original root pilot archive so existing npm lockfiles keep working. Keep the preview checksum file aligned with those paths. The build pins source links to the commit it tested. Preserve previous commits for rollback. Check both a shared stack URL and the local archive install from the live site.

## Release checklist

1. Review the [license](../LICENSE), [asset terms](../THIRD_PARTY.md), [security policy](../SECURITY.md) and package contents. Verify rights to all contributions and assets, including prior work. Confirm the account controls the intended npm name before directing people to install it.
2. From a clean checkout use Node 24, Chromium and FFmpeg. Run the commands below. Test the gallery on a real camera, including permission denial, stop, restart and tracking loss. Run the pilot. Keep the clip labeled synthetic.
3. Review the PR and merge only after CI passes. Switch Pages from branch publishing to GitHub Actions when ready to replace the preview with a tagged release. Check the new main CI run and download its **spatial-tracker-web** artifact. It includes the gallery, the archive, SHA256SUMS and a 15-second MP4. Preview the artifact at the /spatial-tracker/ path. Confirm the archive installs outside this checkout.
4. After owner approval, run **Release web package and gallery** on main with that successful main run ID and the approval box checked. The workflow checks the commit, workflow, event and CI result before creating the GitHub release and deploying Pages. If deployment fails after a successful release, re-run only the failed Pages job. Leave published versions immutable.
5. The site and local gallery install their own tested archive by default. For npm, authenticate as the package owner, extract that same CI artifact, verify the checksum and run the commands below from the extracted directory. If npm is delayed, keep the archive path and direct users to the [GitHub release](https://github.com/wpulier/spatial-tracker/releases/tag/v1.0.0). For a later site build, switch to the registry only after verifying that version and setting the repository variable SPATIAL_NPM_RELEASE to the verified version. Update all version references, package metadata, example dependencies, docs, skill and site together for each new version.
6. Check the published links, install, skill discovery and a clean end-to-end app. Change the README's candidate status and install instructions to match availability. Send announcements only after the owner approves the channel and copy.

### Local verification

```sh
npm ci
npx playwright install chromium
npm run web:pack
tar -tzf spatial-tracker-1.0.0.tgz
npm run web:verify
SPATIAL_MODEL_SMOKE=1 npm run web:smoke
npm run gallery:demo
npx skills add . --list
make check
make audit
# Run against a dedicated test Hub on port 8770
make stress
```

The optional model smoke test downloads models, runs real inference on a simulated Chromium camera and checks routing. It cannot establish tracking quality on people. The demo renderer writes output/playwright/spatial-tracker.mp4 without using a camera.

### Publish to npm after approval

```sh
shasum -a 256 -c SHA256SUMS
npm whoami
npm publish ./spatial-tracker-1.0.0.tgz --access public --dry-run
npm publish ./spatial-tracker-1.0.0.tgz --access public
npm view spatial-tracker@1.0.0 dist.integrity
```

Publish the archive only. The repository root is the separate full SDK. For a broken release, disable the affected install path, document the issue, restore the last known good Pages artifact and release a corrected patch.

## Announcement drafts

**Show HN** — Show HN: Spatial Tracker – Add webcam controls to a web app and test them locally

> I wanted a way to catch the bug where one held gesture advances ten slides. Spatial Tracker turns camera signals into app actions and runs the same interaction code on synthetic inputs in CI. Try the six examples without camera access, or use a webcam for local inference. You can copy JavaScript or a prompt for your coding agent. I'd like to hear which interactions are hard to reproduce in your own apps.
>
> https://wpulier.github.io/spatial-tracker/

**Developer community post** — How would you test a gesture control in a web app?

> I built Spatial Tracker to add camera controls to existing JavaScript apps. The gallery lets you tune a threshold and test what happens during a sustained gesture and an empty scene. A CLI runs the same checks in your project. I’m looking for examples that misfire and minimal fixtures that reproduce them. What would break first in your app?
>
> https://github.com/wpulier/spatial-tracker

**Short social post** — Open your palm to advance one slide. Hold it there and the next slide stays put. Try Spatial Tracker, copy the JS or agent prompt, and test the interaction in your app. https://wpulier.github.io/spatial-tracker/

Attach the synthetic walkthrough. Use the GitHub archive link if npm is pending. Avoid claims about accuracy or time saved until measured.

## First 30 days

- **Week 1** — Collect opt-in onboarding reports. Count time to first working integration, failed installs and permission problems by stack. Reproduce the most common failures.
- **Week 2** — Turn the top three failures into minimal regression fixtures. Publish one external integration with permission.
- **Week 3** — Help a contributor land a new interaction or model with an idle test, failure case and demo. Document reviewer feedback in the guide.
- **Week 4** — Report independently working apps, returning developers, contributed recipes and reproducible fixes. Review which controls people kept using. Choose the next capability from those requests.

Use voluntary reports and public contributions. Do not add camera telemetry. Prioritize repeat use over stars or raw download counts.

# Test the app's decision

Run `npx spatial-tracker eval ./test/spatial.mjs --json` using the installed CLI. Export a fixture or array with name, monotonically timed frames in milliseconds and expected action names. Import the same interaction options as the app. Include idle, repeated holds, missing hands and release. Empty expected arrays are useful for accidental triggers. The CLI executes local JS modules, so use only trusted code.

For a real study, connect the full SDK's capture entrypoint to Studio. Read https://github.com/wpulier/spatial-tracker/blob/main/docs/QA_STUDIES.md first. Require the person's goal and success criteria. Draft labels from the original video alone using draft-gold.mjs. A person approves them. Treat unapproved scores as hypothetical and non-VALID footage as exploratory. Check tape parity before ranking engine settings. Model changes require matched browser runs. Prior development footage cannot establish a fresh win. Get review before promoting changes.

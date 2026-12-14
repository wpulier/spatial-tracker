Inspect the app and use its package manager to install spatial-tracker@1.0.0. If unavailable, use the official release tarball at https://github.com/wpulier/spatial-tracker/releases/download/v1.0.0/spatial-tracker-1.0.0.tgz. Read the installed README, types and recipes for the exact API. Keep existing input methods and integrate with the actual app, without replacing the page with a demo.

Import createTracker from "spatial-tracker". Request only the capabilities needed. Subscribe to frames and named actions, call start() from an explicit button, handle permission errors, and stop and dispose on teardown. In Next.js use a client component. Process video locally. Use a plugin if the requested signal is missing. Be clear about unsupported inputs.

Add a positive and a negative signal fixture and run the installed spatial-tracker eval command plus the app's checks. Report what passed, what still needs real camera testing and how to try the result.

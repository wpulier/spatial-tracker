# Security and privacy

Use [GitHub private vulnerability reporting](https://github.com/wpulier/spatial-tracker/security/advisories/new) for this repository. Include the affected commit or version, browser, minimal reproduction and impact. Do not disclose vulnerability details in public issues or include camera footage, credentials or private session data.

Maintainers focus fixes on the current default branch and the public gallery preview. Identify the exact preview using the commit in the Docs page setup commands.

Only run trusted JavaScript fixtures and plugins. Both execute with the privileges of their host. The web package processes camera frames on the device by default and fetches third-party runtime and model assets on demand. Custom plugins can access images and make network requests. Review their code and asset sources before use. Browser permission alone does not authorize recording or sharing footage.

Keep a visible Stop control and an alternative input. Stop camera tracks when leaving a view. The optional Hub and Studio can store recordings and project data. Use them in a trusted local environment. Never attach private recordings or model caches to a public issue.

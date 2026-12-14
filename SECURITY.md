# Security and privacy

Please use [private vulnerability reporting](https://github.com/wpulier/spatial-tracker/security/advisories/new) if enabled. If unavailable, open a public issue asking for a private contact channel without posting vulnerability details. Include the affected version, browser, minimal reproduction and impact privately.

Only run trusted JavaScript fixtures and plugins. Both execute with the privileges of their host. The web package processes camera frames on the device by default and fetches third-party runtime and model assets on demand. Custom plugins can access images and make network requests. Review their code and asset sources before use. Browser permission alone does not authorize recording or sharing footage.

Keep a visible Stop control and an alternative input. Stop camera tracks when leaving a view. The optional Hub and Studio can store recordings and project data. Use them in a trusted local environment. Never attach private recordings or model caches to a public issue.

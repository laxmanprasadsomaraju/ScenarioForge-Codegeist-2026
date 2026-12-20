# Applying the GitHub demo (owner-approved steps only)

1. Owner creates a free GitHub organization (e.g. `scenarioforge-demo`).
2. Create private repo `nimbusid-cutover` in it from this folder (main branch: README.md, config/auth.yaml).
3. Branch `MC-62-nimbusid-cutover`: replace config/auth.yaml with config/auth.after.yaml content, add .github/workflows/deploy-testing.yml; commit "MC-62 [DEMO] Replace LegacyAuth with NimbusID".
4. Open PR "MC-62 [DEMO] Replace LegacyAuth with NimbusID" (do not merge).
5. After GitHub for Atlassian is connected to that repo only: run the workflow once from the Actions tab on the MC-62 branch (workflow_dispatch). Environment `testing` maps to Jira deployment type testing.

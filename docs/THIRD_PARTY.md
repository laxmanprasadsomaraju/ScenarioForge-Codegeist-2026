# Third-party software

ScenarioForge does not vendor third-party source code: dependencies are installed from npm by `package-lock.json` and `static/app/package-lock.json`. No third-party code is copied into `src/`, `shared/` or `static/app/src/`.

Licence census of the locked dependency trees, taken on 2026-12-20 from the lockfiles' `license` fields:

| Licence                                                      | Backend | Frontend |
| ------------------------------------------------------------ | ------- | -------- |
| MIT                                                          | 171     | 216      |
| Apache-2.0                                                   | 16      | 58       |
| BSD-2-Clause / BSD-3-Clause                                  | 19      | 17       |
| ISC                                                          | 12      | 7        |
| MPL-2.0                                                      | 12      | 12       |
| BlueOak-1.0.0                                                | 6       | 6        |
| 0BSD, CC-BY-4.0, Python-2.0                                  | 2       | 2        |
| "SEE LICENSE IN LICENSE.txt" (Atlassian `@forge/*` packages) | 8       | 5        |

Atlassian Forge packages, the Atlassian Design System and Atlassian product names are used under the Atlassian Developer Terms. "Jira", "Confluence", "Rovo" and "Atlassian" are trademarks of Atlassian. GitHub is a trademark of GitHub, Inc. ScenarioForge is not affiliated with or endorsed by either.

The MPL-2.0 packages are used unmodified; MPL obligations apply only to modified MPL files, and there are none.

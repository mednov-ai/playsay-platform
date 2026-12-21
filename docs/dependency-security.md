# JVM dependency security

Honey School uses OWASP Dependency-Check 13.0.0 to check resolved JVM dependencies before image publication. This policy covers every Java/Kotlin module in the backend settings, including internal contracts, shared/test libraries and the Keycloak authenticator, and separately covers the included `build-logic` build. Node packages, container OS packages and source-code security analysis are separate concerns.

## Keycloak server runtime

The Keycloak server and its Gradle inventory pin the Microsoft JDBC driver at 13.6.3.jre11 because [CVE-2026-70003](https://www.cve.org/CVERecord?id=CVE-2026-70003) affects 13.4.0.jre11. Microsoft documents [13.6.3.jre11](https://learn.microsoft.com/en-us/sql/connect/jdbc/using-the-jdbc-driver) for Java 11 and later. The server build checks that exactly one matching driver ships.

The application distribution comes from Keycloak 26.8.2-4. Quarkus augmentation and runtime use the same UBI 9 Micro base with Temurin 21.0.13.1+2 and its updated trust store. The build verifies the JRE release and the three glibc packages at 2.34-290.el9_9.3, the version in the [UBI 9 BaseOS repository](https://cdn-ubi.redhat.com/content/public/ubi/dist/ubi9/9/x86_64/baseos/os/repodata/repomd.xml) on 2026-12-21. The runtime is built from a minimal package set with no SQLite or Red Hat OpenJDK RPM. The previous Keycloak exceptions do not apply. Both the JVM check and full image scan remain mandatory.

### Quarkus MariaDB JDBC extension review on 2026-12-21

The scanner associated ten database and native package CVEs with `pkg:maven/io.quarkus/quarkus-jdbc-mariadb@3.40.1.1`. The freshly downloaded [Maven Central JAR](https://repo.maven.apache.org/maven2/io/quarkus/quarkus-jdbc-mariadb/3.40.1.1/quarkus-jdbc-mariadb-3.40.1.1.jar) matched the scanned artifact byte for byte, SHA-256 `8d91e418094ceddadd851477616e8f4d67d9a755a8cd0afde63d3224c8cc7dca`. Its eleven classes under `io/quarkus/jdbc/mariadb/runtime/` implement datasource configuration, service binding and Graal substitutions. The remaining files are metadata and a license. The JAR contains none of the components identified by the issuing authorities below.

| Affected component | CVE records |
|---|---|
| Native client program and shared library | [CVE-2014-0001](https://www.cve.org/CVERecord?id=CVE-2014-0001), [CVE-2017-3302](https://www.cve.org/CVERecord?id=CVE-2017-3302) |
| PCRE compiler | [CVE-2015-2325](https://www.cve.org/CVERecord?id=CVE-2015-2325) |
| Gentoo installation scripts | [CVE-2017-15945](https://www.cve.org/CVERecord?id=CVE-2017-15945) |
| MariaDB server replication and SQL processing | [CVE-2017-15365](https://www.cve.org/CVERecord?id=CVE-2017-15365), [CVE-2021-46669](https://www.cve.org/CVERecord?id=CVE-2021-46669), [CVE-2022-27385](https://www.cve.org/CVERecord?id=CVE-2022-27385), [CVE-2022-27449](https://www.cve.org/CVERecord?id=CVE-2022-27449) |
| Windows server named pipes and database listeners | [CVE-2020-28912](https://www.cve.org/CVERecord?id=CVE-2020-28912), [CVE-2023-5157](https://www.cve.org/CVERecord?id=CVE-2023-5157) |

The exact PURL and CVE rule expires on 2027-01-20 at 00:00 UTC. Honey School platform maintainers must recheck the package and advisory scope before any further use. Actual drivers, other artifacts and all other CVEs remain subject to the full gate.

## Coverage and gate

`scripts/ci/check-jvm-dependencies.sh` is the supported entry point. The shared Gradle init script in `backend/gradle/dependency-security.init.gradle` applies the plugin in an isolated classloader so application plugin dependencies cannot replace scanner dependencies. Normal test/package commands are unaffected; every checked-in JVM Jenkins publication path explicitly runs the security entry point first. Adding only a dependency to `check` would not cover those pipelines.

The full entry point discovers JVM projects instead of maintaining an allowlist. A module selector scans the selected project and recursively referenced project dependencies, plus build-logic. Every resolvable configuration is included, covering compileOnly through compileClasspath, runtime, test and tool dependencies; buildscript classpaths are also scanned. Inventory resolution is strict and accounts for empty configurations. Included builds are scanned explicitly rather than assumed to participate in the backend aggregate.

The full-backend Jenkins job reserves a 1.5 GiB Gradle heap inside a 3 GiB
container for aggregate dependency inventory and scanning. A heap exhaustion
or incomplete inventory is a failed gate, not vulnerability clearance;
module-specific jobs keep their separately bounded resources.

An unsuppressed CVSS score >= 7.0 fails verification unless an explicit, unexpired risk acceptance covers the exact CVE, Maven PURL/version and build/module, or the owner-authorized runtime-scope policy proves the exact finding is outside server runtime. Lower-severity and unscored findings remain in reports for review. Dependency resolution errors, advisory update failures and analysis errors fail verification; they are not a clean scan. There is no CI bypass or broad suppression baseline. Confirmed vulnerabilities with compatible fixes are remediated regardless of severity. Unavailable or incompatible fixes remain documented as unresolved; only an explicit bounded owner acceptance may temporarily permit release.

## Temporary accepted risks

The project owner authorized release on 2026-09-08 while awaiting compatible fixes for CVE-2026-53914 (Kotlin tooling) and CVE-2026-62380 (Keycloak Netty). `backend/gradle/dependency-security-accepted-risks.json` lists only the already scanned package versions and build/module scopes, with owner, approval, reason, evidence and expiry **2026-10-08 00:00 UTC**. A changed version, new module scope or different CVE is not automatically accepted. No automatic renewal is permitted. Check upstream releases during dependency maintenance and release preparation; replace the affected dependency and remove its exception when a compatible fix is verified.

These are unresolved accepted risks, not false positives. Raw OWASP HTML/JSON still contain them. The required `dependencySecurity` aggregate enforces the CVSS >= 7 threshold after successful analysis, strict report completion and exact acceptance matching. The scanner's built-in finding threshold is delegated to this aggregate (11 internally); analysis errors still fail at the scanner. Calling `dependencyCheckAnalyze` alone is not publication verification. `gate.json` records the threshold, policy hash, accepted and blocking findings; the runner reports `passed-with-accepted-risks` whenever an exception was used. Expired or malformed policy cannot silently allow release. The policy file participates in existing all-JVM affected-target routing.

## Data and reports

The runner uses a unique writable database per invocation and refreshes it before any analysis. An optional cache seed is copied, never opened concurrently for writing. With a key it uses the NVD API; without one it uses the official NVD JSON 2.0 feeds and rejects modified-feed metadata older than 48 hours or dated in the future. Dependency-Check keeps the KEV analyzer enabled and passes `kev.url` to the update task with the CISA-published GitHub mirror by default to avoid CI egress blocks on `www.cisa.gov`; set `DEPENDENCY_SECURITY_KEV_URL` only to another approved CISA mirror when operating policy requires it. Update time and feed provenance accompany the reports. CI binds a Jenkins secret; local runs accept an environment variable or ignored raw key file. Keys are never passed as command arguments, sourced as code or written to reports.

Reports are under `backend/build/reports/dependency-security/<run-id>/`: status/revision/timestamps, build-logic and backend `coverage.json`, and HTML/JSON scanner reports per project. `inventory` explicitly reports `inventory-only`; it does not establish vulnerability clearance. Jenkins must archive nonempty reports during the successful security stage before publication, and archives available failure reports in `post/always`. Report directories and files are readable across the Gradle and Jenkins container UIDs; advisory databases retain private permissions. Missing final status or a nonzero exit means an incomplete/failed run, never clearance. Local outputs and databases stay under ignored build directories.

Before inventory hashes production classpaths, Gradle builds the project-owned
runtime artifacts on which those classpaths depend. This matters in a fresh CI
checkout, where internal JARs do not yet exist; missing hashes still block
outside-runtime classification. The fresh-inventory regression test verifies
that a clean multi-project build produces and hashes its local runtime JAR.

## Remediation evidence

The current local remediation record is [2026-09-08 evidence](security/dependency-remediation-2026-09-08.md), including remaining blockers.

For each confirmed finding, record advisory ID, package coordinates, direct/transitive dependency path, modules/configurations, original and fixed resolved versions, upstream advisory link and post-update verification. Prefer coordinated maintenance BOM/framework updates. Validate API contracts, affected tests and packaging after updates. For Keycloak compileOnly findings, check the pinned server runtime; changing provider compilation dependencies alone does not remediate the deployed server.

False-positive suppressions, if needed, require exact finding/artifact scope, evidence, an owner and expiry. They must not hide a confirmed vulnerability. The checked-in suppression file contains exact Maven PURL/CVE entries for OpenTelemetry Go/JavaScript misidentification and the observed Spring Framework CVEs misassigned to the exact Gradle dependency-management plugin version. Additional exact entries distinguish Spring Tools IDE from Boot loader tools and reject incorrect Kotlin pre-1.4.21 version matching. Every entry has an owner, supporting evidence and UTC expiry; the runner rejects broad or undocumented entries. Native .NET and JavaScript analyzers are disabled because this verification covers JVM dependencies, including JAR contents, rather than other ecosystems.

Operational commands, credentials provisioning and CI activation procedures belong to [the infra runbook](../../playsay-infra/docs/runbook.md#jvm-dependency-security). Local implementation does not execute remote CI or deploy dependency updates.

## Kotlin tooling renewal — 2026-10-14

On 2026-10-14 the owner explicitly renewed only CVE-2026-53914 for one calendar month after the official upstream check. The unchanged exact artifact/build/module matrix is valid until 2026-11-14 00:00 UTC (03:00 MSK). Latest Detekt alpha.6 still embeds affected Kotlin 2.4.10; application Kotlin 2.4.20 does not replace tool-owned compilers. CVE-2026-62380 remains expired; frontend acceptance retains its separate scope and deadline. Evidence: docs/security/jvm-risk-renewal-2026-10-14.md. Fresh scans and all other gates remain mandatory; this risk renewal does not authorize production promotion.

The two existing exact false-positive rules for dependency-management-plugin 1.1.7 and Spring Boot loader-tools 4.0.8 were independently revalidated and renewed through the same UTC deadline. Their artifact and advisory sets are unchanged. Other suppressions are not renewed. This is separate from accepting the unresolved Kotlin vulnerability.

## Keycloak upgrade candidate — 2026-10-14

The owner authorized combined DEV/PROD delivery, but the Keycloak 26.8.1 candidate is not publication-ready until native acceptance and the Netty 4.1.139 security-release discrepancy are resolved. Provider compile/test security clearance does not replace inspection of the server image. See [candidate scope, findings and gates](security/keycloak-upgrade-2026-10-14.md). The expired CVE-2026-62380 acceptance is removed after verifying its specific remediation in the candidate runtime; the additional vendor security fixes are still an open gate.

## Sources

- [OWASP Gradle plugin](https://github.com/dependency-check/dependency-check-gradle)
- [Scanner configuration](https://dependency-check.github.io/DependencyCheck/dependency-check-gradle/configuration.html)
- [Official feed support and caveats](https://dependency-check.github.io/DependencyCheck/data/mirrornvd.html)

## Outside server runtime — owner policy 2026-10-14

Components proven absent from server runtime do not block release under the owner instruction recorded in AGENTS.md. Full coverage, fresh advisory updates and raw findings remain mandatory. Exact scope and inventory evidence are recorded separately as `gate.json.outsideRuntime`; this is not risk renewal, false-positive suppression or remediation. Unknown scope, runtime presence or missing evidence fails closed. The current exact Docker transport/Keycloak rule, packaged runtime checks and optimized startup boundary are documented in [the candidate evidence](security/keycloak-upgrade-2026-10-14.md#outside-server-runtime). Existing Kotlin acceptance and other gates remain unchanged.

For exact direct build-logic artifacts, the runner first resolves the selected
backend modules and their production classpaths in the same private run. A
classification requires the recorded artifact hash, PURL, advisory and all
reported build-logic configuration references to match; each selected runtime
classpath, including Keycloak's `serverRuntime`, must be complete and contain
neither the coordinate nor the bytes. Missing or ambiguous inventory blocks
classification. Every application Boot JAR checks its actual nested JARs
against those exact build-only hashes, and the custom Keycloak image checks
the packaged server and provider. The image's hash list must match the scope
policy; the scanner enforces this before publication and the runtime-scope
tests verify the boundary logic. The current
[stack-upgrade evidence](security/2026-11-03-stack-upgrade-local.md#jvm-build-only-boundary)
retains the candidate-specific inventories and explains the limits.

## Kotlin compiler and Gradle plugin runtime boundary

DEV gateway build 288 reported eleven CVE-2026-53914 rows for the new `:api-gateway:mcp-server` module. Its archived backend coverage has ten compiler artifacts matching the existing Kotlin rules by hash and configuration. None of those ten occurs in a selected runtime classpath or in the 189 nested libraries of the local gateway archive. The remaining `kotlin-reflect:2.3.21` appeared in the module runtime graph. The module now selects the Kotlin plugin's 2.4.20 reflection dependency, matching the packaged gateway. Recheck the full inventory and gate on each build.

Jenkins gateway builds 248 and 249 reported 83 blocking rows in backend and 16 in build-logic on 2026-11-20. They reference 15 distinct artifacts. The gateway archive contained 188 nested libraries. None matched those artifacts by name or SHA-256. The nine runtime classpaths in the gateway build also contained none of the reported hashes. A separate inventory of all backend modules identified the projects and Kotlin compiler configurations in the policy.

For each new build, the gate verifies the advisory, exact Maven package and file hash, and the complete set of configuration references for each project. Kotlin ABI validation and compiler tools can appear in the explicitly listed tool configurations. The dependency-management plugin and its build dependencies have separate references in the Gradle plugin build. The gate compares every selected server runtime by both coordinate and hash. Keycloak also checks its server dependencies. A production classpath match, an incomplete inventory, or a new reference keeps the finding blocking. The Boot JAR and Keycloak image builds verify the package hashes again. Raw advisories remain in the scan reports.

The runtime images retain the Temurin Ubuntu system libraries. The container download stage installs the official Temurin 25.0.5.1+2 JRE and verifies the published SHA-256 for each architecture supported by the pinned Ubuntu base. The original 25.0.5+8 JRE directory is removed before copying the verified archive. This closes the November 2026 JVM patch gap while the official image tag still ships 25.0.5+8. Remove the download stage when a pinned official image supplies the patched or newer JRE and passes the same checks.

### Classroom DEV Keycloak decision, 20 November 2026

The owner accepted five High OS findings for the current classroom/materials DEV candidate, conditional on successful full scans for all its other affected components. The reviewed Keycloak 26.8.2 base is `quay.io/keycloak/keycloak@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3`. CVE-2026-91403 matches `java-21-openjdk-headless 1:21.0.13.1.2-1.2.el9`. CVE-2026-119373, CVE-2026-119374, CVE-2026-119379 and CVE-2026-119586 match `sqlite-libs 3.34.1-11.el9_8`. These are unresolved runtime findings.

Retain the full dependency, image and blocking reports, the five matched rows, the exact source and image digests for this delivery. Review all other affected components' successful candidate scans before merging the platform PR into develop. The Keycloak check binds the DEV merge to its original develop parent, the reviewed Keycloak source tree and the candidate branch content. Only the candidate scan and this single DEV merge are eligible.

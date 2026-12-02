import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const testDir = dirname(fileURLToPath(import.meta.url));
const launcher = readFileSync(resolve(testDir, "run-production-liquibase-job.sh"), "utf8");
const checker = readFileSync(resolve(testDir, "check-production-schema-convergence.sh"), "utf8");
const manifest = JSON.parse(readFileSync(resolve(testDir, "production-database-workloads.json"), "utf8"));

test("production migration launcher is operator-only and fixed to the production boundary", () => {
  assert.match(launcher, /namespace="playsay-prod"/);
  assert.match(launcher, /release\/\[0-9\]\[0-9\]\.\[0-9\]\[0-9\]\[0-9\]\.\[0-9\]\[0-9\]/);
  assert.match(launcher, /PLAYSAY_PRODUCTION_MIGRATION_CONFIRM/);
  assert.match(launcher, /APPLY:\$release_ref:\$module_name/);
  assert.match(launcher, /Module, changelog directory, and database Secret are not an approved production workload/);
  assert.match(launcher, /vocabulary-service:backend\/vocabulary-service\/src\/main\/resources\/db\/changelog:playsay-app-db/);
  assert.doesNotMatch(launcher, /playsay-dev|dev-kubeconfig|jenkins/);
});

test("production launcher requires the exact clean release changelog even when Git history is unchanged", () => {
  assert.match(launcher, /Checkout HEAD does not match \$release_ref/);
  assert.match(launcher, /git diff --quiet "\$release_ref" -- "\$changelog_dir"/);
  assert.match(launcher, /git status --porcelain --untracked-files=all -- "\$changelog_dir"/);
  assert.match(launcher, /Schema convergence blocked; pending changesets/);
});

test("production update compares an exact reviewed pending set and proves convergence", () => {
  assert.match(launcher, /liquibase \$common_args validate/);
  assert.match(launcher, /EXPECTED_PENDING_FILE/);
  assert.match(launcher, /diff -u \/tmp\/expected-pending\.txt \/tmp\/actual-pending\.txt/);
  assert.match(launcher, /Pending changesets differ from the reviewed inventory; update blocked/);
  assert.match(launcher, /Post-update schema status is converged: 0 pending changesets/);
  assert.match(launcher, /Schema convergence blocked; pending changesets/);
  assert.match(launcher, /exit 42/);
  assert.match(launcher, /exit 43/);
  assert.match(launcher, /exit 44/);
});

test("production launcher preserves changelog identity and never reads or prints Secret values", () => {
  assert.match(launcher, /cp -RL \/changelog-source\/backend \/changelog\//);
  assert.match(launcher, /--arg path "\$changelog_dir\/\$relative_path"/);
  assert.match(launcher, /secretKeyRef/);
  assert.doesNotMatch(launcher, /kubectl[^\n]*get secret|base64 -d|echo[^\n]*PLAYSAY_DB_PASSWORD/);
  assert.match(launcher, /automountServiceAccountToken: false/);
  assert.match(launcher, /backoffLimit: 0/);
  assert.match(launcher, /activeDeadlineSeconds: 600/);
  assert.match(launcher, /trap cleanup EXIT\n/);
  assert.match(launcher, /trap 'cleanup; trap - EXIT; exit 143' HUP INT TERM/);
  assert.match(launcher, /cleanup\nmkdir -p "\$manifest_dir"/);
  assert.match(launcher, /production schema \$migration_action failed or found drift/);
});

test("production workload manifest covers every enabled database-backed workload", () => {
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.namespace, "playsay-prod");
  assert.deepEqual(
    manifest.workloads.map(({ module }) => module),
    [
      "api-gateway",
      "registration-service",
      "email-service",
      "ai-tutor-service",
      "vocabulary-service",
      "keyboard-service",
      "worksheet-import-service",
    ],
  );
  for (const workload of manifest.workloads) {
    assert.match(workload.changelogDir, /^backend\/[a-z0-9-]+\/src\/main\/resources\/db\/changelog$/);
    assert.match(workload.dbSecret, /^playsay-(?:app|keyboard|worksheet-import)-db$/);
  }
});

test("pre-promotion checker runs status for every declared workload", () => {
  assert.match(checker, /production-database-workloads\.json/);
  assert.match(checker, /\.workloads\[\]/);
  assert.match(checker, /"\$launcher" status "\$module_name" "\$changelog_dir" "\$db_secret" "\$release_ref" \\\n\s+<\/dev\/null/);
  assert.match(checker, /launcher="\$script_dir\/run-production-liquibase-job\.sh"/);
  assert.doesNotMatch(checker, /SCHEMA_CHECK_LAUNCHER/);
  assert.match(checker, /schema-converged for \$release_ref/);
});

// Behavioral checks: run a copy of the checker next to a fake launcher and manifest.
function sandbox(launcherBody) {
  const dir = mkdtempSync(join(tmpdir(), "schema-check-"));
  copyFileSync(resolve(testDir, "check-production-schema-convergence.sh"), join(dir, "check-production-schema-convergence.sh"));
  writeFileSync(join(dir, "production-database-workloads.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "run-production-liquibase-job.sh"), `#!/bin/sh\nset -eu\nmodule="$2"\nstate="${dir}/state"\n${launcherBody}\n`);
  chmodSync(join(dir, "run-production-liquibase-job.sh"), 0o755);
  mkdirSync(join(dir, "state"));
  return dir;
}

function runChecker(dir, env = {}) {
  return spawnSync("sh", [join(dir, "check-production-schema-convergence.sh"), "release/01.008.03"], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 60000,
  });
}

// The fake launcher records concurrency and leaves a marker that its own cleanup trap removes.
const trackingLauncher = `
touch "$state/running-$module"
trap 'rm -f "$state/running-$module" "$state/job-$module"' EXIT
trap 'rm -f "$state/running-$module" "$state/job-$module"; trap - EXIT; exit 143' HUP INT TERM
touch "$state/job-$module"
now=$(ls "$state" | grep -c '^running-' || true)
max=$(cat "$state/max" 2>/dev/null || echo 0)
[ "$now" -le "$max" ] || echo "$now" > "$state/max"
echo "$module" >> "$state/started"
sleep "\${FAKE_SLEEP:-0.3}"
case " \${FAKE_PENDING:-} " in *" $module "*) echo "Schema convergence blocked; pending changesets"; exit 42 ;; esac
case " \${FAKE_HANG:-} " in *" $module "*) i=0; while [ "$i" -lt 300 ]; do sleep 0.1; i=$((i + 1)); done ;; esac
echo "Schema converged: 0 pending changesets."
`;

test("parallel checker reports every workload in manifest order and respects the limit", () => {
  const dir = sandbox(trackingLauncher);
  const result = runChecker(dir, { PLAYSAY_SCHEMA_CHECK_PARALLELISM: "4" });
  assert.equal(result.status, 0, result.stderr);
  const order = [...result.stdout.matchAll(/Checking production schema convergence for (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(order, manifest.workloads.map(({ module }) => module));
  assert.match(result.stdout, /All 7 declared production database workloads are schema-converged for release\/01\.008\.03 \(parallelism 4/);
  const max = Number(readFileSync(join(dir, "state", "max"), "utf8"));
  assert.ok(max > 1 && max <= 4, `observed concurrency ${max}`);
  assert.deepEqual(readdirSync(join(dir, "state")).filter((f) => f.startsWith("job-")), []);
});

test("parallelism 1 keeps the previous sequential behaviour", () => {
  const dir = sandbox(trackingLauncher);
  const result = runChecker(dir, { PLAYSAY_SCHEMA_CHECK_PARALLELISM: "1", FAKE_SLEEP: "0.05" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(Number(readFileSync(join(dir, "state", "max"), "utf8")), 1);
});

test("one pending workload blocks promotion and is named", () => {
  const dir = sandbox(trackingLauncher);
  const result = runChecker(dir, { FAKE_PENDING: "email-service" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Production schema convergence blocked for release\/01\.008\.03/);
  assert.match(result.stderr, /Failed or not converged: email-service/);
  assert.doesNotMatch(result.stdout, /All \d+ declared production database workloads are schema-converged/);
});

test("workloads after a failure are reported as not checked", () => {
  const dir = sandbox(trackingLauncher);
  const result = runChecker(dir, { PLAYSAY_SCHEMA_CHECK_PARALLELISM: "1", FAKE_SLEEP: "0.05", FAKE_PENDING: "api-gateway" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Not checked after the failure: registration-service email-service ai-tutor-service vocabulary-service keyboard-service worksheet-import-service/);
  assert.deepEqual(readFileSync(join(dir, "state", "started"), "utf8").trim().split("\n"), ["api-gateway"]);
});

test("interrupt stops launched checks and lets each launcher clean up", async () => {
  const dir = sandbox(trackingLauncher);
  const child = spawn("sh", [join(dir, "check-production-schema-convergence.sh"), "release/01.008.03"], {
    env: { ...process.env, FAKE_HANG: manifest.workloads.map(({ module }) => module).join(" ") },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise((done) => setTimeout(done, 1500));
  assert.ok(readdirSync(join(dir, "state")).some((f) => f.startsWith("job-")), "launchers should be running");
  child.kill("SIGTERM");
  const code = await new Promise((done) => child.on("exit", (status) => done(status)));
  assert.notEqual(code, 0);
  assert.match(stderr, /interrupted; launched checks were stopped and cleaned up/);
  assert.deepEqual(readdirSync(join(dir, "state")).filter((f) => f.startsWith("job-")), []);
});

test("invalid parallelism is rejected before any check starts", () => {
  for (const value of ["0", "x", "8"]) {
    const dir = sandbox(trackingLauncher);
    const result = runChecker(dir, { PLAYSAY_SCHEMA_CHECK_PARALLELISM: value });
    assert.equal(result.status, 2);
    assert.equal(existsSync(join(dir, "state", "started")), false);
  }
});

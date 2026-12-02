import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = dirname(fileURLToPath(import.meta.url));
const platformRoot = resolve(testDir, "../..");
const modulePipelines = [
  "Jenkinsfile.ai-tutor-service",
  "Jenkinsfile.api-gateway",
  "Jenkinsfile.collaboration-service",
  "Jenkinsfile.email-service",
  "Jenkinsfile.keyboard-backend",
  "Jenkinsfile.keyboard-frontend",
  "Jenkinsfile.keycloak",
  "Jenkinsfile.media-service",
  "Jenkinsfile.game-adapter-service",
  "Jenkinsfile.payment-service",
  "Jenkinsfile.registration-service",
  "Jenkinsfile.vocabulary-service",
  "Jenkinsfile.web-app",
];

for (const pipelineName of ["Jenkinsfile.web-app", "Jenkinsfile.keyboard-frontend"]) {
  test(`${pipelineName} reserves build memory and leaves headroom above the Node heap`, () => {
    const pipeline = readFileSync(resolve(platformRoot, pipelineName), "utf8");
    const node = pipeline.match(/- name: node\n([\s\S]*?)(?=    - name: kaniko)/)?.[1];
    assert.ok(node, "frontend-build Node container is missing");
    const heap = Number(node.match(/--max-old-space-size=(\d+)/)?.[1]);
    const request = Number(node.match(/requests:\s*\n\s*cpu: [^\n]+\n\s*memory: (\d+)Gi/)?.[1]) * 1024;
    const limit = Number(node.match(/limits:\s*\n\s*cpu: [^\n]+\n\s*memory: (\d+)Gi/)?.[1]) * 1024;
    assert.ok(heap >= 3072, "frontend build needs a 3 GiB Node heap");
    assert.ok(request >= 3072, "the CI scheduler must reserve build memory");
    assert.ok(limit >= heap + 1536, "Node and esbuild need bounded native headroom");
  });
}

test("module pipelines route numeric release branches to prod only", () => {
  for (const pipelineName of modulePipelines) {
    const pipeline = readFileSync(resolve(platformRoot, pipelineName), "utf8");

    const prodRouting = pipeline.match(/DEPLOY_TO_PROD = \(env\.CI_BRANCH ==~ ([^\n]+)/)?.[1] ?? "";
    assert.match(prodRouting, /release\\\//, pipelineName);
    assert.match(prodRouting, /\[0-9\]/, pipelineName);
    assert.match(pipeline, /env\.INFRA_BRANCH = env\.DEPLOY_TO_PROD == 'true' \? env\.CI_BRANCH : 'develop'/, pipelineName);
    assert.doesNotMatch(
      pipeline,
      /^\s*INFRA_BRANCH\s*=\s*'develop'\s*$/m,
      `${pipelineName} must not let Declarative Pipeline reset the computed release branch between stages`,
    );
    assert.match(pipeline, /stage\('Build image archive'\)[\s\S]*?env\.SCAN_IMAGE == 'true'/, pipelineName);
    assert.match(pipeline, /stage\('Scan image'\)[\s\S]*?env\.SCAN_IMAGE == 'true'/, pipelineName);
    assert.match(pipeline, /stage\('Update environment image reference'\)[\s\S]*?env\.DEPLOY_IMAGE == 'true'/, pipelineName);

    const devRouting = pipeline.match(/env\.DEPLOY_TO_DEV = \(([\s\S]*?)\n          \)\.toString\(\)/)?.[1] ?? "";
    assert.doesNotMatch(devRouting, /release\//, pipelineName);
  }
});

test("release routing never grants Jenkins production cluster credentials", () => {
  for (const pipelineName of modulePipelines) {
    const pipeline = readFileSync(resolve(platformRoot, pipelineName), "utf8");
    assert.doesNotMatch(pipeline, /prod-kubeconfig|playsay-prod/, pipelineName);
    assert.match(pipeline, /KUBECONFIG = credentials\('dev-kubeconfig'\)/, pipelineName);
    assert.match(
      pipeline,
      /assert-current-branch-head\.sh && CHART_NAME=/,
      `${pipelineName} must not update GitOps from a stale branch head`,
    );
  }
});

test("image update helper pins dev and prod digests and matches release branches", () => {
  const helper = readFileSync(resolve(platformRoot, "scripts/ci/update-environment-image.sh"), "utf8");
  const routedHelper = readFileSync(resolve(platformRoot, "scripts/ci/update-routed-image-reference.sh"), "utf8");
  assert.match(helper, /\^release\/\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/);
  assert.match(helper, /if \[ "\$INFRA_BRANCH" != "\$CI_BRANCH" \]/);
  assert.match(helper, /\^sha256:\[0-9a-f\]\{64\}\$/);
  assert.match(helper, /\.image\.digest = strenv\(IMAGE_DIGEST\)/);
  assert.match(helper, /helm-charts\/\*\/values-prod\.yaml/);
  assert.match(helper, /argocd-apps\/prod\/current-release\.txt/);
  assert.match(helper, /START_DIR="\$\(pwd\)"/);
  assert.match(helper, /cd "\$START_DIR"\s+rm -rf "\$WORK_DIR"\s+echo "Infra push race/);
  assert.match(routedHelper, /Missing image digest produced by Kaniko/);
  assert.match(routedHelper, /IMAGE_DIGEST=.*image-digest\.txt/);
  assert.match(routedHelper, /game-adapter-service/);
});

test("release candidate lifecycle preserves a manual production gate", () => {
  const dispatcher = readFileSync(resolve(platformRoot, "Jenkinsfile.dispatcher"), "utf8");
  const prepare = readFileSync(resolve(platformRoot, "scripts/ci/prepare-release-candidate.sh"), "utf8");
  const finalize = readFileSync(resolve(platformRoot, "scripts/ci/finalize-release-candidate.sh"), "utf8");

  assert.match(dispatcher, /ACCEPTED_DEV_COMMIT/);
  assert.match(dispatcher, /git merge-base --is-ancestor/);
  assert.match(dispatcher, /does not contain accepted dev commit/);
  assert.match(prepare, /status: building/);
  assert.match(prepare, /acceptedDevCommit/);
  assert.match(prepare, /argocd-apps\/prod\/current-release\.txt/);
  assert.match(prepare, /yq -o=json -I=0 '\.image'.*!= "null"/);
  assert.match(prepare, /\.image = load\(strenv\(BASE_VALUES_FILE\)\)\.image/);
  assert.match(prepare, /yq -o=json -I=0 '\.build'.*!= "null"/);
  assert.match(prepare, /\.build = load\(strenv\(BASE_VALUES_FILE\)\)\.build/);
  assert.match(prepare, /previous_status.*!= "ready"/);
  assert.match(prepare, /RELEASE_AFFECTED_TARGETS=/);

  assert.match(finalize, /manifest_status.*"building"/);
  assert.match(finalize, /acceptedDevCommit/);
  assert.match(finalize, /validate-release-source\.sh/);
  assert.match(finalize, /\.build\.commit/);
  assert.match(finalize, /Unaffected chart .* changed image\/build metadata/);
  assert.match(
    finalize,
    /helm repo add bitnami "\$repository" --force-update/,
  );
  assert.match(finalize, /Unsupported Helm dependency repository/);
  assert.match(finalize, /helm template/);
  assert.match(finalize, /\.status = "ready"/);
  assert.doesNotMatch(`${prepare}\n${finalize}`, /prod-kubeconfig|kubectl/);
});

test("image update retry reclones from a stable working directory after a push race", () => {
  const sandbox = mkdtempSync(resolve(tmpdir(), "playsay-image-update-test-"));
  const stableSandbox = realpathSync(sandbox);
  const binDir = resolve(sandbox, "bin");
  const pushCountFile = resolve(sandbox, "push-count");
  mkdirSync(binDir);

  writeFileSync(
    resolve(binDir, "git"),
    `#!/bin/sh
set -eu
command="$1"
shift
case "$command" in
  ls-remote)
    [ "$PWD" = "$EXPECTED_START_DIR" ] || {
      echo "ls-remote ran outside the stable workspace: $PWD" >&2
      exit 91
    }
    exit 0
    ;;
  clone)
    while [ "$#" -gt 1 ]; do shift; done
    mkdir -p "$1/helm-charts/web-app"
    : > "$1/helm-charts/web-app/values-dev.yaml"
    exit 0
    ;;
  diff)
    exit 1
    ;;
  push)
    count=0
    [ ! -f "$PUSH_COUNT_FILE" ] || count="$(cat "$PUSH_COUNT_FILE")"
    count=$((count + 1))
    printf '%s\\n' "$count" > "$PUSH_COUNT_FILE"
    [ "$count" -gt 1 ]
    ;;
  *)
    exit 0
    ;;
esac
`,
  );
  writeFileSync(resolve(binDir, "yq"), "#!/bin/sh\nexit 0\n");
  chmodSync(resolve(binDir, "git"), 0o755);
  chmodSync(resolve(binDir, "yq"), 0o755);

  try {
    const result = spawnSync("sh", [resolve(platformRoot, "scripts/ci/update-environment-image.sh")], {
      cwd: sandbox,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        EXPECTED_START_DIR: stableSandbox,
        PUSH_COUNT_FILE: pushCountFile,
        DEPLOY_ENVIRONMENT: "dev",
        INFRA_REPO: "https://example.invalid/playsay-infra.git",
        INFRA_BRANCH: "develop",
        GITHUB_USER: "test",
        GITHUB_TOKEN: "test",
        CHART_VALUES_FILE: "helm-charts/web-app/values-dev.yaml",
        BUILD_LABEL: "web-dev-999",
        BUILD_NUMBER: "999",
        CI_BRANCH: "develop",
        BUILD_LABEL_PREFIX: "dev",
        GIT_COMMIT: "0123456789abcdef0123456789abcdef01234567",
        GIT_COMMIT_SHORT: "0123456789ab",
        IMAGE_DIGEST: `sha256:${"a".repeat(64)}`,
        CREATE_INFRA_TAG: "false",
      },
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(readFileSync(pushCountFile, "utf8").trim(), "2");
    assert.match(result.stdout, /Infra push race for web-dev-999; retrying 1\/5/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("image publication occurs only after the security gate", () => {
  const publisher = readFileSync(resolve(platformRoot, "scripts/ci/publish-scanned-image.sh"), "utf8");
  assert.match(publisher, /scanned\.sha256/);
  assert.match(publisher, /if \[ "\$DEPLOY_TO_DEV" = true \]/);
  assert.match(publisher, /"\$CRANE_BIN" tag "\$\{IMAGE_REPOSITORY\}@\$\{remote_digest\}" dev/);
});

for (const pipelineName of ["Jenkinsfile.web-app", "Jenkinsfile.keyboard-frontend"]) {
  test(`${pipelineName} requests the browser smoke container only where the smoke can run`, () => {
    const pipeline = readFileSync(resolve(platformRoot, pipelineName), "utf8");
    const definition = pipeline.match(/def smokeContainer = \(params\.BRANCH_NAME \?: 'develop'\)\.trim\(\)\.startsWith\('release\/'\) \? '' : '''([\s\S]*?)'''/);
    assert.ok(definition, "smoke container must be omitted for numeric release branches");
    assert.match(definition[1], /^\n    - name: smoke\n/);
    assert.match(definition[1], /requests:\s*\n\s*cpu: [^\n]+\n\s*memory: 512Mi/);
    const podYaml = pipeline.match(/yaml """([\s\S]*?)"""/)?.[1] ?? "";
    assert.match(podYaml, /\n\$\{smokeContainer\}\n  volumes:\n/);
    assert.doesNotMatch(podYaml, /- name: smoke\n/, "the pod template must not declare the smoke container directly");
    for (const stage of pipeline.matchAll(/stage\('([^']+)'\) \{\n\s*when \{\n\s*expression \{ ([^\n]+) \}[\s\S]*?(?=\n    stage\(|\n  post)/g)) {
      if (/container\('smoke'\)/.test(stage[0])) {
        assert.match(stage[2], /env\.DEPLOY_TO_DEV == 'true'/, `${stage[1]} must stay dev-only`);
      }
    }
  });
}

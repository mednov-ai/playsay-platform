import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const platformRoot = resolve(scriptDir, "../..");
const infraRoot = process.env.PLAY_SAY_INFRA_ROOT ?? resolve(platformRoot, "../playsay-infra");
const dispatcher = readFileSync(resolve(platformRoot, "Jenkinsfile.dispatcher"), "utf8");
const webhookDispatchJobXmlPath = resolve(infraRoot, "jenkins/jobs/playsay-platform-dispatch-webhook.xml");
const developDispatchJobXmlPath = resolve(infraRoot, "jenkins/jobs/playsay-platform-dispatch-develop.xml");
const releaseDispatchJobXmlPath = resolve(infraRoot, "jenkins/jobs/playsay-platform-dispatch-release.xml");

test("develop caps even a webhook request for four jobs at two, while release honors its override", () => {
  assert.match(dispatcher, /MAX_PARALLEL_MODULE_JOBS must be between 1 and 4/);
  assert.match(dispatcher, /def dev = env\.CI_BRANCH == 'develop'/);
  assert.match(dispatcher, /requestedParallelism = maxParallelText\.toInteger\(\)/);
  assert.match(dispatcher, /maxParallelModuleJobs = dev \? Math\.min\(requestedParallelism, 2\) : requestedParallelism/);
});

test("dispatcher runs downstream jobs in bounded batches and aggregates their results", () => {
  assert.match(dispatcher, /def gatewayJob = 'playsay-api-gateway-develop'/);
  assert.match(dispatcher, /def webJob = 'playsay-web-app-develop'/);
  assert.match(dispatcher, /if \(dev && jobs\.contains\(gatewayJob\)\) \{\s*jobBatches << \[gatewayJob\]/);
  assert.match(dispatcher, /jobsToGroup = dev \? jobs\.findAll \{ it != gatewayJob && it != webJob \} : jobs/);
  assert.match(dispatcher, /if \(!jobsToGroup\.isEmpty\(\)\) \{\s*jobBatches\.addAll\(jobsToGroup\.collate\(maxParallelModuleJobs\)\)/);
  assert.match(dispatcher, /if \(dev && jobs\.contains\(webJob\)\) \{\s*jobBatches << \[webJob\]/);
  assert.match(dispatcher, /batchResults = parallel branches/);
  assert.match(dispatcher, /wait: true, propagate: false/);
  assert.match(dispatcher, /Downstream module job results:/);
  assert.match(dispatcher, /Downstream module job failures:/);
  assert.doesNotMatch(dispatcher, /catch \(err\)/);
});

test(
  "the webhook and release keep a four-job default and develop defaults to two",
  {
    skip:
      !existsSync(webhookDispatchJobXmlPath) ||
      !existsSync(developDispatchJobXmlPath) ||
      !existsSync(releaseDispatchJobXmlPath),
  },
  () => {
    for (const [dispatchJobXmlPath, expectedDefault] of [
      [webhookDispatchJobXmlPath, "4"],
      [developDispatchJobXmlPath, "2"],
      [releaseDispatchJobXmlPath, "4"],
    ]) {
      const dispatchJobXml = readFileSync(dispatchJobXmlPath, "utf8");
      const parameter = dispatchJobXml.match(/<name>MAX_PARALLEL_MODULE_JOBS<\/name>\s*<description>[^<]*<\/description>\s*<defaultValue>([^<]+)<\/defaultValue>/);
      assert.equal(parameter?.[1], expectedDefault);
      assert.match(dispatchJobXml, /Maximum downstream module jobs/);
      assert.match(dispatchJobXml, /<name>ACCEPTED_DEV_COMMIT<\/name>/);
    }
  },
);

test(
  "one webhook router feeds triggerless internal dispatchers with independent concurrency",
  {
    skip:
      !existsSync(webhookDispatchJobXmlPath) ||
      !existsSync(developDispatchJobXmlPath) ||
      !existsSync(releaseDispatchJobXmlPath),
  },
  () => {
    const webhookXml = readFileSync(webhookDispatchJobXmlPath, "utf8");
    const developXml = readFileSync(developDispatchJobXmlPath, "utf8");
    const releaseXml = readFileSync(releaseDispatchJobXmlPath, "utf8");

    assert.match(webhookXml, /<tokenCredentialId>github-webhook-token<\/tokenCredentialId>/);
    assert.match(
      webhookXml,
      /\^refs\/heads\/\(develop\|release\/\[0-9\]\{2\}\\\.\[0-9\]\{3\}\\\.\[0-9\]\{2\}\) /,
    );
    assert.match(webhookXml, /playsay-platform-dispatch-develop/);
    assert.match(webhookXml, /playsay-platform-dispatch-release/);
    assert.match(webhookXml, /string\(name: 'ACCEPTED_DEV_COMMIT', value: acceptedDevCommit\)/);

    assert.match(developXml, /<abortPrevious>true<\/abortPrevious>/);
    assert.match(releaseXml, /<abortPrevious>false<\/abortPrevious>/);
    for (const internalXml of [developXml, releaseXml]) {
      assert.doesNotMatch(internalXml, /GenericTrigger/);
      assert.doesNotMatch(internalXml, /tokenCredentialId/);
      assert.match(internalXml, /<triggers\/>/);
    }
  },
);

test("dispatcher validates CI-only changes and brackets release builds with candidate stages", () => {
  assert.doesNotMatch(dispatcher, /disableConcurrentBuilds\(\)/);
  assert.match(dispatcher, /VALIDATION_SUITES/);
  assert.match(dispatcher, /validate-ci-contracts\.sh/);
  assert.match(dispatcher, /stage\('Prepare release candidate'\)/);
  assert.match(dispatcher, /prepare-release-candidate\.sh/);
  assert.match(dispatcher, /stage\('Finalize release candidate'\)/);
  assert.match(dispatcher, /finalize-release-candidate\.sh/);
});

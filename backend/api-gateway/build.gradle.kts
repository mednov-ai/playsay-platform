plugins {
    id("playsay.jpa-service-conventions")
}

// CVE-2026-118028: Spring Boot 4.1.2 still manages the affected Tomcat 11.0.27.
extra["tomcat.version"] = "11.0.30"

// CVE-2026-59414: Spring Boot 4.1.2 still ships the affected spring-boot-security.
dependencyManagement {
    dependencies {
        dependency("org.springframework.boot:spring-boot-security:4.1.3")
    }
}

dependencies {
    implementation(project(":api-gateway:mcp-server"))
    implementation(project(":integration-support"))
    implementation(project(":openai-support"))
    implementation(project(":contracts:email-internal-contract"))
    implementation(project(":contracts:media-internal-contract"))
    implementation(project(":contracts:registration-internal-contract"))
    implementation(project(":contracts:payment-internal-contract"))
    implementation(project(":contracts:worksheet-import-internal-contract"))
    testImplementation(project(":architecture-testkit"))
    implementation("org.springframework.boot:spring-boot-starter-actuator")
    implementation("org.springframework.boot:spring-boot-starter-data-jpa")
    implementation("org.springframework.boot:spring-boot-starter-jdbc")
    implementation("org.springframework.boot:spring-boot-starter-jackson")
    implementation("org.springframework.boot:spring-boot-starter-oauth2-resource-server")
    implementation("org.springframework.boot:spring-boot-starter-security")
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    implementation("org.springframework.boot:spring-boot-starter-websocket")
    runtimeOnly("io.micrometer:micrometer-registry-prometheus")
    implementation("com.fasterxml.jackson.datatype:jackson-datatype-jsr310")
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin")
    implementation("com.networknt:json-schema-validator:1.5.9")
    implementation("com.nimbusds:nimbus-jose-jwt")
    implementation("nl.martijndwars:web-push:5.1.2") {
        // The application uses PushService, which uses Apache's client. PushAsyncService is unused.
        exclude(group = "org.asynchttpclient", module = "async-http-client")
    }
    implementation("org.apache.httpcomponents:httpasyncclient:4.1.5")
    implementation("org.bouncycastle:bcprov-jdk18on:1.85.2")
    implementation("org.bitbucket.b_c:jose4j:0.9.6")
    implementation("org.jsoup:jsoup:1.24.1")
    implementation("org.apache.pdfbox:pdfbox:3.0.8")
    implementation("org.springframework.boot:spring-boot-starter-liquibase")
    implementation("org.springdoc:springdoc-openapi-starter-webmvc-api:3.0.3")
    implementation(platform("software.amazon.awssdk:bom:2.44.12"))
    implementation("software.amazon.awssdk:s3")
    runtimeOnly("org.postgresql:postgresql")
    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.jetbrains.kotlin:kotlin-test-junit5")
    testRuntimeOnly("com.h2database:h2")
}

tasks.withType<Test> {
    inputs.property("regionalRoutingHelmMatrix", providers.environmentVariable("REGIONAL_ROUTING_HELM_MATRIX").orElse(""))
    if (providers.gradleProperty("lowMemoryTests").isPresent) {
        // CI passes -PtestForks to match the CPUs of its build container; each fork keeps the 512m heap.
        maxParallelForks = providers.gradleProperty("testForks").map(String::toInt).getOrElse(1)
        forkEvery = 8
        maxHeapSize = "512m"
        // A rebuilt revision must run its tests again, for example after a flaky failure.
        outputs.doNotCacheIf("CI test runs always execute") { true }
    }
}

tasks.register<Test>("exportOpenApi") {
    group = "documentation"
    description = "Exports the api-gateway OpenAPI contract to contracts/openapi.yaml."
    useJUnitPlatform()
    testClassesDirs = sourceSets["test"].output.classesDirs
    classpath = sourceSets["test"].runtimeClasspath
    filter {
        includeTestsMatching("com.playsay.gateway.OpenApiExportTest")
    }
    systemProperty("playsay.openapi.export", "true")
    systemProperty(
        "playsay.openapi.output",
        rootProject.layout.projectDirectory.file("../contracts/openapi.yaml").asFile.absolutePath,
    )
}

val verifyWorksheetImportGeneratedClient = tasks.register<Exec>("verifyWorksheetImportGeneratedClient") {
    group = "contract verification"
    description = "Verifies the checked-in worksheet-import gateway client matches the internal OpenAPI contract."
    workingDir(rootProject.layout.projectDirectory.dir(".."))
    commandLine("node", "scripts/contracts/generate-worksheet-import-client.mjs", "--check")
}

// Keep the gateway CI quality gates on the sources moved into the embedded server.
tasks.named<SourceTask>("detektMain") {
    source("mcp-server/src/main/kotlin")
}

tasks.named("test") {
    dependsOn(":api-gateway:mcp-server:test")
}

tasks.named("check") {
    dependsOn(verifyWorksheetImportGeneratedClient)
}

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
    implementation(project(":integration-support"))
    implementation(project(":openai-support"))
    testImplementation(project(":architecture-testkit"))
    implementation("org.springframework.boot:spring-boot-starter-actuator")
    implementation("org.springframework.boot:spring-boot-starter-data-jpa")
    implementation("org.springframework.boot:spring-boot-starter-oauth2-resource-server")
    implementation("org.springframework.boot:spring-boot-starter-security")
    implementation("org.springframework.boot:spring-boot-starter-validation")
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    implementation("org.springframework.boot:spring-boot-starter-websocket")
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin")
    implementation("com.fasterxml.jackson.datatype:jackson-datatype-jsr310")
    implementation("org.liquibase:liquibase-core")
    implementation(platform("software.amazon.awssdk:bom:2.44.12"))
    implementation("software.amazon.awssdk:s3")
    runtimeOnly("org.postgresql:postgresql")
    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.springframework.security:spring-security-test")
    testRuntimeOnly("com.h2database:h2")
}

// Bound the complete CI suite so retained Spring contexts cannot exhaust its pod.
tasks.withType<Test>().configureEach {
    if (providers.gradleProperty("lowMemoryTests").isPresent) {
        maxParallelForks = 1
        forkEvery = 8
        maxHeapSize = "384m"
    }
}

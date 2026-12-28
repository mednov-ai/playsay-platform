plugins {
    id("playsay.jpa-service-conventions")
}

// CVE-2026-118028: Spring Boot 4.1.2 still manages the affected Tomcat 11.0.27.
extra["tomcat.version"] = "11.0.30"

dependencies {
    implementation(project(":integration-support"))
    implementation(project(":contracts:email-internal-contract"))
    implementation(project(":contracts:registration-internal-contract"))
    testImplementation(project(":architecture-testkit"))
    implementation("org.springframework.boot:spring-boot-starter-actuator")
    implementation("org.springframework.boot:spring-boot-starter-data-jpa")
    implementation("org.springframework.boot:spring-boot-starter-jackson")
    implementation("org.springframework.boot:spring-boot-starter-validation")
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    implementation("com.fasterxml.jackson.datatype:jackson-datatype-jsr310")
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin")
    implementation("org.liquibase:liquibase-core")
    runtimeOnly("org.postgresql:postgresql")
    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.jetbrains.kotlin:kotlin-test-junit5")
    testRuntimeOnly("com.h2database:h2")
}
tasks.processTestResources {
    from("../../contracts/registration-password-policy.json")
}

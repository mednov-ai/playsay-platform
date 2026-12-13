import org.springframework.boot.gradle.plugin.SpringBootPlugin

plugins {
    id("playsay.kotlin-conventions")
    id("org.jetbrains.kotlin.plugin.spring")
}

dependencies {
    implementation(platform(SpringBootPlugin.BOM_COORDINATES))
    implementation(kotlin("reflect"))
    implementation(project(":integration-support"))
    implementation(project(":contracts:registration-internal-contract"))
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin")
    implementation("org.springframework:spring-context")
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework:spring-webmvc")
    implementation("org.springframework.security:spring-security-config")
    implementation("org.springframework.security:spring-security-web")
    implementation("org.springframework.security:spring-security-oauth2-resource-server")
    implementation("org.springframework.security:spring-security-oauth2-jose")
    implementation("io.micrometer:micrometer-core")
    // The hosting gateway supplies the Servlet API at runtime.
    compileOnly("org.apache.tomcat.embed:tomcat-embed-core") { isTransitive = false }
    compileOnly("io.swagger.core.v3:swagger-annotations-jakarta:2.2.55")

    testImplementation(project(":architecture-testkit"))
    testImplementation(kotlin("test-junit5"))
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

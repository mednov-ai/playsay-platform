package com.playsay.gateway.mcp

import com.playsay.architecture.KotlinSpringModuleArchitecture
import com.playsay.architecture.KotlinSpringModuleArchitectureConfig
import com.playsay.architecture.KotlinSpringModuleArchitectureTest
import kotlin.test.Test
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class McpArchitectureTest : KotlinSpringModuleArchitectureTest() {
    @Test
    fun serverClasspathDoesNotRequireTheGatewayApplication() {
        val loader = javaClass.classLoader
        assertNull(loader.getResource("com/playsay/gateway/ApiGatewayApplication.class"))
        assertNull(loader.getResource("com/playsay/gateway/repo/AppUserRepo.class"))
        assertNotNull(loader.getResource("mcp/market-day.html"))
        assertNotNull(loader.getResource("mcp/magic-flashlight.html"))
    }

    override val architecture = KotlinSpringModuleArchitecture(
        KotlinSpringModuleArchitectureConfig(
            basePackage = "com.playsay.gateway.mcp",
            applicationFile = "", // Embedded library. The only launcher belongs to api-gateway.
            allowedTopLevelPackages = setOf("client", "config", "controller", "dto", "error", "port", "repo", "service"),
            controllerForbiddenTypes = setOf("Repo", "Repository", "ServiceClient", "McpStore"),
            forbiddenPackageDependencies = KotlinSpringModuleArchitectureConfig.defaultForbiddenPackageDependencies + mapOf(
                "port" to setOf("repo", "service", "controller", "client", "config"),
                "repo" to setOf("service", "controller", "client"),
                "client" to setOf("service", "controller", "repo"),
            ),
        ),
    )
}

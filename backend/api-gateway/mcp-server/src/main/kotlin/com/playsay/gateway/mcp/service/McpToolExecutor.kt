package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.playsay.gateway.mcp.dto.McpTeacher
import com.playsay.gateway.mcp.error.problem
import org.springframework.stereotype.Service

@Service
class McpToolExecutor internal constructor(
    private val access: McpAccess,
    private val store: McpStore,
    private val games: McpGames,
    private val catalog: McpCatalogTools,
    private val lessons: McpLessons,
) {
    fun requiresCommandId(name: String) = McpTools.all.getValue(name).write

    fun execute(actor: McpTeacher, name: String, args: JsonNode, reauthenticate: () -> McpTeacher): Any {
        val tool = McpTools.all[name] ?: problem("UNKNOWN_TOOL")
        if (!actor.identity.scopes.containsAll(tool.permissions)) access.deny()
        tool.validate(args)
        val action = {
            catalog.invoke(actor.owner, name, args) ?: games.invoke(actor, name, args) ?: lessons.invoke(actor, name, args)
        }
        if (!tool.write) return action()
        return store.write(actor, name, args, {
            val fresh = reauthenticate()
            if (fresh != actor) access.deny()
            catalog.reauthorize(fresh.owner, name, args)
            lessons.reauthorize(fresh, name, args)
        }, action)
    }
}

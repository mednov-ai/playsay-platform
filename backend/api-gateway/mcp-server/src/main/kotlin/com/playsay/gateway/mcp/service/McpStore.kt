package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.playsay.gateway.mcp.dto.McpTeacher
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpAccounts
import com.playsay.gateway.mcp.repo.McpRepository
import java.util.UUID
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

data class PrivateEntry(val id: UUID, val kind: String, val body: ObjectNode, val version: Long)
@Service
class McpStore internal constructor(
    internal val repository: McpRepository,
    private val mapper: ObjectMapper,
    private val accounts: McpAccounts,
) {
    fun insert(owner: UUID, kind: String, payload: Any): UUID {
        val id=UUID.randomUUID()
        repository.insert(id,owner,kind,mapper.writeValueAsString(payload))
        return id
    }

    fun read(owner: UUID, id: UUID, kind: String?=null, lock: Boolean=false): PrivateEntry {
        val row=repository.read(owner,id,lock) ?: problem("NOT_FOUND")
        if(kind!=null && kind!=row["kind"]) problem("NOT_FOUND")
        return PrivateEntry(id,row["kind"].toString(),mapper.readTree(row["payload"].toString()) as ObjectNode,(row["version"] as Number).toLong())
    }

    fun update(owner: UUID, row: PrivateEntry) {
        if(repository.update(owner,row.id,row.body.toString(),row.version)!=1) problem("VERSION_CONFLICT")
    }

    fun lockOwner(owner:UUID)=accounts.lockOwner(owner)
    fun saveConsent(owner:UUID,id:UUID,enabled:Boolean)=repository.saveConsent(owner,id,enabled)
    fun consent(owner:UUID,id:UUID)=repository.consent(owner,id)

    private fun canonical(node: JsonNode): Any = when {
        node.isObject -> node.properties().asSequence().associate { it.key to canonical(it.value) }.toSortedMap()
        node.isArray -> node.map(::canonical)
        else -> node
    }

    @Transactional
    fun write(actor: McpTeacher, operation: String, args: JsonNode, recheck: () -> Unit, action: () -> Any): Any {
        val id=args.uuid("commandId")
        val hash=sha256(mapper.writeValueAsBytes(canonical(args)))
        accounts.lockOwner(actor.owner)
        val old=repository.replay(actor.owner,operation,id)
        if(old!=null) {
            if(old["digest"]!=hash) problem("COMMAND_CONFLICT")
            recheck()
            return mapper.readTree(old["result"].toString())
        }
        val value=action()
        recheck()
        repository.record(actor.owner,operation,id,hash,mapper.writeValueAsString(value),actor.identity.id)
        return value
    }
}

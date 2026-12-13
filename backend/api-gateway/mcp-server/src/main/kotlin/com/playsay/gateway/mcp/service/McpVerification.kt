package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.playsay.gateway.mcp.client.McpSyncClient
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.error.problem
import java.util.UUID
import org.springframework.beans.factory.annotation.Value
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate

/** The queue retains only a private candidate reference and probes, never an access credential. */
@Component
class McpVerification(
    private val store:McpStore,
    private val tx:TransactionTemplate,
    private val validator:McpSyncClient,
    @param:Value("\${HS_MCP_ENABLED:false}") private val enabled:Boolean,
) {
    private val busy=java.util.concurrent.atomic.AtomicBoolean(false)

    @Scheduled(fixedDelay=2000)
    fun dispatch() {
        if (!enabled || !busy.compareAndSet(false,true)) return
        Thread.ofVirtual().name("mcp-game-validator").start {
            try { poll() } finally { busy.set(false) }
        }
    }

    fun poll() {
        if(!enabled) return
        val task=tx.execute {
            val result=store.repository.nextVerification()
                ?: return@execute null
            val owner=result["owner_id"] as UUID
            val operation=store.read(owner,result["id"] as UUID,"verification")
            store.repository.workState(operation.id,"RUNNING")
            operation.body.put("state","RUNNING")
            store.update(owner,operation)
            owner to operation
        } ?: return
        val (owner,job)=task
        val id=job.body.uuid("candidateId")
        var state="PASSED"
        val report=try {
            val candidate=store.read(owner,id,"candidate")
            if(candidate.body.text("operationId")!=job.id.toString()) problem("SUPERSEDED")
            val html=candidate.body.text("html")
            val result=validator.request(mapOf("operation" to "verify","html" to html,"probes" to job.body.path("probes")))
            if(result.text("sha256")!=sha256(html.toByteArray()) || result.text("validatorVersion")!=SYNC_RULES) problem("VALIDATOR_MISMATCH")
            result
        } catch(e:Exception) {
            state="FAILED"
            job.body.put("code",(e as? ToolProblem)?.code ?: "SYNC_FAILED")
            null
        }
        tx.executeWithoutResult {
            val current=store.read(owner,job.id,"verification",true)
            if(current.version!=job.version+1) return@executeWithoutResult
            val row=store.read(owner,id,"candidate",true)
            if(row.body.text("operationId")!=job.id.toString()) state="SUPERSEDED"
            else if(report!=null) {
                row.body.set<JsonNode>("report",report)
                store.update(owner,row)
                job.body.put("sha256",report.text("sha256")).put("validatorVersion",SYNC_RULES)
            }
            current.body.setAll<JsonNode>(job.body.put("state",state))
            store.update(owner,current)
            store.repository.workState(job.id,"DONE")
        }
    }
}

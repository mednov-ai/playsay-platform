package com.playsay.gateway.mcp.repo

import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

@Repository
internal class McpRepository(private val jdbc:JdbcTemplate) {
    fun insert(id:UUID,owner:UUID,kind:String,payload:String) =
        jdbc.update("INSERT INTO mcp_private(id,owner_id,kind,payload,updated_at) VALUES(?,?,?,?,?)",
            id,owner,kind,payload,Timestamp.from(Instant.now()))

    fun read(owner:UUID,id:UUID,lock:Boolean):Map<String,Any?>? {
        val sql="SELECT kind,payload,version FROM mcp_private WHERE owner_id=? AND id=?"+if(lock) " FOR UPDATE" else ""
        return jdbc.queryForList(sql,owner,id).singleOrNull()
    }

    fun update(owner:UUID,id:UUID,payload:String,version:Long) =
        jdbc.update("UPDATE mcp_private SET payload=?,version=version+1,updated_at=? WHERE id=? AND owner_id=? AND version=?",
            payload,Timestamp.from(Instant.now()),id,owner,version)

    fun consent(owner:UUID,id:UUID) = jdbc.queryForList(
        "SELECT auto_publish FROM mcp_consent WHERE connection_id=? AND owner_id=?",id,owner,
    ).firstOrNull()?.get("auto_publish")==true

    fun saveConsent(owner:UUID,id:UUID,enabled:Boolean) {
        jdbc.update("DELETE FROM mcp_consent WHERE owner_id=? AND connection_id=?",owner,id)
        if(enabled) jdbc.update("INSERT INTO mcp_consent(owner_id,connection_id,auto_publish) VALUES(?,?,TRUE)",owner,id)
    }

    fun replay(owner:UUID,operation:String,id:UUID)=jdbc.queryForList(
        "SELECT digest,result FROM mcp_command WHERE owner_id=? AND operation=? AND command_id=?",owner,operation,id,
    ).singleOrNull()

    fun record(owner:UUID,operation:String,id:UUID,digest:String,result:String,connection:UUID)=
        jdbc.update("INSERT INTO mcp_command(owner_id,operation,command_id,digest,result,connection_id,created_at) VALUES(?,?,?,?,?,?,?)",
            owner,operation,id,digest,result,connection,Timestamp.from(Instant.now()))

    fun removeUpload(owner:UUID,id:UUID)=jdbc.update("DELETE FROM mcp_private WHERE owner_id=? AND id=? AND kind='upload'",owner,id)
    fun expireUnusedPreviews(before: Instant) = jdbc.update(
        "DELETE FROM mcp_private WHERE kind='schedule' AND version=1 AND created_at<=?", Timestamp.from(before),
    )

    fun expireUploads(before:Instant)=jdbc.update("DELETE FROM mcp_private WHERE kind='upload' AND created_at<=?",Timestamp.from(before))
    fun nextVerification()=jdbc.queryForList("""SELECT owner_id,id FROM mcp_private WHERE kind='verification'
        AND (work_state='PENDING' OR (work_state='RUNNING' AND updated_at<?))
        ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED""",Timestamp.from(Instant.now().minusSeconds(90))).firstOrNull()

    fun workState(id:UUID,state:String)=jdbc.update("UPDATE mcp_private SET work_state=? WHERE id=?",state,id)

}

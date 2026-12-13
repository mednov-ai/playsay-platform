package com.playsay.keycloak.mcp;

import jakarta.ws.rs.*;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.Provider;
import java.sql.*;
import java.time.Clock;
import java.util.*;
import java.util.concurrent.Semaphore;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;

@Provider
public final class McpTokenResource {
    private static final Semaphore SLOTS=new Semaphore(12);
    private final KeycloakSession session;
    public McpTokenResource(KeycloakSession session) { this.session=session; }

    static boolean allowed(RealmModel realm, String op, String credential) {
        if(credential==null || credential.length()<24) return false;
        var client=realm.getClientByClientId(op.equals("verify") ? "hs-mcp-verifier" : "hs-mcp-manager");
        return client!=null && client.isEnabled() && !client.isPublicClient() && client.isServiceAccountsEnabled()
            && client.validateSecret(credential);
    }

    private static String env(String name) {
        var value=System.getenv("HS_MCP_"+name);
        if(value==null || value.isBlank()) throw new IllegalStateException();
        return value;
    }

    private static Response reply(int status,Object value) {
        return Response.status(status).header("Cache-Control","no-store").entity(value).build();
    }

    @POST @Path("{operation:issue|list|rotate|revoke|purge|verify}")
    @Consumes("application/json") @Produces("application/json")
    public Response invoke(@PathParam("operation") String op, @HeaderParam("X-HS-Client-Secret") String credential,
                           TokenLedger.Command command) {
        var realm=session.getContext().getRealm();
        if(!"true".equals(System.getenv("HS_MCP_ENABLED")) || !realm.getName().equals(System.getenv("HS_MCP_REALM"))
            || !allowed(realm,op,credential)) return reply(404,null);
        if(command==null) return reply(400,null);
        if(!SLOTS.tryAcquire()) return reply(503,null);
        try {
            var keys=new HashMap<String,byte[]>();
            for(String pair:env("KEYS").split(",")) {
                String[] parts=pair.split(":",2);
                keys.put(parts[0],Base64.getDecoder().decode(parts[1]));
            }
            String binding=env("ENVIRONMENT")+":"+realm.getName()+":honeyschool-mcp";
            var props=new Properties();
            props.setProperty("user",env("DB_USER"));
            props.setProperty("password",env("DB_PASSWORD"));
            props.setProperty("connectTimeout","2");
            props.setProperty("socketTimeout","4");
            try(Connection db=DriverManager.getConnection(env("DB_URL"),props)) {
                db.setAutoCommit(false);
                var ledger=new TokenLedger(db,Clock.systemUTC(),binding,env("KEY_VERSION"),keys,sub -> {
                    var user=session.users().getUserById(realm,sub);
                    var role=realm.getRole("TEACHER");
                    return user!=null && user.isEnabled() && role!=null && user.hasRole(role);
                });
                try {
                    Object result="verify".equals(op) ? ledger.verify(command.token()) : ledger.manage(op,command);
                    db.commit();
                    if (result instanceof TokenLedger.Result receipt && receipt.secret()==null)
                        return reply(200,Map.of("item",receipt.item()));
                    return reply(200,result);
                } catch(Exception failure) {
                    db.rollback();
                    throw failure;
                }
            }
        } catch(TokenLedger.Denied failure) {
            return reply(failure.status,null);
        } catch(SQLException ex) {
            return reply("23505".equals(ex.getSQLState()) ? 409 : 503,null);
        } catch(Exception ex) {
            return reply(503,null);
        } finally { SLOTS.release(); }
    }
}

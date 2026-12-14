package com.playsay.keycloak.mcp;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import java.sql.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.keycloak.models.*;

class TokenLedgerTest {
    private final String url="jdbc:h2:mem:"+UUID.randomUUID()+";MODE=PostgreSQL";
    private Connection db;
    private Instant time=Instant.parse("2028-02-29T11:00:00Z");
    private boolean allowed=true;
    private final Map<String,byte[]> keys=Map.of("1",new byte[32],"2",new byte[40]);
    private TokenLedger ledger() { return ledger(db,"prod","1"); }
    private TokenLedger ledger(Connection connection,String env,String key) {
        return new TokenLedger(connection,Clock.fixed(time,ZoneOffset.UTC),env,key,keys,s->allowed && s.equals("teacher"));
    }
    private TokenLedger.Command command(UUID id) {
        return new TokenLedger.Command("teacher","admin",UUID.randomUUID(),id,1,"Codex",Set.of("catalog:read"),null);
    }
    @BeforeEach void setup() throws Exception {
        db=DriverManager.getConnection(url);
        try(var sql=getClass().getResourceAsStream("/mcp/001.sql"); var statement=db.createStatement()) {
            for(String part:new String(sql.readAllBytes()).split(";")) if(!part.isBlank()) statement.execute(part);
        }
        db.setAutoCommit(false);
    }
    @AfterEach void close() throws Exception { db.close(); }
    @Test void organizationAndPicturesAreIndependentGrants() throws Exception {
        for (var scopes : List.of(Set.of("catalog:read"), Set.of("catalog:read", "catalog:organize"),
                Set.of("catalog:read", "catalog:organize", "catalog:images"))) {
            var cmd = new TokenLedger.Command("teacher", "admin", UUID.randomUUID(), null, 1, "Catalog", scopes, null);
            var result = (TokenLedger.Result) ledger().manage("issue", cmd);
            db.commit();
            assertEquals(scopes, ledger().verify(result.secret()).scopes());
        }
    }
    @Test void scheduleRightsAreIndependentAndNeverAddedOnRotation() throws Exception {
        for (var scope : List.of("catalog:read", "schedule:read", "schedule:create", "schedule:reschedule", "schedule:cancel")) {
            var cmd = new TokenLedger.Command("teacher", "admin", UUID.randomUUID(), null, 1, "School", Set.of(scope), null);
            var result = (TokenLedger.Result) ledger().manage("issue", cmd);
            db.commit();
            assertEquals(Set.of(scope), ledger().verify(result.secret()).scopes());
            var replacement = (TokenLedger.Result) ledger().manage("rotate", command(result.item().id()));
            db.commit();
            assertEquals(Set.of(scope), ledger().verify(replacement.secret()).scopes());
        }
    }

    @Test void issuerScopeAndYear() throws Exception {
        var cmd=command(null);
        var issued=(TokenLedger.Result)ledger().manage("issue",cmd);
        db.commit();
        var token=issued.secret();
        assertNull(((TokenLedger.Result)ledger().manage("issue",cmd)).secret());
        assertFalse(ledger().list("teacher").toString().contains(token));
        try(var rs=db.createStatement().executeQuery("select verifier from hs_mcp_token")) {
            assertTrue(rs.next()); assertEquals(64,rs.getString(1).length()); assertNotEquals(token,rs.getString(1));
        }
        assertEquals("teacher",ledger(db,"prod","2").verify(token).subject());
        assertThrows(TokenLedger.Denied.class,()->ledger(db,"dev","1").verify(token));
        assertThrows(TokenLedger.Denied.class,()->ledger().verify(token.substring(0,42)+"Z".repeat(43)));
        allowed=false;
        assertThrows(TokenLedger.Denied.class,()->ledger().verify(token));
        allowed=true;
        time=Instant.parse("2029-02-28T10:59:59.999Z");
        assertEquals(issued.item().expiresAt(),ledger().verify(token).expiresAt());
        time=time.plusMillis(1);
        assertThrows(TokenLedger.Denied.class,()->ledger().verify(token));
    }
    @Test void rollbackAndIndependentRevocation() throws Exception {
        var first=(TokenLedger.Result)ledger().manage("issue",command(null));
        var second=(TokenLedger.Result)ledger().manage("issue",command(null));
        db.commit();
        var rotate=command(first.item().id());
        ledger().manage("rotate",rotate);
        db.rollback();
        assertNotNull(ledger().verify(first.secret()));
        var third=(TokenLedger.Result)ledger().manage("rotate",rotate);
        db.commit();
        assertThrows(TokenLedger.Denied.class,()->ledger().verify(first.secret()));
        assertNull(((TokenLedger.Result)ledger().manage("rotate",rotate)).secret());
        ledger().manage("revoke",command(third.item().id()));
        assertThrows(TokenLedger.Denied.class,()->ledger().verify(third.secret()));
        assertNotNull(ledger().verify(second.secret()));
        ledger().manage("purge",command(null));
        assertThrows(TokenLedger.Denied.class,()->ledger().verify(second.secret()));
    }
    @Test void competingRotations() throws Exception {
        var first=(TokenLedger.Result)ledger().manage("issue",command(null));
        db.commit();
        Callable<Integer> action=()->{
            try(var conn=DriverManager.getConnection(url)) {
                conn.setAutoCommit(false);
                try {
                    ledger(conn,"prod","1").manage("rotate",command(first.item().id()));
                    conn.commit();
                    return 1;
                } catch(TokenLedger.Denied e) { conn.rollback(); assertEquals(409,e.status); return 0; }
            }
        };
        try(var pool=Executors.newFixedThreadPool(2)) {
            var a=pool.submit(action); var b=pool.submit(action);
            assertEquals(1,a.get()+b.get());
        }
        assertEquals(1,ledger().list("teacher").stream().filter(i->i.status().equals("ACTIVE")).count());
    }
    @Test void clientsAreSeparate() {
        var realm=mock(RealmModel.class);
        var verifier=mock(ClientModel.class);
        var secret=UUID.randomUUID().toString();
        when(realm.getClientByClientId("hs-mcp-verifier")).thenReturn(verifier);
        when(verifier.isEnabled()).thenReturn(true);
        when(verifier.isServiceAccountsEnabled()).thenReturn(true);
        when(verifier.validateSecret(secret)).thenReturn(true);
        assertTrue(McpTokenResource.allowed(realm,"verify",secret));
        assertFalse(McpTokenResource.allowed(realm,"issue",secret));
        assertFalse(McpTokenResource.allowed(realm,"verify",null));
    }
}

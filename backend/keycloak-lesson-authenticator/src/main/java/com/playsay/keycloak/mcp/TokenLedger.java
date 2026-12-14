package com.playsay.keycloak.mcp;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.sql.*;
import java.time.*;
import java.util.*;
import java.util.function.Predicate;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Lives exclusively in Keycloak. Callers must commit before releasing a secret. */
public final class TokenLedger {
    static final Set<String> RIGHTS = Set.of("catalog:read","catalog:organize","catalog:images","context:read","drafts:write","games:publish","lessons:assign",
        "schedule:read", "schedule:create", "schedule:reschedule", "schedule:cancel");
    private static final SecureRandom RANDOM = new SecureRandom();
    private final String binding;
    private final String current;
    private final Map<String,byte[]> keys;
    private final Clock clock;
    private final Predicate<String> teacher;
    private final Connection db;

    TokenLedger(Connection db, Clock clock, String binding, String current, Map<String,byte[]> keys, Predicate<String> teacher) {
        this.db=db;
        this.binding=binding;
        this.clock=clock;
        this.current=current;
        this.keys=keys;
        this.teacher=teacher;
        if (!keys.containsKey(current) || keys.values().stream().anyMatch(k -> k.length < 32))
            throw new IllegalStateException("MCP configuration unavailable");
    }

    public record Command(String subject, String actor, UUID commandId, UUID id, long version,
                   String label, Set<String> scopes, String token) {
        @Override public String toString() { return "MCP command"; }
    }
    public record Info(UUID id, String label, Set<String> scopes, long issuedAt, long expiresAt, Long lastUsed,
                long version, String status) {}
    public record Result(Info item, String secret) {
        @Override public String toString() { return "MCP result"; }
    }
    public record Identity(UUID id, String subject, String binding, Set<String> scopes, long expiresAt) {}
    static final class Denied extends RuntimeException {
        final int status;
        Denied(int status) { this.status=status; }
    }

    private PreparedStatement prepare(String sql, Object... args) throws SQLException {
        var ps=db.prepareStatement(sql);
        ps.setQueryTimeout(3);
        for(int n=0;n<args.length;n++) ps.setObject(n+1,args[n]);
        return ps;
    }

    private int update(String sql, Object... args) throws SQLException {
        try(var ps=prepare(sql,args)) { return ps.executeUpdate(); }
    }

    private Info info(ResultSet rs) throws SQLException {
        long expires=rs.getLong("expires");
        String state=rs.getObject("revoked")!=null ? "REVOKED" : clock.millis()>=expires ? "EXPIRED" : "ACTIVE";
        return new Info(rs.getObject("id",UUID.class),rs.getString("label"),
                Set.of(rs.getString("permissions").split(",")),rs.getLong("issued"),expires,
                rs.getObject("last_used",Long.class),rs.getLong("version"),state);
    }

    List<Info> list(String subject) throws SQLException {
        try(var ps=prepare("SELECT * FROM hs_mcp_token WHERE binding=? AND owner_id=? ORDER BY issued DESC",binding,subject);
            var rs=ps.executeQuery()) {
            var out=new ArrayList<Info>();
            while(rs.next()) out.add(info(rs));
            return out;
        }
    }

    private Info get(String subject, UUID id) throws SQLException {
        try(var ps=prepare("SELECT * FROM hs_mcp_token WHERE binding=? AND owner_id=? AND id=? FOR UPDATE",binding,subject,id);
            var rs=ps.executeQuery()) {
            if(!rs.next()) throw new Denied(404);
            return info(rs);
        }
    }

    private byte[] mac(String key, String token) throws GeneralSecurityException {
        if(!keys.containsKey(key)) throw new Denied(401);
        Mac hmac=Mac.getInstance("HmacSHA256");
        hmac.init(new SecretKeySpec(keys.get(key),"HmacSHA256"));
        return hmac.doFinal((binding+"|"+token).getBytes(StandardCharsets.UTF_8));
    }

    Object manage(String op, Command c) throws Exception {
        if(c.subject()==null || c.subject().isBlank()) throw new Denied(400);
        if("list".equals(op)) return list(c.subject());
        long now=clock.millis();
        if("purge".equals(op)) {
            update("UPDATE hs_mcp_token SET revoked=?, version=version+1 WHERE binding=? AND owner_id=? AND revoked IS NULL",now,binding,c.subject());
            return Map.of("revoked",true);
        }
        if(!Set.of("issue","rotate","revoke").contains(op) || c.commandId()==null || c.actor()==null || c.actor().isBlank())
            throw new Denied(400);
        String label=Objects.toString(c.label(),"").strip();
        var scopes=new TreeSet<>(c.scopes()==null ? Set.<String>of() : c.scopes());
        String canonical=String.join("|",op,c.subject(),c.actor(),String.valueOf(c.id()),Long.toString(c.version()),scopes.toString(),label);
        String digest=HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(canonical.getBytes(StandardCharsets.UTF_8)));
        try(var ps=prepare("SELECT token_id,digest FROM hs_mcp_command WHERE binding=? AND command_id=?",binding,c.commandId());
            var rs=ps.executeQuery()) {
            if(rs.next()) {
                if(!digest.equals(rs.getString("digest"))) throw new Denied(409);
                return new Result(get(c.subject(),rs.getObject("token_id",UUID.class)),null);
            }
        }
        UUID id=c.id();
        if(!op.equals("issue")) {
            Info old=get(c.subject(),id);
            if(old.version()!=c.version() || old.status().equals("REVOKED")) throw new Denied(409);
            label=old.label();
            scopes=new TreeSet<>(old.scopes());
            if(update("UPDATE hs_mcp_token SET revoked=?, version=version+1 WHERE id=? AND version=? AND revoked IS NULL",now,id,c.version())!=1)
                throw new Denied(409);
        }
        String secret=null;
        if(!op.equals("revoke")) {
            if(!teacher.test(c.subject())) throw new Denied(403);
            if(label.isBlank() || label.length()>100 || label.chars().anyMatch(Character::isISOControl)
                || scopes.isEmpty() || !RIGHTS.containsAll(scopes)) throw new Denied(400);
            id=UUID.randomUUID();
            byte[] random=new byte[32];
            RANDOM.nextBytes(random);
            secret="hsm1."+id+"."+Base64.getUrlEncoder().withoutPadding().encodeToString(random);
            long expires=Instant.ofEpochMilli(now).atZone(ZoneOffset.UTC).plusYears(1).toInstant().toEpochMilli();
            update("INSERT INTO hs_mcp_token(id,binding,owner_id,label,permissions,verifier,key_version,issued,expires) VALUES(?,?,?,?,?,?,?,?,?)",
                id,binding,c.subject(),label,String.join(",",scopes),HexFormat.of().formatHex(mac(current,secret)),current,now,expires);
        }
        update("INSERT INTO hs_mcp_command(binding,command_id,actor,operation,token_id,digest,created) VALUES(?,?,?,?,?,?,?)",
            binding,c.commandId(),c.actor(),op,id,digest,now);
        return new Result(get(c.subject(),id),secret);
    }

    Identity verify(String token) throws Exception {
        if(token==null || !token.matches("hsm1[.][0-9a-f-]{36}[.][A-Za-z0-9_-]{43}")) throw new Denied(401);
        UUID id;
        try { id=UUID.fromString(token.substring(5,41)); } catch(IllegalArgumentException ex) { throw new Denied(401); }
        try(var ps=prepare("SELECT * FROM hs_mcp_token WHERE binding=? AND id=? FOR UPDATE",binding,id);
            var rs=ps.executeQuery()) {
            if(!rs.next() || !MessageDigest.isEqual(mac(rs.getString("key_version"),token), HexFormat.of().parseHex(rs.getString("verifier"))))
                throw new Denied(401);
            var row=info(rs);
            String owner=rs.getString("owner_id");
            if(!row.status().equals("ACTIVE") || row.issuedAt()>clock.millis() || !teacher.test(owner)) throw new Denied(401);
            if(row.lastUsed()==null || clock.millis()-row.lastUsed()>=60000)
                update("UPDATE hs_mcp_token SET last_used=? WHERE id=?",clock.millis(),id);
            return new Identity(id,owner,binding,row.scopes(),row.expiresAt());
        }
    }
}

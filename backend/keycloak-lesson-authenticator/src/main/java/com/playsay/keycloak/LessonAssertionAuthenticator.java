package com.playsay.keycloak;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Map;
import org.keycloak.authentication.AuthenticationFlowContext;
import org.keycloak.authentication.AuthenticationFlowError;
import org.keycloak.authentication.Authenticator;
import org.keycloak.models.KeycloakSession;
import org.keycloak.models.RealmModel;
import org.keycloak.models.UserModel;
import org.keycloak.provider.ProviderConfigProperty;

public final class LessonAssertionAuthenticator implements Authenticator {
    static final String ASSERTION_PARAMETER = "lesson_assertion";
    static final String REMEMBER_ME_NOTE = "remember_me";
    static final String USER_ACCOUNT_KIND = "USER";
    static final String GUEST_ACCOUNT_KIND = "LESSON_GUEST";
    static final String GUEST_KIND_ATTRIBUTE = "playsay_account_kind";
    static final String GUEST_LESSON_ATTRIBUTE = "playsay_lesson_id";
    static final String GUEST_EXPIRES_ATTRIBUTE = "playsay_guest_expires_at";
    static final String GUEST_ROLE = "LESSON_GUEST";

    private final HttpClient httpClient;
    private final ObjectMapper objectMapper;

    public LessonAssertionAuthenticator() {
        this(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build(), new ObjectMapper());
    }

    LessonAssertionAuthenticator(HttpClient httpClient, ObjectMapper objectMapper) {
        this.httpClient = httpClient;
        this.objectMapper = objectMapper;
    }

    @Override
    public void authenticate(AuthenticationFlowContext context) {
        var assertion = context.getHttpRequest().getUri().getQueryParameters().getFirst(ASSERTION_PARAMETER);
        if (assertion == null || assertion.isBlank()) {
            context.attempted();
            return;
        }
        try {
            var config = LessonAssertionAuthenticatorFactory.configuration(context);
            var callback = context.getHttpRequest().getUri().getQueryParameters().getFirst("redirect_uri");
            var clientId = context.getAuthenticationSession().getClient().getClientId();
            var requestBody = objectMapper.writeValueAsString(Map.of(
                "handle", assertion,
                "clientId", clientId,
                "issuer", config.issuer(),
                "callback", callback
            ));
            var response = httpClient.send(
                HttpRequest.newBuilder(URI.create(config.redeemUrl()))
                    .timeout(Duration.ofSeconds(4))
                    .header("Content-Type", "application/json")
                    .header("X-PlaySay-Lesson-Provider-Token", config.providerToken())
                    .POST(HttpRequest.BodyPublishers.ofString(requestBody))
                    .build(),
                HttpResponse.BodyHandlers.ofString()
            );
            if (response.statusCode() != 200) {
                fail(context);
                return;
            }
            var redeemed = objectMapper.readValue(response.body(), RedeemedAssertion.class);
            var accountKind = redeemed.accountKind() == null ? USER_ACCOUNT_KIND : redeemed.accountKind();
            if (!accountKind.equals(config.expectedAccountKind())) {
                fail(context);
                return;
            }
            UserModel user = context.getSession().users().getUserById(context.getRealm(), redeemed.subject());
            if (user == null || !user.isEnabled()) {
                fail(context);
                return;
            }
            var guest = GUEST_ACCOUNT_KIND.equals(accountKind);
            if (guest && !isActiveLessonGuest(context.getRealm(), user)) {
                fail(context);
                return;
            }
            context.setUser(user);
            // Lesson guests never get a remember-me session, regardless of what the redemption reports.
            if (redeemed.rememberMe() && !guest) {
                context.getAuthenticationSession().setAuthNote(REMEMBER_ME_NOTE, "true");
            }
            context.success();
        } catch (Exception ignored) {
            fail(context);
        }
    }

    static boolean isActiveLessonGuest(RealmModel realm, UserModel user) {
        if (!"lesson_guest".equals(user.getFirstAttribute(GUEST_KIND_ATTRIBUTE))) return false;
        var lessonId = user.getFirstAttribute(GUEST_LESSON_ATTRIBUTE);
        var expiresAt = user.getFirstAttribute(GUEST_EXPIRES_ATTRIBUTE);
        if (lessonId == null || lessonId.isBlank() || expiresAt == null) return false;
        try {
            if (Long.parseLong(expiresAt) <= java.time.Instant.now().getEpochSecond()) return false;
        } catch (NumberFormatException invalid) {
            return false;
        }
        var role = realm.getRole(GUEST_ROLE);
        return role != null && user.hasRole(role);
    }

    private static void fail(AuthenticationFlowContext context) {
        context.failure(AuthenticationFlowError.INVALID_CREDENTIALS);
    }

    @Override public void action(AuthenticationFlowContext context) { fail(context); }
    @Override public boolean requiresUser() { return false; }
    @Override public boolean configuredFor(KeycloakSession session, RealmModel realm, UserModel user) { return true; }
    @Override public void setRequiredActions(KeycloakSession session, RealmModel realm, UserModel user) { }
    @Override public void close() { }

    @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown = true)
    record RedeemedAssertion(String subject, boolean rememberMe, String accountKind) { }
}

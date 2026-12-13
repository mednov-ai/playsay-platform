package com.playsay.registration.service

import com.playsay.registration.repo.ManagedStudentInviteRepo
import kotlin.test.Test
import kotlin.test.assertFailsWith
import org.mockito.Mockito.*

class McpLifecycleTest {
    private val keycloak=mock(KeycloakRegistrationClient::class.java)
    private val manager=mock(McpTokenManager::class.java)
    private val invites=mock(ManagedStudentInviteRepo::class.java)
    private val service=KeycloakUserManagementService(keycloak,invites,manager)
    @Test fun revokedBeforeRemoval() {
        doReturn(KeycloakRegistrationUser("teacher",null,true,true,roles=setOf("TEACHER"))).`when`(keycloak).findUserBySubject("teacher")
        service.updateRoles("teacher",setOf("STUDENT"))
        val order=inOrder(keycloak,manager)
        order.verify(manager).purge("teacher")
        order.verify(keycloak).setRealmRoles("teacher",setOf("STUDENT"))
    }

    @Test fun failedPurgeCanBeRepeated() {
        doThrow(IllegalStateException()).doNothing().`when`(manager).purge("teacher")
        assertFailsWith<IllegalStateException> { service.delete("teacher") }
        verify(keycloak,never()).deleteUser("teacher")
        service.delete("teacher")
        verify(keycloak).deleteUser("teacher")
        verify(manager,times(2)).purge("teacher")
    }

    @Test fun suspensionRevokesSessionsAndTokens() {
        service.suspend("teacher")
        verify(keycloak).disableUser("teacher")
        verify(keycloak).revokeAllSessions("teacher")
        verify(manager).purge("teacher")
    }
}

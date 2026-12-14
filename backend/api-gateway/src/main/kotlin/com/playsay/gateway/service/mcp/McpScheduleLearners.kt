package com.playsay.gateway.service.mcp

import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.service.StudentAccessPolicy
import com.playsay.gateway.service.UserProfileStore
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.hasApplicationRole
import java.util.UUID
import org.springframework.stereotype.Service

@Service
internal class McpScheduleLearners(
    private val profiles: UserProfileStore,
    private val policy: StudentAccessPolicy,
    private val users: AppUserRepo,
) {
    fun authorized(owner: UUID, ids: Collection<UUID>) = users.findByIdIn(ids).also { rows ->
        if (rows.size != ids.size || rows.any {
                it.accountKind != "USER" || !it.roles.hasApplicationRole(MetaData.Roles.STUDENT) ||
                    users.hasDeletionIntent(it.keycloakSubject)
            } || !policy.canAccessEveryStudent(owner, ids)) problem("NOT_FOUND")
    }

    // Names are lookup hints only. Never persist one in a preview or select the first match.
    fun selectStudents(owner: UUID, input: ScheduleInput): List<UUID> {
        val hint = input.args.path("participants").firstOrNull { it.has("name") } ?: return input.students()
        hint.only("name")
        val name = hint.path("name").textValue()?.trim()?.takeIf { it.length in 1..100 }
            ?: problem("INVALID_FIELD", "name")
        val visible = profiles.appUserIdsVisibleToTeacher(owner)
        val choices = users.findByIdIn(visible).filter {
            val label = it.displayName?.trim().orEmpty()
            (label.equals(name, true) || label.substringBefore(' ').equals(name, true)) &&
                it.accountKind == "USER" && it.roles.hasApplicationRole(MetaData.Roles.STUDENT) &&
                !users.hasDeletionIntent(it.keycloakSubject) && policy.canAccessEveryStudent(owner, listOf(it.id))
        }.sortedBy { it.id }.mapIndexed { index, user ->
            mapOf("alias" to "L${index + 1}", "studentId" to user.id)
        }
        throw ToolProblem("CLARIFY_SELECTION", "participants", mapOf("choices" to choices))
    }
}

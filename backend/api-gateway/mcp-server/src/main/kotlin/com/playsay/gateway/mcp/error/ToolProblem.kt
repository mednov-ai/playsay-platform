package com.playsay.gateway.mcp.error

class ToolProblem(val code: String, val field: String? = null, val details: Map<String, Any>? = null) : RuntimeException(code)
fun problem(code: String, field: String? = null): Nothing = throw ToolProblem(code,field)

package com.playsay.gateway.mcp.error

class ToolProblem(val code: String, val field: String? = null) : RuntimeException(code)
fun problem(code: String, field: String? = null): Nothing = throw ToolProblem(code,field)

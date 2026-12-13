package com.playsay.gateway.mcp.service

import java.security.MessageDigest
import java.util.HexFormat

internal fun sha256(bytes: ByteArray): String =
    HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))

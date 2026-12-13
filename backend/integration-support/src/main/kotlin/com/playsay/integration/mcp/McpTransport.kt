package com.playsay.integration.mcp

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.security.KeyStore
import java.security.cert.CertificateFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

/** This channel carries credentials. Never follow redirects, log bodies, or retry on transport errors. */
object McpTransport {
    private val client by lazy {
        val builder = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2))
        System.getenv("HS_MCP_CA_PEM")?.takeIf { it.isNotBlank() }?.let { pem ->
            val certificates = CertificateFactory.getInstance("X.509").generateCertificates(pem.byteInputStream())
            require(certificates.isNotEmpty())
            val anchors = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null, null)
                certificates.forEachIndexed { index, certificate -> setCertificateEntry("mcp-$index", certificate) }
            }
            val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
            factory.init(anchors)
            builder.sslContext(SSLContext.getInstance("TLS").apply { init(null, factory.trustManagers, null) })
        }
        builder.build()
    }

    fun post(url: String, key: String, body: ByteArray, registration: Boolean = false): Pair<Int, ByteArray> {
        val uri = URI.create(url)
        require(key.length >= 24 && uri.scheme == "https" && uri.host != null && uri.userInfo == null && uri.query == null)
        val header = if (registration) "X-PlaySay-Service-Token" else "X-HS-Client-Secret"
        val request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(if (registration) 9 else 6))
            .header(header, key).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(body)).build()
        val response = client.send(request, HttpResponse.BodyHandlers.ofByteArray())
        return response.statusCode() to response.body()
    }
}

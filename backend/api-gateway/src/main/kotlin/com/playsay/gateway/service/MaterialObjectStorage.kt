package com.playsay.gateway.service

import java.net.URI
import java.io.OutputStream
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.HexFormat
import software.amazon.awssdk.core.exception.SdkException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider
import software.amazon.awssdk.core.ResponseBytes
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.S3Configuration
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.CreateBucketRequest
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest
import software.amazon.awssdk.services.s3.model.GetObjectRequest
import software.amazon.awssdk.services.s3.model.GetObjectResponse
import software.amazon.awssdk.services.s3.model.HeadBucketRequest
import software.amazon.awssdk.services.s3.model.NoSuchBucketException
import software.amazon.awssdk.services.s3.model.NoSuchKeyException
import software.amazon.awssdk.services.s3.model.PutObjectRequest
import software.amazon.awssdk.services.s3.model.S3Exception

data class MaterialObjectContent(
    val key: String,
    val bytes: ByteArray,
    val contentType: String,
    val contentLength: Long,
)

interface MaterialObjectStorage {
    fun putObject(key: String, bytes: ByteArray, contentType: String)
    fun getObject(key: String): MaterialObjectContent
    fun readAtMost(key: String, maxBytes: Int): ByteArray? = getObject(key).bytes.takeIf { it.size <= maxBytes }
    fun sha256(key: String): String = catalogImageDigest(getObject(key).bytes)
    fun deleteObject(key: String)
}

class MaterialObjectStorageException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)
class MaterialObjectNotFoundException(key: String, cause: Throwable? = null) : RuntimeException("Object not found: $key", cause)

class S3MaterialObjectStorage(
    private val s3Client: S3Client,
    private val bucket: String,
    private val createBucket: Boolean,
) : MaterialObjectStorage {
    private val bucketReady = AtomicBoolean(false)

    override fun readAtMost(key: String, maxBytes: Int): ByteArray? {
        ensureBucket()
        return try {
            // Request at most one extra byte so oversized and truncated sources remain distinguishable.
            val request = GetObjectRequest.builder().bucket(bucket).key(key).range("bytes=0-$maxBytes").build()
            s3Client.getObject(request).use { stream ->
                if ((stream.response().contentLength() ?: 0L) > maxBytes) {
                    stream.abort()
                    null
                } else {
                    stream.readNBytes(maxBytes + 1).takeIf { it.size <= maxBytes }
                }
            }
        } catch (exception: S3Exception) {
            if (exception.statusCode() == 404) throw MaterialObjectNotFoundException(key, exception)
            throw MaterialObjectStorageException("Failed to read material thumbnail source.", exception)
        } catch (exception: SdkException) {
            throw MaterialObjectStorageException("Failed to read material thumbnail source.", exception)
        } catch (exception: java.io.IOException) {
            throw MaterialObjectStorageException("Failed to read material thumbnail bytes.", exception)
        }
    }

    override fun sha256(key: String): String {
        ensureBucket()
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            val request = GetObjectRequest.builder().bucket(bucket).key(key).build()
            s3Client.getObject(request).use { stream ->
                DigestInputStream(stream, digest).transferTo(OutputStream.nullOutputStream())
            }
        } catch (exception: SdkException) {
            throw MaterialObjectStorageException("Failed to hash material object.", exception)
        } catch (exception: java.io.IOException) {
            throw MaterialObjectStorageException("Failed to read material bytes.", exception)
        }
        return HexFormat.of().formatHex(digest.digest())
    }

    override fun putObject(key: String, bytes: ByteArray, contentType: String) {
        ensureBucket()
        try {
            s3Client.putObject(
                PutObjectRequest.builder()
                    .bucket(bucket)
                    .key(key)
                    .contentType(contentType)
                    .contentLength(bytes.size.toLong())
                    .build(),
                RequestBody.fromBytes(bytes),
            )
        } catch (exception: S3Exception) {
            throw MaterialObjectStorageException("Failed to store material object.", exception)
        }
    }

    override fun getObject(key: String): MaterialObjectContent {
        ensureBucket()
        val response: ResponseBytes<GetObjectResponse> = try {
            s3Client.getObjectAsBytes(
                GetObjectRequest.builder()
                    .bucket(bucket)
                    .key(key)
                    .build(),
            )
        } catch (exception: NoSuchKeyException) {
            throw MaterialObjectNotFoundException(key, exception)
        } catch (exception: S3Exception) {
            if (exception.statusCode() == 404) {
                throw MaterialObjectNotFoundException(key, exception)
            }
            throw MaterialObjectStorageException("Failed to read material object.", exception)
        }
        val metadata = response.response()
        return MaterialObjectContent(
            key = key,
            bytes = response.asByteArray(),
            contentType = metadata.contentType() ?: "application/octet-stream",
            contentLength = metadata.contentLength(),
        )
    }

    override fun deleteObject(key: String) {
        ensureBucket()
        try {
            s3Client.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build())
        } catch (exception: S3Exception) {
            throw MaterialObjectStorageException("Failed to delete material object.", exception)
        }
    }

    private fun ensureBucket() {
        if (bucketReady.get()) {
            return
        }
        try {
            s3Client.headBucket(HeadBucketRequest.builder().bucket(bucket).build())
            bucketReady.set(true)
        } catch (exception: NoSuchBucketException) {
            createBucketOrFail(exception)
        } catch (exception: S3Exception) {
            if (exception.statusCode() == 404) {
                createBucketOrFail(exception)
            } else {
                throw MaterialObjectStorageException("Failed to check material object bucket.", exception)
            }
        }
    }

    private fun createBucketOrFail(cause: Throwable) {
        if (!createBucket) {
            throw MaterialObjectStorageException("Material object bucket does not exist.", cause)
        }
        try {
            s3Client.createBucket(CreateBucketRequest.builder().bucket(bucket).build())
            bucketReady.set(true)
        } catch (exception: S3Exception) {
            if (exception.statusCode() == 409) {
                bucketReady.set(true)
                return
            }
            throw MaterialObjectStorageException("Failed to create material object bucket.", exception)
        }
    }
}

class InMemoryMaterialObjectStorage : MaterialObjectStorage {
    private data class StoredObject(
        val bytes: ByteArray,
        val contentType: String,
    )

    private val objects = ConcurrentHashMap<String, StoredObject>()

    override fun putObject(key: String, bytes: ByteArray, contentType: String) {
        objects[key] = StoredObject(bytes.copyOf(), contentType)
    }

    override fun readAtMost(key: String, maxBytes: Int): ByteArray? {
        val stored = objects[key] ?: throw MaterialObjectNotFoundException(key)
        return stored.bytes.takeIf { it.size <= maxBytes }?.copyOf()
    }

    override fun getObject(key: String): MaterialObjectContent {
        val stored = objects[key] ?: throw MaterialObjectNotFoundException(key)
        return MaterialObjectContent(
            key = key,
            bytes = stored.bytes.copyOf(),
            contentType = stored.contentType,
            contentLength = stored.bytes.size.toLong(),
        )
    }

    override fun deleteObject(key: String) {
        objects.remove(key)
    }
}

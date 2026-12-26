package com.nexa.app.network.protocol

import com.nexa.app.domain.model.Post
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Wire-format twin of Post. Kept separate from the domain model so the domain
 * layer stays free of serialization concerns and the wire format can evolve.
 * New optional fields (authorLabel/publicKey/place) are ignored by v0.1 phones
 * and default to null when an old phone sends to a new one.
 */
@Serializable
data class WirePost(
    val id: String,
    val senderId: String,
    val content: String,
    val timestamp: Long,
    val latitude: Double? = null,
    val longitude: Double? = null,
    val ttl: Int,
    val hopCount: Int,
    val version: Int,
    val signature: String? = null,
    val authorLabel: String? = null,
    val publicKey: String? = null,
    val place: String? = null,
)

fun Post.toWire() = WirePost(
    id = id, senderId = senderId, content = content, timestamp = timestamp,
    latitude = latitude, longitude = longitude, ttl = ttl, hopCount = hopCount, version = version,
    signature = signature, authorLabel = authorLabel, publicKey = publicKey, place = place,
)

fun WirePost.toDomain() = Post(
    id = id, senderId = senderId, content = content, timestamp = timestamp,
    latitude = latitude, longitude = longitude, ttl = ttl, hopCount = hopCount, version = version,
    signature = signature, authorLabel = authorLabel, publicKey = publicKey, place = place,
)

object MessageCodec {
    /** Hard cap on inbound payload size: a post is text, never megabytes. */
    const val MAX_PAYLOAD_BYTES = 16 * 1024

    private val json = Json { ignoreUnknownKeys = true }

    fun encode(post: Post): ByteArray = json.encodeToString(post.toWire()).encodeToByteArray()

    fun decode(bytes: ByteArray): Post {
        require(bytes.size <= MAX_PAYLOAD_BYTES) { "payload too large (${bytes.size} bytes)" }
        return json.decodeFromString<WirePost>(bytes.decodeToString()).toDomain()
    }
}

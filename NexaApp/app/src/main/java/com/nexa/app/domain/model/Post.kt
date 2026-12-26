package com.nexa.app.domain.model

import java.util.UUID

/**
 * Core Nexa message/post model — the unit that travels over the mesh.
 * ttl/hopCount drive store-and-forward; senderId + timestamp + content + id
 * are covered by the device signature (see domain.security.CanonicalPayload).
 * hop/ttl are deliberately NOT signed because every relay changes them.
 */
data class Post(
    val id: String = UUID.randomUUID().toString(),
    val senderId: String,
    val content: String,
    val timestamp: Long = System.currentTimeMillis(),
    val latitude: Double? = null,
    val longitude: Double? = null,
    val ttl: Int = DEFAULT_TTL,
    val hopCount: Int = 0,
    val version: Int = 1,
    /** Base64 DER ECDSA (SHA256withECDSA) over CanonicalPayload, or null when unsigned. */
    val signature: String? = null,
    /** Display name the author chose, carried so offline peers can show who wrote it. */
    val authorLabel: String? = null,
    /** Base64 X.509 SPKI of the author's device key. Proves integrity, not identity (server pins keys). */
    val publicKey: String? = null,
    val place: String? = null,
) {
    companion object {
        const val DEFAULT_TTL = 5
        const val MAX_HOP_COUNT = 5
        const val MAX_LENGTH = 1000
    }
}

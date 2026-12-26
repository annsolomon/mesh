package com.nexa.app.domain.security

import com.nexa.app.domain.model.Post

/**
 * ── FUTURE WORK ──────────────────────────────────────────────────────────
 * These interfaces define the seams where real cryptography will be
 * plugged in. For the MVP they are implemented with NO-OP / PLACEHOLDER
 * logic ONLY. Do NOT treat the NoOp* implementations below as secure --
 * they exist so the rest of the codebase already talks to the *interface*
 * and can be upgraded to real crypto later without touching callers.
 *
 * Planned production design:
 *   - Each device generates an asymmetric keypair on first launch.
 *   - MessageSigner signs (id + senderId + content + timestamp) with the
 *     device's private key.
 *   - MessageVerifier checks the signature against a known/pinned public
 *     key for senderId before a message is trusted for relay/display.
 *   - MessageEncryptor/Decryptor wrap payloads for peer-to-peer
 *     confidentiality (e.g. X25519 + AES-GCM), since transport-level
 *     encryption alone is not considered sufficient end-to-end guarantee.
 *
 * IMPORTANT: right now a malicious or buggy peer CAN forge senderId or
 * tamper with content -- Nexa does not yet cryptographically trust
 * anything. Section 11 of the spec explicitly allows placeholders here;
 * this is flagged again in the README under "Known limitations".
 * ──────────────────────────────────────────────────────────────────────────
 */

interface MessageSigner {
    fun sign(post: Post): String
}

interface MessageVerifier {
    fun verify(post: Post): Boolean
}

interface MessageEncryptor {
    fun encrypt(payload: ByteArray, recipientId: String): ByteArray
}

interface MessageDecryptor {
    fun decrypt(payload: ByteArray, senderId: String): ByteArray
}

/** MVP placeholder. Always "signs" successfully. NOT SECURE. */
class NoOpMessageSigner : MessageSigner {
    override fun sign(post: Post): String = "unsigned"
}

/**
 * MVP placeholder. Performs only structural sanity checks (non-empty
 * id/senderId/content, ttl/hopCount within configured bounds). This is
 * NOT cryptographic trust -- see file header.
 */
class NoOpMessageVerifier : MessageVerifier {
    override fun verify(post: Post): Boolean {
        return post.id.isNotBlank() &&
            post.senderId.isNotBlank() &&
            post.content.isNotBlank() &&
            post.ttl in 0..Post.DEFAULT_TTL &&
            post.hopCount in 0..Post.MAX_HOP_COUNT
    }
}

/** MVP placeholder. Payload is passed through unmodified. NOT ENCRYPTED. */
class NoOpMessageEncryptor : MessageEncryptor {
    override fun encrypt(payload: ByteArray, recipientId: String): ByteArray = payload
}

/** MVP placeholder. Payload is passed through unmodified. NOT DECRYPTED. */
class NoOpMessageDecryptor : MessageDecryptor {
    override fun decrypt(payload: ByteArray, senderId: String): ByteArray = payload
}

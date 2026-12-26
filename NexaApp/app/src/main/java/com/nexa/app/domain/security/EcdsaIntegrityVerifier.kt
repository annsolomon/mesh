package com.nexa.app.domain.security

import com.nexa.app.domain.model.Post
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

enum class SignatureState { UNSIGNED, SIGNED_INTACT, TAMPERED }

/**
 * Real cryptographic check for posts that arrive over the mesh.
 *
 * Honest scope: the key travels with the post, so this proves the content was not
 * altered after the author's device signed it (integrity). It does NOT prove who
 * the author is — the cloud does that by pinning each device key on first use
 * (trust-on-first-use) and marking posts VALID / UNKNOWN_KEY / INVALID.
 *
 * Unsigned posts from older app versions are still accepted, and labelled.
 */
class EcdsaIntegrityVerifier(
    private val structural: MessageVerifier = NoOpMessageVerifier(),
) : MessageVerifier {

    override fun verify(post: Post): Boolean =
        structural.verify(post) && post.content.length <= Post.MAX_LENGTH && state(post) != SignatureState.TAMPERED

    fun state(post: Post): SignatureState {
        val sig = post.signature ?: return SignatureState.UNSIGNED
        val key = post.publicKey ?: return SignatureState.UNSIGNED
        if (sig == UNSIGNED_MARKER) return SignatureState.UNSIGNED
        return if (verifySignature(key, CanonicalPayload.of(post), sig)) SignatureState.SIGNED_INTACT else SignatureState.TAMPERED
    }

    companion object {
        const val UNSIGNED_MARKER = "unsigned"

        fun verifySignature(publicKeyB64: String, payload: String, signatureB64: String): Boolean = try {
            val decoder = Base64.getDecoder()
            val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(decoder.decode(publicKeyB64)))
            Signature.getInstance("SHA256withECDSA").run {
                initVerify(key)
                update(payload.toByteArray(Charsets.UTF_8))
                verify(decoder.decode(signatureB64))
            }
        } catch (e: Exception) {
            false
        }
    }
}

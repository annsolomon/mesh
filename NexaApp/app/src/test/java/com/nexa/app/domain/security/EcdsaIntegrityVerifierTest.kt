package com.nexa.app.domain.security

import com.nexa.app.domain.model.Post
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

class EcdsaIntegrityVerifierTest {
    private val verifier = EcdsaIntegrityVerifier()
    private val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    private val pub = Base64.getEncoder().encodeToString(keys.public.encoded)

    private fun signed(post: Post): Post {
        val sig = Signature.getInstance("SHA256withECDSA").run {
            initSign(keys.private)
            update(CanonicalPayload.of(post).toByteArray())
            Base64.getEncoder().encodeToString(sign())
        }
        return post.copy(signature = sig, publicKey = pub)
    }

    @Test
    fun `canonical payload matches the server format`() {
        val p = Post(id = "p1", senderId = "dev-1", content = "hello mesh", timestamp = 1700000000000)
        assertEquals("nexa-post-v1|p1|dev-1|1700000000000|hello mesh", CanonicalPayload.of(p))
    }

    @Test
    fun `intact signed post is accepted`() {
        val p = signed(Post(senderId = "dev-1", content = "water rising at the crossing"))
        assertEquals(SignatureState.SIGNED_INTACT, verifier.state(p))
        assertTrue(verifier.verify(p))
    }

    @Test
    fun `relays may change hop count and ttl without breaking the signature`() {
        val p = signed(Post(senderId = "dev-1", content = "hi"))
        assertTrue(verifier.verify(p.copy(hopCount = 3, ttl = 2)))
    }

    @Test
    fun `tampered content is rejected`() {
        val p = signed(Post(senderId = "dev-1", content = "bridge is fine"))
        val forged = p.copy(content = "bridge collapsed")
        assertEquals(SignatureState.TAMPERED, verifier.state(forged))
        assertFalse(verifier.verify(forged))
    }

    @Test
    fun `forged sender is rejected`() {
        val p = signed(Post(senderId = "dev-1", content = "hi"))
        assertFalse(verifier.verify(p.copy(senderId = "dev-2")))
    }

    @Test
    fun `unsigned posts from older phones are accepted and labelled`() {
        val p = Post(senderId = "dev-1", content = "old phone")
        assertEquals(SignatureState.UNSIGNED, verifier.state(p))
        assertTrue(verifier.verify(p))
    }

    @Test
    fun `oversized content is rejected`() {
        assertFalse(verifier.verify(Post(senderId = "d", content = "x".repeat(Post.MAX_LENGTH + 1))))
    }

    @Test
    fun `garbage key or signature never crashes`() {
        val p = Post(senderId = "d", content = "x", signature = "!!notbase64", publicKey = "also-bad")
        assertEquals(SignatureState.TAMPERED, verifier.state(p))
    }
}

package com.nexa.app.domain.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.nexa.app.domain.model.Post
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * Real device signing. An ECDSA P-256 key is generated inside the Android Keystore on
 * first use; the private key never leaves secure hardware (where available) and is never
 * exported. Every post this device authors is signed over CanonicalPayload.
 */
class KeystoreSigner(private val alias: String = "nexa_device_key_v1") : MessageSigner {

    private val keyStore: KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    private fun ensureKey() {
        if (keyStore.containsAlias(alias)) return
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE).apply {
            initialize(spec)
            generateKeyPair()
        }
    }

    /** Base64 X.509 SubjectPublicKeyInfo — the format the server pins. */
    val publicKeyBase64: String by lazy {
        ensureKey()
        Base64.encodeToString(keyStore.getCertificate(alias).publicKey.encoded, Base64.NO_WRAP)
    }

    override fun sign(post: Post): String {
        ensureKey()
        val key = keyStore.getKey(alias, null) as PrivateKey
        val bytes = Signature.getInstance("SHA256withECDSA").run {
            initSign(key)
            update(CanonicalPayload.of(post).toByteArray(Charsets.UTF_8))
            sign()
        }
        return Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    }
}

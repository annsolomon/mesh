package com.nexa.app.data.repository

import com.nexa.app.data.identity.DeviceIdentityProvider
import com.nexa.app.data.local.dao.DeviceDao
import com.nexa.app.data.local.dao.MessageDeliveryDao
import com.nexa.app.data.local.dao.PostDao
import com.nexa.app.data.local.entity.DeviceEntity
import com.nexa.app.data.local.entity.MessageDeliveryEntity
import com.nexa.app.data.local.entity.PostEntity
import com.nexa.app.data.local.entity.SyncState
import com.nexa.app.domain.model.Device
import com.nexa.app.domain.model.MessageDelivery
import com.nexa.app.domain.model.Post
import com.nexa.app.domain.repository.LocalPost
import com.nexa.app.domain.repository.MessageRepository
import com.nexa.app.domain.security.EcdsaIntegrityVerifier
import com.nexa.app.domain.security.MessageSigner
import com.nexa.app.domain.security.MessageVerifier
import com.nexa.app.domain.security.SignatureState
import com.nexa.app.intelligence.Lens
import com.nexa.app.util.DebugStats
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

class MessageRepositoryImpl(
    private val postDao: PostDao,
    private val deviceDao: DeviceDao,
    private val deliveryDao: MessageDeliveryDao,
    private val identity: DeviceIdentityProvider,
    private val verifier: MessageVerifier,
    private val debugStats: DebugStats,
    private val signer: MessageSigner? = null,
    private val publicKeyProvider: () -> String? = { null },
    private val authorLabelProvider: () -> String = { identity.displayName },
) : MessageRepository {

    private val integrity = verifier as? EcdsaIntegrityVerifier

    override fun observeMyPosts(): Flow<List<Post>> =
        postDao.observeMyPosts().map { list -> list.map { it.toDomain() } }

    override fun observeReceivedPosts(): Flow<List<Post>> =
        postDao.observeReceivedPosts().map { list -> list.map { it.toDomain() } }

    override fun observeAllPosts(): Flow<List<Post>> =
        postDao.observeAll().map { list -> list.map { it.toDomain() } }

    override fun observeLocalFeed(): Flow<List<LocalPost>> =
        postDao.observeAll().map { list -> list.map { it.toLocal() } }

    override fun observePendingUploads(): Flow<Int> = postDao.observePendingCount()

    override suspend fun createLocalPost(content: String, latitude: Double?, longitude: Double?, place: String?): Post {
        val unsigned = Post(
            senderId = identity.deviceId,
            content = content.trim().take(Post.MAX_LENGTH),
            latitude = latitude,
            longitude = longitude,
            authorLabel = authorLabelProvider(),
            place = place?.trim()?.takeIf { it.isNotEmpty() },
        )
        // Signing must never block posting: if the keystore is unavailable the post goes out unsigned (and labelled).
        val post = runCatching {
            val key = publicKeyProvider()
            if (signer != null && key != null) unsigned.copy(signature = signer.sign(unsigned), publicKey = key) else unsigned
        }.getOrDefault(unsigned)
        postDao.insert(post.toEntity(isLocalOrigin = true, receivedAt = System.currentTimeMillis(), from = null))
        debugStats.onPostCreated()
        return post
    }

    override suspend fun storePublishedPost(post: Post) {
        postDao.insert(post.toEntity(isLocalOrigin = true, receivedAt = System.currentTimeMillis(), from = null, syncState = SyncState.SYNCED))
    }

    /**
     * Duplicate prevention:
     *  1. Verification first (structure + ECDSA integrity when signed) — reject before storage.
     *  2. Explicit exists() check for a clear log message either way.
     *  3. The atomic guarantee is OnConflictStrategy.IGNORE on the postId primary key.
     */
    override suspend fun ingestIncomingPost(post: Post, fromPeerId: String): Boolean {
        if (!verifier.verify(post)) {
            val why = if (integrity?.state(post) == SignatureState.TAMPERED) "signature does not match content" else "failed structural verification"
            debugStats.onMessageRejected(post.id, why)
            return false
        }
        if (postDao.exists(post.id)) {
            debugStats.onDuplicateIgnored(post.id, fromPeerId)
            return false
        }
        val row = postDao.insert(post.toEntity(isLocalOrigin = false, receivedAt = System.currentTimeMillis(), from = fromPeerId))
        val inserted = row != -1L
        if (inserted) debugStats.onMessageReceived(post.id, fromPeerId) else debugStats.onDuplicateIgnored(post.id, fromPeerId)
        return inserted
    }

    override suspend fun hasPost(postId: String): Boolean = postDao.exists(postId)

    override suspend fun postsForRelay(since: Long, limit: Int): List<Post> =
        postDao.recent(since, limit).map { it.toDomain() }

    override suspend fun getLocal(postId: String): LocalPost? = postDao.getById(postId)?.toLocal()

    override suspend fun recordDelivery(delivery: MessageDelivery) {
        deliveryDao.insert(
            MessageDeliveryEntity(
                postId = delivery.postId,
                peerId = delivery.peerId,
                status = delivery.status.name,
                timestamp = delivery.timestamp
            )
        )
    }

    override suspend fun upsertDevice(device: Device) {
        deviceDao.upsert(DeviceEntity(device.deviceId, device.displayName, device.lastSeen))
    }

    override fun observeKnownDevices(): Flow<List<Device>> =
        deviceDao.observeAll().map { list -> list.map { Device(it.deviceId, it.displayName, it.lastSeen) } }

    private fun Post.toEntity(isLocalOrigin: Boolean, receivedAt: Long, from: String?, syncState: String = SyncState.PENDING): PostEntity {
        val lens = Lens.analyze(content)
        val sig = integrity?.state(this)?.name ?: if (signature != null) "SIGNED_UNCHECKED" else SignatureState.UNSIGNED.name
        return PostEntity(
            postId = id, senderId = senderId, content = content, timestamp = timestamp,
            latitude = latitude, longitude = longitude, ttl = ttl, hopCount = hopCount, version = version,
            signature = signature, isLocalOrigin = isLocalOrigin, receivedAt = receivedAt,
            authorLabel = authorLabel, publicKey = publicKey, place = place,
            topic = lens.topic, severity = lens.severity, intent = lens.intent, signalSuggested = lens.signalSuggested,
            signatureState = sig, receivedFrom = from, syncState = syncState,
        )
    }
}

fun PostEntity.toDomain() = Post(
    id = postId,
    senderId = senderId,
    content = content,
    timestamp = timestamp,
    latitude = latitude,
    longitude = longitude,
    ttl = ttl,
    hopCount = hopCount,
    version = version,
    signature = signature,
    authorLabel = authorLabel,
    publicKey = publicKey,
    place = place,
)

fun PostEntity.toLocal() = LocalPost(
    post = toDomain(), isLocalOrigin = isLocalOrigin, topic = topic, severity = severity,
    signalSuggested = signalSuggested, signatureState = signatureState, syncState = syncState,
    syncError = syncError, receivedFrom = receivedFrom,
)

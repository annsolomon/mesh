package com.nexa.app.data.sync

import android.content.Context
import com.nexa.app.BuildConfig
import com.nexa.app.data.identity.DeviceIdentityProvider
import com.nexa.app.data.local.dao.OutboxDao
import com.nexa.app.data.local.dao.PostDao
import com.nexa.app.data.local.entity.OutboxEntity
import com.nexa.app.data.local.entity.SyncState
import com.nexa.app.data.remote.ActionReq
import com.nexa.app.data.remote.ApiClient
import com.nexa.app.data.remote.DeviceReq
import com.nexa.app.data.remote.OfflineException
import com.nexa.app.data.remote.SignalReq
import com.nexa.app.data.remote.SyncPostReq
import com.nexa.app.data.remote.SyncPushReq
import com.nexa.app.data.remote.SyncResultDto
import com.nexa.app.data.remote.friendly
import com.nexa.app.data.session.SessionStore
import com.nexa.app.domain.sync.SyncManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject

data class SyncStatus(
    val running: Boolean = false,
    val lastSuccessAt: Long? = null,
    val lastAttemptAt: Long? = null,
    val lastError: String? = null,
    val uploadedLastRun: Int = 0,
    val cloudReachable: Boolean? = null,
)

/**
 * Offline → online bridge. When this phone has a connection it uploads everything the
 * cloud may not have: its own posts, posts it RECEIVED over the mesh (acting as an Internet
 * gateway for people who have none), and queued signals / likes.
 *
 * Every item is idempotent on the server, so retrying after a dropped connection is safe.
 */
class CloudSyncManager(
    context: Context,
    private val api: ApiClient,
    private val session: SessionStore,
    private val postDao: PostDao,
    private val outboxDao: OutboxDao,
    private val identity: DeviceIdentityProvider,
    private val publicKey: () -> String?,
) : SyncManager {

    private val prefs = context.applicationContext.getSharedPreferences("nexa_sync", Context.MODE_PRIVATE)
    private val mutex = Mutex()
    private val _status = MutableStateFlow(SyncStatus(lastSuccessAt = prefs.getLong("last_success", 0).takeIf { it > 0 }))
    val status: StateFlow<SyncStatus> = _status

    override suspend fun syncWithCloud() {
        if (!session.isSignedIn) return
        if (!mutex.tryLock()) return
        try {
            _status.value = _status.value.copy(running = true, lastAttemptAt = System.currentTimeMillis())
            ensureDeviceRegistered()
            var uploaded = 0
            for (round in 1..MAX_ROUNDS) {
                val n = pushOnce()
                uploaded += n
                if (n == 0) break
            }
            val now = System.currentTimeMillis()
            prefs.edit().putLong("last_success", now).apply()
            _status.value = _status.value.copy(running = false, lastSuccessAt = now, lastError = null, uploadedLastRun = uploaded, cloudReachable = true)
        } catch (e: Exception) {
            _status.value = _status.value.copy(running = false, lastError = e.friendly(), cloudReachable = e !is OfflineException)
        } finally {
            mutex.unlock()
        }
    }

    suspend fun enqueueSignal(req: SignalReq) {
        outboxDao.enqueue(OutboxEntity(id = req.id, kind = KIND_SIGNAL, payload = api.json.encodeToString(req)))
    }

    suspend fun enqueueAction(req: ActionReq) {
        outboxDao.enqueue(OutboxEntity(id = req.id, kind = KIND_ACTION, payload = api.json.encodeToString(req)))
    }

    /** Registers this install + its public key once per account (trust on first use, then pinned). */
    private suspend fun ensureDeviceRegistered() {
        val userId = session.user.value?.id ?: return
        val marker = "registered:$userId:${identity.deviceId}"
        if (prefs.getBoolean(marker, false)) return
        api.post<JsonObject, DeviceReq>(
            "/api/v1/devices",
            DeviceReq(deviceId = identity.deviceId, publicKey = runCatching { publicKey() }.getOrNull(), appVersion = BuildConfig.VERSION_NAME),
        )
        prefs.edit().putBoolean(marker, true).apply()
    }

    /** Returns how many items were handled this round (0 = nothing left). */
    private suspend fun pushOnce(): Int {
        val posts = postDao.pendingUpload(BATCH)
        val due = outboxDao.due(System.currentTimeMillis(), BATCH)
        if (posts.isEmpty() && due.isEmpty()) return 0

        val signals = due.filter { it.kind == KIND_SIGNAL }.mapNotNull { runCatching { api.json.decodeFromString(SignalReq.serializer(), it.payload) }.getOrNull() }
        val actions = due.filter { it.kind == KIND_ACTION }.mapNotNull { runCatching { api.json.decodeFromString(ActionReq.serializer(), it.payload) }.getOrNull() }
        // anything that no longer parses (older app version) is dropped rather than blocking the queue forever
        val parsedIds = signals.map { it.id }.toSet() + actions.map { it.id }.toSet()
        due.filter { it.id !in parsedIds }.forEach { outboxDao.remove(it.id) }

        val body = SyncPushReq(
            deviceId = identity.deviceId,
            posts = posts.map {
                SyncPostReq(
                    id = it.postId, content = it.content, createdAt = it.timestamp, senderId = it.senderId,
                    authorLabel = it.authorLabel, hopCount = if (it.isLocalOrigin) 0 else maxOf(it.hopCount, 1),
                    signature = it.signature?.takeIf { s -> s != "unsigned" }, publicKey = it.publicKey,
                    place = it.place, lat = it.latitude, lng = it.longitude,
                )
            },
            signals = signals,
            actions = actions,
        )
        val result: SyncResultDto = api.post("/api/v1/sync/push", body)

        result.posts.forEach { r ->
            val id = r.id ?: return@forEach
            when (r.status) {
                "ACCEPTED", "DUPLICATE" -> postDao.setSyncState(id, SyncState.SYNCED, null)
                "REJECTED" -> postDao.setSyncState(id, SyncState.REJECTED, r.reason)
            }
        }
        // posts the server did not mention (invalid shape) must not loop forever
        val mentioned = result.posts.mapNotNull { it.id }.toSet()
        posts.filter { it.postId !in mentioned }.forEach { postDao.setSyncState(it.postId, SyncState.REJECTED, "invalid") }

        val attempts = due.associateBy { it.id }
        (result.signals + result.actions).forEach { r ->
            val id = r.id ?: return@forEach
            if (r.status == "RETRY") {
                val a = attempts[id]?.attempts ?: 0
                if (a >= MAX_OUTBOX_ATTEMPTS) outboxDao.remove(id)
                else outboxDao.reschedule(id, System.currentTimeMillis() + backoffMs(a), r.reason)
            } else {
                outboxDao.remove(id)
            }
        }
        return posts.size + due.size
    }

    companion object {
        const val KIND_SIGNAL = "SIGNAL"
        const val KIND_ACTION = "ACTION"
        private const val BATCH = 100
        private const val MAX_ROUNDS = 10
        private const val MAX_OUTBOX_ATTEMPTS = 12

        fun backoffMs(attempt: Int): Long = minOf(30_000L shl minOf(attempt, 10), 6 * 60 * 60 * 1000L)
    }
}

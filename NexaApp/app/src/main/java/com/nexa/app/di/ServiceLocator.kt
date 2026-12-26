package com.nexa.app.di

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.room.Room
import com.nexa.app.data.identity.DeviceIdentityProvider
import com.nexa.app.data.local.NexaDatabase
import com.nexa.app.data.remote.ApiClient
import com.nexa.app.data.repository.CloudRepository
import com.nexa.app.data.repository.MessageRepositoryImpl
import com.nexa.app.data.session.SessionStore
import com.nexa.app.data.sync.CloudSyncManager
import com.nexa.app.data.sync.SyncWorker
import com.nexa.app.domain.model.Device
import com.nexa.app.domain.model.Post
import com.nexa.app.domain.repository.MessageRepository
import com.nexa.app.domain.security.EcdsaIntegrityVerifier
import com.nexa.app.domain.security.KeystoreSigner
import com.nexa.app.network.PeerConnectionState
import com.nexa.app.network.RelayEngine
import com.nexa.app.network.nearby.NearbyConnectionsManager
import com.nexa.app.network.protocol.MessageCodec
import com.nexa.app.util.DebugStats
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/**
 * Manual dependency container (presentation → domain → data/network via interfaces).
 * The mesh path (Nearby + Room + relay) is wired first and never depends on the cloud path.
 */
class ServiceLocator private constructor(context: Context) {
    private val appContext = context.applicationContext
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val debugStats = DebugStats()
    val identity = DeviceIdentityProvider(appContext)
    val session = SessionStore(appContext)
    /** Null only if the platform keystore is unusable; posts then go out unsigned (and say so). */
    val signer: KeystoreSigner? = runCatching { KeystoreSigner() }.getOrNull()
    private val publicKey: () -> String? = { runCatching { signer?.publicKeyBase64 }.getOrNull() }

    val database = Room.databaseBuilder(appContext, NexaDatabase::class.java, "nexa.db")
        .addMigrations(NexaDatabase.MIGRATION_1_2)
        .build()

    val repository: MessageRepository = MessageRepositoryImpl(
        postDao = database.postDao(),
        deviceDao = database.deviceDao(),
        deliveryDao = database.messageDeliveryDao(),
        identity = identity,
        verifier = EcdsaIntegrityVerifier(),
        debugStats = debugStats,
        signer = signer,
        publicKeyProvider = publicKey,
        authorLabelProvider = { session.user.value?.name ?: identity.displayName },
    )

    val api = ApiClient(session) { identity.deviceId }
    val sync = CloudSyncManager(appContext, api, session, database.postDao(), database.outboxDao(), identity, publicKey)
    val cloud = CloudRepository(api, session, database.feedCacheDao(), sync, identity) { id ->
        database.postDao().getById(id)?.let { com.nexa.app.data.local.DemoCloud.asPostDto(it) }
    }
    val outboxDao = database.outboxDao()

    val nearbyManager = NearbyConnectionsManager(appContext, identity.displayName, identity.deviceId) { debugStats.onMeshEvent(it) }

    val relayEngine = RelayEngine(
        discovery = nearbyManager,
        transport = nearbyManager,
        debugStats = debugStats,
        scope = appScope
    )

    private val _online = MutableStateFlow(false)
    /** True when Android reports a validated Internet connection (REAL signal, not a guess). */
    val online: StateFlow<Boolean> = _online

    private val _meshRunning = MutableStateFlow(false)
    val meshRunning: StateFlow<Boolean> = _meshRunning

    private var networkingStarted = false

    /** Posts a text update: stored + signed locally, offered to mesh peers, queued for the cloud. */
    suspend fun postLocally(content: String, place: String?, lat: Double?, lng: Double?): Post {
        val post = repository.createLocalPost(content, lat, lng, place)
        relayEngine.offerToPeers(post)
        requestSync()
        return post
    }

    fun requestSync() {
        if (!session.isSignedIn) return
        if (_online.value) appScope.launch { sync.syncWithCloud() } else SyncWorker.kick(appContext)
    }

    /** Wires incoming peer payloads into the repository + relay pipeline, then starts radios. */
    fun startNetworking() {
        if (networkingStarted) return
        networkingStarted = true

        nearbyManager.onPayloadReceived { endpointId, bytes ->
            appScope.launch {
                val post = try {
                    MessageCodec.decode(bytes)
                } catch (e: Exception) {
                    debugStats.onMessageRejected("unknown", "malformed payload: ${e.message}")
                    return@launch
                }
                val isNew = repository.ingestIncomingPost(post, fromPeerId = endpointId)
                if (isNew) {
                    // Store-and-forward: A -> B -> C. Never bounce it straight back to the sender.
                    relayEngine.offerToPeers(post, excludeEndpointId = endpointId)
                    // If this phone has Internet it becomes the gateway for the people who don't.
                    requestSync()
                }
            }
        }

        appScope.launch {
            var connected = emptySet<String>()
            nearbyManager.peers.collect { peers ->
                val now = peers.filter { it.state == PeerConnectionState.CONNECTED }
                now.forEach { peer -> repository.upsertDevice(Device(peer.peerId, peer.displayName)) }
                // Someone new in range: hand them what this phone is carrying.
                val fresh = now.map { it.endpointId }.filter { it !in connected }
                if (fresh.isNotEmpty()) {
                    val backlog = repository.postsForRelay(System.currentTimeMillis() - BACKLOG_WINDOW_MS, BACKLOG_LIMIT)
                    fresh.forEach { endpoint -> relayEngine.offerBacklog(endpoint, backlog) }
                }
                connected = now.map { it.endpointId }.toSet()
            }
        }

        nearbyManager.start()
        _meshRunning.value = true
    }

    fun stopNetworking() {
        networkingStarted = false
        nearbyManager.stop()
        _meshRunning.value = false
    }

    /** "Restart mesh": resets the radios (after turning Bluetooth on, granting permissions, etc.). */
    fun restartNetworking() {
        if (!networkingStarted) startNetworking() else nearbyManager.restart()
    }

    /** Called once from Application.onCreate. */
    fun startCloud() {
        SyncWorker.schedulePeriodic(appContext)
        val cm = appContext.getSystemService(ConnectivityManager::class.java) ?: return
        val caps = cm.getNetworkCapabilities(cm.activeNetwork)
        _online.value = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        runCatching {
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                    val now = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                    val was = _online.value
                    _online.value = now
                    if (now && !was) requestSync()
                }

                override fun onLost(network: Network) {
                    _online.value = false
                }
            })
        }
        requestSync()
    }

    companion object {
        /** Catch-up window and size when a peer connects (text posts only, a few KB each). */
        private const val BACKLOG_WINDOW_MS = 48L * 60 * 60 * 1000
        private const val BACKLOG_LIMIT = 100

        @Volatile private var instance: ServiceLocator? = null
        fun getInstance(context: Context): ServiceLocator =
            instance ?: synchronized(this) {
                instance ?: ServiceLocator(context).also { instance = it }
            }
    }
}

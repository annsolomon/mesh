package com.nexa.app.network.nearby

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.nearby.Nearby
import com.google.android.gms.nearby.connection.AdvertisingOptions
import com.google.android.gms.nearby.connection.ConnectionInfo
import com.google.android.gms.nearby.connection.ConnectionLifecycleCallback
import com.google.android.gms.nearby.connection.ConnectionResolution
import com.google.android.gms.nearby.connection.ConnectionsStatusCodes
import com.google.android.gms.nearby.connection.DiscoveredEndpointInfo
import com.google.android.gms.nearby.connection.DiscoveryOptions
import com.google.android.gms.nearby.connection.EndpointDiscoveryCallback
import com.google.android.gms.nearby.connection.Payload
import com.google.android.gms.nearby.connection.PayloadCallback
import com.google.android.gms.nearby.connection.PayloadTransferUpdate
import com.google.android.gms.nearby.connection.Strategy
import com.nexa.app.network.PeerConnectionState
import com.nexa.app.network.PeerDiscovery
import com.nexa.app.network.PeerInfo
import com.nexa.app.network.Transport
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlin.random.Random

/** What the radios are doing right now — shown on the Mesh screen. */
data class MeshStatus(
    val running: Boolean = false,
    val advertising: Boolean = false,
    val discovering: Boolean = false,
    val lastError: String? = null,
    val lastErrorAt: Long? = null,
    val lastEvent: String? = null,
    /** The last events and errors with times, newest last — what "Copy mesh report" shares. */
    val log: List<String> = emptyList(),
)

/**
 * PeerDiscovery + Transport over Google Play Services Nearby Connections (P2P_CLUSTER:
 * BLE discovery, Bluetooth / Wi-Fi Direct transfer, no Internet needed).
 *
 * Connection rules:
 *  - Only one side of a pair sends the connection request (the smaller device key), because
 *    simultaneous requests from both phones frequently make both fail. The other side steps in
 *    after [FALLBACK_DELAY_MS] (+ jitter) in case discovery only worked in one direction.
 *  - One outgoing request at a time, with discovery paused while it runs (scanning during a
 *    Bluetooth connection setup causes STATUS_ENDPOINT_IO_ERROR on many phones).
 *  - After a failure the endpoint id is dropped and discovery restarted, so the retry uses the
 *    fresh id Nearby reports; retries back off per remote phone.
 *  - A connected peer is never removed just because discovery lost sight of it.
 *  - Every failure is reported through [status] instead of being swallowed.
 */
class NearbyConnectionsManager(
    context: Context,
    displayName: String,
    deviceId: String,
    private val onEvent: (String) -> Unit = {},
) : PeerDiscovery, Transport {

    private val appContext = context.applicationContext
    private val connectionsClient = Nearby.getConnectionsClient(appContext)
    private val handler = Handler(Looper.getMainLooper())
    private val local = EndpointName.local(displayName, deviceId)
    private val localEndpointName = local.encode()

    private val _peers = MutableStateFlow<List<PeerInfo>>(emptyList())
    override val peers: StateFlow<List<PeerInfo>> = _peers

    private val _status = MutableStateFlow(MeshStatus())
    val status: StateFlow<MeshStatus> = _status

    private var payloadListener: ((String, ByteArray) -> Unit)? = null
    /** Failed attempts per remote phone (by stable key, since endpoint ids change on rediscovery). */
    private val attempts = HashMap<String, Int>()
    private val remoteNames = HashMap<String, EndpointName>()
    /** The one outgoing request in flight. Nearby is unreliable with parallel requests. */
    private var outgoing: String? = null
    @Volatile private var running = false

    override fun start() {
        if (running) return
        running = true
        _status.update { it.copy(running = true) }
        startAdvertising()
        startDiscovery()
    }

    override fun stop() {
        running = false
        handler.removeCallbacksAndMessages(null)
        runCatching { connectionsClient.stopAdvertising() }
        runCatching { connectionsClient.stopDiscovery() }
        runCatching { connectionsClient.stopAllEndpoints() }
        attempts.clear()
        remoteNames.clear()
        outgoing = null
        _peers.value = emptyList()
        _status.update { MeshStatus(lastError = it.lastError, lastErrorAt = it.lastErrorAt, log = it.log) }
    }

    /** Full reset of the radios — the "Restart mesh" button. */
    fun restart() {
        stop()
        handler.postDelayed({ start() }, 500)
    }

    override fun send(endpointId: String, payload: ByteArray) {
        connectionsClient.sendPayload(endpointId, Payload.fromBytes(payload))
            .addOnFailureListener { e -> report("send to ${nameOf(endpointId)}", e) }
    }

    override fun onPayloadReceived(listener: (String, ByteArray) -> Unit) {
        payloadListener = listener
    }

    // ── advertising / discovery ──────────────────────────────────────

    private fun startAdvertising() {
        val options = AdvertisingOptions.Builder().setStrategy(STRATEGY).build()
        connectionsClient.startAdvertising(localEndpointName, SERVICE_ID, connectionLifecycleCallback, options)
            .addOnSuccessListener { _status.update { it.copy(advertising = true) }; event("advertising as ${local.name}") }
            .addOnFailureListener { e ->
                if (codeOf(e) == ConnectionsStatusCodes.STATUS_ALREADY_ADVERTISING) {
                    _status.update { it.copy(advertising = true) }
                } else {
                    _status.update { it.copy(advertising = false) }
                    report("advertising", e)
                    retryLater { startAdvertising() }
                }
            }
    }

    private fun startDiscovery() {
        val options = DiscoveryOptions.Builder().setStrategy(STRATEGY).build()
        connectionsClient.startDiscovery(SERVICE_ID, endpointDiscoveryCallback, options)
            .addOnSuccessListener { _status.update { it.copy(discovering = true) }; event("searching for phones") }
            .addOnFailureListener { e ->
                if (codeOf(e) == ConnectionsStatusCodes.STATUS_ALREADY_DISCOVERING) {
                    _status.update { it.copy(discovering = true) }
                } else {
                    _status.update { it.copy(discovering = false) }
                    report("discovery", e)
                    retryLater { startDiscovery() }
                }
            }
    }

    private fun retryLater(block: () -> Unit) {
        handler.postDelayed({ if (running) block() }, RADIO_RETRY_MS)
    }

    /** Scanning while a Bluetooth connection is being set up makes the connection fail on many phones. */
    private fun pauseDiscovery() {
        runCatching { connectionsClient.stopDiscovery() }
        _status.update { it.copy(discovering = false) }
    }

    /** Restarting discovery also makes Nearby report every visible phone again, with fresh endpoint ids. */
    private fun resumeDiscovery(delayMs: Long = 1_000L) {
        handler.postDelayed({
            if (running && outgoing == null) {
                runCatching { connectionsClient.stopDiscovery() }
                startDiscovery()
            }
        }, delayMs)
    }

    private fun keyOf(endpointId: String) = remoteNames[endpointId]?.let { it.key.ifEmpty { it.name } } ?: endpointId

    private fun backoffFor(key: String): Long {
        val n = attempts[key] ?: 0
        if (n == 0) return 0L
        return minOf(1_000L shl minOf(n, 5), MAX_BACKOFF_MS) + Random.nextLong(0, 1_500)
    }

    // ── connections ──────────────────────────────────────────────────

    private val endpointDiscoveryCallback = object : EndpointDiscoveryCallback() {
        override fun onEndpointFound(endpointId: String, info: DiscoveredEndpointInfo) {
            val remote = EndpointName.decode(info.endpointName)
            remoteNames[endpointId] = remote
            val state = stateOf(endpointId)
            if (state == PeerConnectionState.CONNECTED || state == PeerConnectionState.CONNECTING) return
            updatePeer(endpointId, remote.name, PeerConnectionState.DISCOVERED)
            event("found ${remote.name}")
            val base = if (EndpointName.shouldInitiate(local, remote)) 0L else FALLBACK_DELAY_MS + Random.nextLong(0, 3_000)
            handler.postDelayed({ requestIfNeeded(endpointId) }, base + backoffFor(keyOf(endpointId)))
        }

        override fun onEndpointLost(endpointId: String) {
            // Discovery losing sight of a phone doesn't end an established connection.
            val state = stateOf(endpointId)
            if (state == PeerConnectionState.CONNECTED || state == PeerConnectionState.CONNECTING) return
            removePeer(endpointId)
        }
    }

    private fun requestIfNeeded(endpointId: String) {
        if (!running) return
        val peer = _peers.value.firstOrNull { it.endpointId == endpointId } ?: return
        if (peer.state == PeerConnectionState.CONNECTED || peer.state == PeerConnectionState.CONNECTING) return
        val busy = outgoing
        if (busy != null && busy != endpointId) {
            handler.postDelayed({ requestIfNeeded(endpointId) }, 1_500L)
            return
        }
        outgoing = endpointId
        updatePeer(endpointId, peer.displayName, PeerConnectionState.CONNECTING)
        pauseDiscovery()
        event("connecting to ${peer.displayName}…")
        // Safety net: if Nearby never reports back, free the slot and scan again.
        handler.postDelayed({
            if (outgoing == endpointId && stateOf(endpointId) == PeerConnectionState.CONNECTING) {
                outgoing = null
                updatePeer(endpointId, peer.displayName, PeerConnectionState.DISCOVERED)
                resumeDiscovery(0)
            }
        }, REQUEST_TIMEOUT_MS)
        connectionsClient.requestConnection(localEndpointName, endpointId, connectionLifecycleCallback)
            .addOnFailureListener { e ->
                if (outgoing == endpointId) outgoing = null
                when (codeOf(e)) {
                    // The other phone's request got there first — that connection is being set up.
                    ConnectionsStatusCodes.STATUS_ALREADY_CONNECTED_TO_ENDPOINT -> resumeDiscovery()
                    else -> {
                        report("connecting to ${peer.displayName}", e)
                        failed(endpointId)
                    }
                }
            }
    }

    /**
     * A failed attempt: count it against the remote phone, forget this (possibly stale) endpoint id,
     * and rescan — the phone is re-reported with a fresh id and retried with backoff.
     */
    private fun failed(endpointId: String) {
        val key = keyOf(endpointId)
        val n = (attempts[key] ?: 0) + 1
        attempts[key] = n
        if (n == MAX_ATTEMPTS) event("still can't connect to ${nameOf(endpointId)} — keep the phones close, or tap Restart mesh on both")
        if (stateOf(endpointId) != PeerConnectionState.CONNECTED) {
            _peers.update { current -> current.filterNot { it.endpointId == endpointId } }
        }
        resumeDiscovery(1_000L + Random.nextLong(0, 1_000))
    }

    private val connectionLifecycleCallback = object : ConnectionLifecycleCallback() {
        override fun onConnectionInitiated(endpointId: String, info: ConnectionInfo) {
            val remote = EndpointName.decode(info.endpointName)
            remoteNames[endpointId] = remote
            updatePeer(endpointId, remote.name, PeerConnectionState.CONNECTING)
            // Open mesh: every NEXA phone is accepted. Content integrity comes from post signatures.
            connectionsClient.acceptConnection(endpointId, payloadCallback)
                .addOnFailureListener { e -> report("accepting ${remote.name}", e) }
        }

        override fun onConnectionResult(endpointId: String, result: ConnectionResolution) {
            val name = nameOf(endpointId)
            if (outgoing == endpointId) outgoing = null
            if (result.status.isSuccess) {
                attempts.remove(keyOf(endpointId))
                updatePeer(endpointId, name, PeerConnectionState.CONNECTED)
                event("connected to $name")
                resumeDiscovery()
            } else {
                report("connection to $name", result.status.statusCode)
                failed(endpointId)
            }
        }

        override fun onDisconnected(endpointId: String) {
            val name = nameOf(endpointId)
            event("disconnected from $name")
            // Forget the old id and rescan: if the phone is still around it is found again and reconnected.
            if (outgoing == endpointId) outgoing = null
            _peers.update { current -> current.filterNot { it.endpointId == endpointId } }
            resumeDiscovery(1_000L + Random.nextLong(0, 2_000))
        }
    }

    private val payloadCallback = object : PayloadCallback() {
        override fun onPayloadReceived(endpointId: String, payload: Payload) {
            if (payload.type == Payload.Type.BYTES) {
                payload.asBytes()?.let { bytes -> payloadListener?.invoke(endpointId, bytes) }
            }
        }

        override fun onPayloadTransferUpdate(endpointId: String, update: PayloadTransferUpdate) {
            if (update.status == PayloadTransferUpdate.Status.FAILURE) event("transfer from ${nameOf(endpointId)} failed")
        }
    }

    // ── helpers ──────────────────────────────────────────────────────

    private fun stateOf(endpointId: String) = _peers.value.firstOrNull { it.endpointId == endpointId }?.state

    private fun nameOf(endpointId: String) =
        _peers.value.firstOrNull { it.endpointId == endpointId }?.displayName ?: remoteNames[endpointId]?.name ?: endpointId

    private fun updatePeer(endpointId: String, name: String, state: PeerConnectionState) {
        _peers.update { current ->
            val others = current.filterNot { it.endpointId == endpointId }
            others + PeerInfo(peerId = endpointId, endpointId = endpointId, displayName = name, state = state)
        }
    }

    private fun removePeer(endpointId: String) {
        _peers.update { current -> current.filterNot { it.endpointId == endpointId } }
    }

    private fun stamp(text: String): String =
        java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date()) + "  " + text

    private fun event(text: String) {
        _status.update { it.copy(lastEvent = text, log = (it.log + stamp(text)).takeLast(LOG_LINES)) }
        onEvent(text)
    }

    private fun codeOf(e: Exception): Int? = (e as? ApiException)?.statusCode

    private fun report(what: String, e: Exception) {
        val code = codeOf(e)
        if (code != null) report(what, code) else fail("$what failed: ${e.message ?: e.javaClass.simpleName}")
    }

    private fun report(what: String, code: Int) {
        fail("$what failed: ${explain(code)} (${ConnectionsStatusCodes.getStatusCodeString(code)})")
    }

    private fun fail(text: String) {
        _status.update { it.copy(lastError = text, lastErrorAt = System.currentTimeMillis(), log = (it.log + stamp("ERROR $text")).takeLast(LOG_LINES)) }
        onEvent(text)
    }

    /** Plain-language hints for the codes people actually hit. */
    private fun explain(code: Int): String {
        val name = ConnectionsStatusCodes.getStatusCodeString(code)
        return when {
            name.startsWith("MISSING_PERMISSION") -> "a permission is missing — tap Grant permissions"
            name.contains("BLUETOOTH") -> "Bluetooth is off or busy — turn it on"
            name.contains("RADIO") -> "the radio is busy — try Restart mesh"
            name.contains("ENDPOINT_IO") -> "the Bluetooth link dropped while connecting — retrying automatically"
            name.contains("ENDPOINT_UNKNOWN") -> "the other phone is no longer visible — rescanning"
            name.contains("REJECTED") -> "the other phone declined"
            name.contains("NETWORK_NOT_CONNECTED") -> "Wi-Fi/Bluetooth link couldn't be set up"
            else -> "Nearby Connections error"
        }
    }

    companion object {
        private const val LOG_LINES = 60
        /** Same on every NEXA install, so any two phones running the app can find each other. */
        private const val SERVICE_ID = "com.nexa.app.SERVICE_ID"
        /** Many-to-many, no host: what A → B → C relaying needs. */
        private val STRATEGY = Strategy.P2P_CLUSTER
        private const val FALLBACK_DELAY_MS = 6_000L
        private const val RADIO_RETRY_MS = 10_000L
        private const val REQUEST_TIMEOUT_MS = 25_000L
        private const val MAX_BACKOFF_MS = 30_000L
        private const val MAX_ATTEMPTS = 6
    }
}

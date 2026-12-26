package com.nexa.app.network

import kotlinx.coroutines.flow.StateFlow

enum class PeerConnectionState { DISCOVERED, CONNECTING, CONNECTED, DISCONNECTED }

data class PeerInfo(
    val peerId: String,
    val endpointId: String,
    val displayName: String,
    val state: PeerConnectionState
)

/**
 * Abstraction over "find and connect to nearby Nexa devices". Concrete
 * implementations (Nearby Connections today; a future raw BLE GATT /
 * Wi-Fi Aware implementation) plug in behind this interface so the rest
 * of the app never talks to a specific radio API directly.
 */
interface PeerDiscovery {
    val peers: StateFlow<List<PeerInfo>>
    fun start()
    fun stop()
}

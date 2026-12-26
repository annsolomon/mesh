package com.nexa.app.network

/**
 * Abstraction over "send bytes to a connected peer / receive bytes from
 * one". Kept separate from PeerDiscovery so a transport implementation
 * (BLE, Wi-Fi Direct, Nearby Connections, ...) can be swapped without
 * touching discovery, or vice versa.
 */
interface Transport {
    fun send(endpointId: String, payload: ByteArray)
    fun onPayloadReceived(listener: (endpointId: String, payload: ByteArray) -> Unit)
}

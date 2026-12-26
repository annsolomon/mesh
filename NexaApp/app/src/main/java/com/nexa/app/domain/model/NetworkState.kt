package com.nexa.app.domain.model

/**
 * Distinguishes Nexa's connectivity state. OFFLINE is a normal, fully
 * functional state for Nexa -- it means "no Internet", NOT "no
 * communication possible". Local peer communication works in OFFLINE.
 */
enum class NetworkState {
    OFFLINE,          // no Internet, no peers connected right now
    ONLINE,           // Internet available (reserved; unused by MVP local path)
    PEER_CONNECTED,   // no Internet, but a local peer link is established
    TRANSFERRING,     // actively sending/receiving a payload with a peer
    SYNCED            // reserved for future cloud-sync completion state
}

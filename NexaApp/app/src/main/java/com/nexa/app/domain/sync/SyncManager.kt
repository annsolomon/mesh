package com.nexa.app.domain.sync

/**
 * Reserved seam for future cloud synchronization (Nexa Mesh -> LoRa
 * Gateway -> Internet -> Nexa Cloud, per the future architecture in the
 * spec). NOT implemented in this MVP. Nexa's local path
 * (discovery/transfer/storage/display) never depends on this interface
 * or on anything implementing it.
 */
interface SyncManager {
    suspend fun syncWithCloud()
}

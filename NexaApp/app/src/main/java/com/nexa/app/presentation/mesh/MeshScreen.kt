package com.nexa.app.presentation.mesh

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.nexa.app.network.PeerConnectionState
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.SectionTitle
import com.nexa.app.presentation.components.StatTile
import com.nexa.app.presentation.components.TruthTag
import com.nexa.app.presentation.components.pretty
import com.nexa.app.presentation.components.relativeTime
import com.nexa.app.presentation.theme.Nx
import android.provider.Settings
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.security.MessageDigest

/**
 * The honest network screen. Every row says whether it's REAL (the radio / server is
 * actually doing it) — NEXA never shows a simulated delivery as if it happened.
 */
@Composable
fun MeshScreen(onBack: () -> Unit, onRequestPermissions: () -> Unit) {
    val locator = LocalLocator.current
    val scope = rememberCoroutineScope()
    val peers by locator.nearbyManager.peers.collectAsState()
    val stats by locator.debugStats.snapshot.collectAsState()
    val running by locator.meshRunning.collectAsState()
    val online by locator.online.collectAsState()
    val sync by locator.sync.status.collectAsState()
    val user by locator.session.user.collectAsState()
    val pendingPosts by locator.repository.observePendingUploads().collectAsState(initial = 0)
    val outbox by locator.outboxDao.observeAll().collectAsState(initial = emptyList())
    val known by locator.repository.observeKnownDevices().collectAsState(initial = emptyList())
    val meshStatus by locator.nearbyManager.status.collectAsState()
    val context = LocalContext.current
    var tick by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) { while (true) { delay(2_000); tick++ } }
    val diag = remember(tick, meshStatus) { Diagnostics.read(context) }
    val fingerprint = remember { locator.signer?.let { s -> runCatching { fingerprint(s.publicKeyBase64) }.getOrNull() } }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text("Network") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.Outlined.ArrowBack, contentDescription = "Back") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    LayerCard(
                        title = "Mesh · phone to phone",
                        state = when {
                            !running -> "Off"
                            peers.any { it.state == PeerConnectionState.CONNECTED } -> "Connected"
                            peers.any { it.state == PeerConnectionState.CONNECTING } -> "Connecting…"
                            meshStatus.advertising && meshStatus.discovering -> "Searching"
                            else -> "Starting…"
                        },
                        good = running && meshStatus.advertising && meshStatus.discovering,
                        body = "Google Nearby Connections (Bluetooth LE discovery + Bluetooth / Wi-Fi Direct transfer). Works with no Internet. " +
                            "Posts hop up to 5 phones and are dropped as duplicates if they come back.",
                    )
                    DiagnosticsCard(
                        diag = diag,
                        status = meshStatus,
                        onGrant = onRequestPermissions,
                        onBluetooth = { openSettings(context, Settings.ACTION_BLUETOOTH_SETTINGS) },
                        onLocation = { openSettings(context, Settings.ACTION_LOCATION_SOURCE_SETTINGS) },
                        onRestart = { if (diag.missingPermissions.isEmpty()) locator.restartNetworking() else onRequestPermissions() },
                    )
                    LayerCard(
                        title = "Cloud · NEXA server",
                        state = when {
                            !online -> "No Internet"
                            user == null -> "Not signed in"
                            sync.cloudReachable == false -> "Server unreachable"
                            else -> "Connected"
                        },
                        good = online && user != null && sync.cloudReachable != false,
                        body = "${locator.session.apiBaseUrl}\nLast successful sync: " + (sync.lastSuccessAt?.let { relativeTime(it) + " ago" } ?: "never") +
                            (sync.lastError?.let { "\nLast problem: $it" } ?: ""),
                    )
                    PillButton(if (sync.running) "Syncing…" else "Sync now", modifier = Modifier.fillMaxWidth(), filled = false, enabled = !sync.running && user != null) {
                        scope.launch { locator.sync.syncWithCloud() }
                    }
                    Text(
                        "Emergency: NEXA is not an emergency service and does not guarantee delivery. Call 112 if anyone is in danger.",
                        style = MaterialTheme.typography.bodySmall, color = Nx.Danger,
                    )
                }
            }
            item {
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    StatTile("Sent", stats.messagesSent.toString(), Modifier.weight(1f))
                    StatTile("Received", stats.messagesReceived.toString(), Modifier.weight(1f), accent = Nx.Violet)
                    StatTile("Relayed", stats.messagesForwarded.toString(), Modifier.weight(1f))
                }
            }
            item {
                Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    StatTile("Duplicates dropped", stats.duplicatesIgnored.toString(), Modifier.weight(1f))
                    StatTile("Rejected", stats.messagesRejected.toString(), Modifier.weight(1f), accent = if (stats.messagesRejected > 0) Nx.Danger else Nx.Text, hint = "bad or tampered")
                }
            }
            item { Text("Last event: ${stats.lastEvent}", style = MaterialTheme.typography.bodySmall, color = Nx.Muted, modifier = Modifier.padding(horizontal = 16.dp)) }

            item { SectionTitle("Phones in range (${peers.size})") }
            if (peers.isEmpty()) item { Text("None right now.", color = Nx.Muted, modifier = Modifier.padding(horizontal = 16.dp)) }
            items(peers, key = { it.endpointId }) { p ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Dot(if (p.state == PeerConnectionState.CONNECTED) Nx.Ok else Nx.Warn)
                    Spacer(Modifier.width(10.dp))
                    Text(p.displayName, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                    Text(pretty(p.state.name), color = Nx.Muted, style = MaterialTheme.typography.bodySmall)
                    Spacer(Modifier.width(6.dp))
                    TruthTag("REAL")
                }
            }
            if (known.isNotEmpty()) {
                item { SectionTitle("Met before (${known.size})") }
                items(known.take(20), key = { "k" + it.deviceId }) { d ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
                        Text(d.displayName, modifier = Modifier.weight(1f))
                        Text(relativeTime(d.lastSeen), color = Nx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            item { SectionTitle("Upload queue") }
            item {
                Text(
                    "$pendingPosts post${if (pendingPosts == 1) "" else "s"} (yours and ones you carried for others) · ${outbox.size} report/like action${if (outbox.size == 1) "" else "s"}",
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
            }
            items(outbox, key = { "o" + it.id }) { o ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
                    Text(pretty(o.kind), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                    Text(
                        if (o.attempts == 0) "waiting" else "tried ${o.attempts}× · ${o.lastError ?: ""}",
                        color = Nx.Muted, style = MaterialTheme.typography.bodySmall,
                    )
                }
            }

            item { SectionTitle("This device") }
            item {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Mono("Device ID", locator.identity.deviceId)
                    Mono("Mesh name", locator.identity.displayName)
                    Mono("Signing key", fingerprint ?: "unavailable — posts are sent unsigned")
                    Text("TTL 5 · max 5 hops · ECDSA P-256 in Android Keystore", color = Nx.Muted, style = MaterialTheme.typography.bodySmall)
                    Spacer(Modifier.size(24.dp))
                }
            }
        }
    }
}

@Composable
private fun LayerCard(title: String, state: String, good: Boolean, body: String) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Nx.Surface).border(0.6.dp, Nx.Line, RoundedCornerShape(16.dp)).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Dot(if (good) Nx.Ok else Nx.Warn)
            Spacer(Modifier.width(8.dp))
            Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
            TruthTag("REAL")
        }
        Text(state, style = MaterialTheme.typography.headlineSmall, color = if (good) Nx.Text else Nx.Warn)
        Text(body, style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
    }
}

@Composable
private fun Dot(color: Color) = Box(Modifier.size(10.dp).clip(CircleShape).background(color))

@Composable
private fun Mono(label: String, value: String) {
    Column {
        Text(label, color = Nx.Muted, style = MaterialTheme.typography.labelMedium)
        Text(value, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
    }
}

private fun fingerprint(spkiB64: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(spkiB64.toByteArray())
    return digest.take(8).joinToString(":") { "%02X".format(it) }
}

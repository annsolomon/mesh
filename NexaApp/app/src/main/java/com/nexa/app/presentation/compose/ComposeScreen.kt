package com.nexa.app.presentation.compose

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.LocationOn
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import coil.compose.AsyncImage
import com.nexa.app.data.remote.CreatePostReq
import com.nexa.app.di.ServiceLocator
import com.nexa.app.domain.model.Post
import com.nexa.app.intelligence.Lens
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Avatar
import com.nexa.app.presentation.components.FeedItem
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.SeverityTag
import com.nexa.app.presentation.components.SignalDraft
import com.nexa.app.presentation.components.SignalSheet
import com.nexa.app.presentation.components.Tag
import com.nexa.app.presentation.components.pretty
import com.nexa.app.presentation.components.toItem
import com.nexa.app.presentation.submitSignal
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow
import java.util.UUID

class ComposeViewModel(private val locator: ServiceLocator) : NxViewModel() {
    val busy = MutableStateFlow(false)
    /** Set after posting when Lens thinks the post describes an issue: offer the signal sheet. */
    val offerSignal = MutableStateFlow<FeedItem?>(null)
    val done = MutableStateFlow(false)

    fun submit(context: android.content.Context, text: String, place: String, image: Uri?, replyTo: String?) = launchSafe({ busy.value = false }) {
        busy.value = true
        val lens = Lens.analyze(text)
        if (image != null || replyTo != null) {
            // Replies and images need the cloud: they are not carried over the mesh.
            val mediaUrl = image?.let { uri ->
                val resolver = context.contentResolver
                val mime = resolver.getType(uri) ?: "image/jpeg"
                val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: error("Couldn't read that image")
                require(bytes.size <= 8 * 1024 * 1024) { "Images must be under 8 MB" }
                locator.api.uploadImage(bytes, mime, "upload." + mime.substringAfter('/'))
            }?.url
            val id = UUID.randomUUID().toString()
            val post = locator.cloud.publish(CreatePostReq(id = id, content = text.trim(), replyTo = replyTo, mediaUrl = mediaUrl, place = place.ifBlank { null }))
            if (replyTo == null) {
                // keep a local copy and still pass the text on to nearby phones
                val local = Post(id = id, senderId = locator.identity.deviceId, content = post.content, authorLabel = locator.session.user.value?.name, place = post.place)
                locator.repository.storePublishedPost(local)
                locator.relayEngine.offerToPeers(local)
            }
            busy.value = false
            if (replyTo == null && lens.signalSuggested) offerSignal.value = post.toItem() else done.value = true
        } else {
            val post = locator.postLocally(text, place.ifBlank { null }, null, null)
            busy.value = false
            val local = locator.repository.getLocal(post.id)
            if (lens.signalSuggested && local != null) offerSignal.value = local.toItem(locator.session.user.value?.handle) else done.value = true
        }
    }

    fun report(draft: SignalDraft) = launchSafe {
        say(locator.submitSignal(draft))
        done.value = true
    }
}

@Composable
fun ComposeScreen(replyTo: String?, replyingToName: String?, onClose: () -> Unit) {
    val locator = LocalLocator.current
    val vm: ComposeViewModel = viewModel { ComposeViewModel(locator) }
    Messages(vm)
    val context = LocalContext.current
    val user by locator.session.user.collectAsState()
    val online by locator.online.collectAsState()
    val peers by locator.nearbyManager.peers.collectAsState()
    val busy by vm.busy.collectAsState()
    val done by vm.done.collectAsState()
    val offer by vm.offerSignal.collectAsState()
    var text by remember { mutableStateOf("") }
    var place by remember { mutableStateOf("") }
    var showPlace by remember { mutableStateOf(false) }
    var image by remember { mutableStateOf<Uri?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) image = uri }
    val lens = remember(text) { if (text.length >= 12) Lens.analyze(text) else null }

    LaunchedEffect(done) { if (done) onClose() }

    val needsCloud = image != null || replyTo != null
    val canPost = text.isNotBlank() && text.length <= Post.MAX_LENGTH && !busy && (!needsCloud || (user != null && online))

    Column(Modifier.fillMaxSize().imePadding()) {
        TopAppBar(
            navigationIcon = { IconButton(onClick = onClose) { Icon(Icons.Outlined.Close, contentDescription = "Close") } },
            title = {},
            actions = {
                if (busy) CircularProgressIndicator(Modifier.size(22.dp), color = Nx.Violet, strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                PillButton(if (replyTo != null) "Reply" else "Post", modifier = Modifier.padding(end = 12.dp), enabled = canPost) {
                    vm.submit(context, text, place, image, replyTo)
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
            if (replyingToName != null) Text("Replying to $replyingToName", color = Nx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 54.dp, bottom = 4.dp))
            Row {
                Avatar(user?.name ?: "You", user?.id ?: locator.identity.deviceId, mesh = user == null)
                TextField(
                    value = text,
                    onValueChange = { text = it.take(Post.MAX_LENGTH + 50) },
                    placeholder = { Text(if (replyTo != null) "Post your reply" else "What's happening around you?", style = MaterialTheme.typography.titleMedium) },
                    textStyle = MaterialTheme.typography.titleMedium.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Normal),
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, cursorColor = Nx.Violet,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (image != null) {
                Box(Modifier.padding(start = 54.dp, top = 8.dp)) {
                    AsyncImage(
                        model = image, contentDescription = "Selected image", contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxWidth().aspectRatio(16f / 10f).clip(RoundedCornerShape(16.dp)),
                    )
                    IconButton(onClick = { image = null }, modifier = Modifier.align(Alignment.TopEnd)) {
                        Icon(Icons.Outlined.Close, contentDescription = "Remove image", tint = Color.White, modifier = Modifier.background(Color(0x99000000), RoundedCornerShape(50)))
                    }
                }
            }
            if (showPlace) {
                TextField(
                    value = place, onValueChange = { place = it.take(80) }, singleLine = true,
                    placeholder = { Text("Where? e.g. Lower Crossing") },
                    leadingIcon = { Icon(Icons.Outlined.LocationOn, contentDescription = null, tint = Nx.Violet) },
                    colors = TextFieldDefaults.colors(focusedContainerColor = Nx.Surface, unfocusedContainerColor = Nx.Surface, focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
                    modifier = Modifier.fillMaxWidth().padding(start = 54.dp, top = 8.dp).clip(RoundedCornerShape(12.dp)),
                )
            }
            if (lens != null && lens.topic != "GENERAL") {
                Column(
                    Modifier.padding(start = 54.dp, top = 12.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp)).border(0.6.dp, Nx.Line, RoundedCornerShape(12.dp)).padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (lens.signalSuggested) Icon(Icons.Outlined.Warning, contentDescription = null, tint = Nx.Warn, modifier = Modifier.size(16.dp))
                        Text("NEXA Lens (on-device)", style = MaterialTheme.typography.labelMedium, color = Nx.Muted)
                        Tag(pretty(lens.topic))
                        if (lens.signalSuggested) SeverityTag(lens.severity)
                    }
                    Text(lens.explanation, style = MaterialTheme.typography.bodySmall)
                    if (lens.signalSuggested) Text("After posting you can choose to report it as a signal. Nothing is reported automatically.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
                }
            }
        }
        com.nexa.app.presentation.components.Line()
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, enabled = user != null) {
                Icon(Icons.Outlined.Add, contentDescription = "Add image", tint = if (user != null) Nx.Violet else Nx.Muted)
            }
            IconButton(onClick = { showPlace = !showPlace }) { Icon(Icons.Outlined.LocationOn, contentDescription = "Add place", tint = Nx.Violet) }
            Text(
                when {
                    needsCloud && user == null -> "Sign in to reply or attach images"
                    needsCloud && !online -> "Needs a connection (images/replies aren't sent over mesh)"
                    needsCloud -> "Publishes to the cloud"
                    peers.isNotEmpty() -> "Signed · goes to ${peers.size} nearby phone${if (peers.size == 1) "" else "s"} now" + if (online && user != null) " + cloud" else ""
                    online && user != null -> "Signed · publishes now, and to nearby phones"
                    else -> "Signed · saved here, shared with nearby phones, uploaded later"
                },
                style = MaterialTheme.typography.bodySmall, color = if (needsCloud && (user == null || !online)) Nx.Warn else Nx.Muted,
                modifier = Modifier.weight(1f).padding(horizontal = 4.dp),
            )
            val remaining = Post.MAX_LENGTH - text.length
            Text(remaining.toString(), style = MaterialTheme.typography.labelMedium, color = if (remaining < 0) Nx.Danger else if (remaining < 60) Nx.Warn else Nx.Muted, modifier = Modifier.padding(end = 8.dp))
        }
    }

    offer?.let { item ->
        SignalSheet(item, ownPost = true, onDismiss = { vm.offerSignal.value = null; onClose() }) { draft -> vm.report(draft) }
    }
}

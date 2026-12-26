package com.nexa.app.presentation.post

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.LocalSnack
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Banner
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.FeedItem
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.Origin
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.PostActions
import com.nexa.app.presentation.components.PostCard
import com.nexa.app.presentation.components.SignalSheet
import com.nexa.app.presentation.components.toItem
import com.nexa.app.presentation.isMine
import com.nexa.app.presentation.shareText
import com.nexa.app.presentation.submitSignal
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow

data class DetailState(
    val post: FeedItem? = null,
    val parent: FeedItem? = null,
    val replies: List<FeedItem> = emptyList(),
    val loading: Boolean = true,
    val missing: Boolean = false,
)

class PostDetailViewModel(private val locator: ServiceLocator, private val id: String) : NxViewModel() {
    val state = MutableStateFlow(DetailState())

    fun load() = launchSafe({ state.value = state.value.copy(loading = false, missing = state.value.post == null) }) {
        // phone first: mesh posts and queued posts exist only here
        val local = locator.repository.getLocal(id)?.toItem(locator.session.user.value?.handle)
        if (local != null && local.syncState != "SYNCED") {
            state.value = DetailState(post = local, loading = false)
            return@launchSafe
        }
        if (local != null) state.value = DetailState(post = local, loading = true)
        val d = locator.cloud.post(id)
        state.value = DetailState(d.post.toItem(), d.parent?.toItem(), d.replies.map { it.toItem() }, loading = false)
    }

    fun like(item: FeedItem) = launchSafe {
        update(item) { it.copy(liked = !it.liked, likes = it.likes + if (it.liked) -1 else 1) }
        locator.cloud.toggle(item.id, "like", !item.liked)
    }

    fun bookmark(item: FeedItem) = launchSafe {
        update(item) { it.copy(bookmarked = !it.bookmarked) }
        locator.cloud.toggle(item.id, "bookmark", !item.bookmarked)
    }

    fun delete(item: FeedItem, done: () -> Unit) = launchSafe {
        locator.cloud.deletePost(item.id)
        say("Post deleted")
        done()
    }

    fun report(draft: com.nexa.app.presentation.components.SignalDraft) = launchSafe {
        say(locator.submitSignal(draft))
        load()
    }

    private fun update(item: FeedItem, f: (FeedItem) -> FeedItem) {
        val s = state.value
        state.value = s.copy(
            post = s.post?.let { if (it.id == item.id) f(it) else it },
            replies = s.replies.map { if (it.id == item.id) f(it) else it },
        )
    }
}

@Composable
fun PostDetailScreen(
    id: String,
    onBack: () -> Unit,
    onOpenPost: (FeedItem) -> Unit,
    onOpenProfile: (String) -> Unit,
    onOpenCase: (String) -> Unit,
    onReply: (FeedItem) -> Unit,
) {
    val locator = LocalLocator.current
    val vm: PostDetailViewModel = viewModel(key = "post-$id") { PostDetailViewModel(locator, id) }
    Messages(vm)
    val context = LocalContext.current
    val snack = LocalSnack.current
    val user by locator.session.user.collectAsState()
    val s by vm.state.collectAsState()
    var signalFor by remember { mutableStateOf<FeedItem?>(null) }
    LaunchedEffect(id) { vm.load() }

    val actions = PostActions(
        onOpen = { if (it.id != id) onOpenPost(it) },
        onAuthor = { if (it.origin == Origin.CLOUD && !it.unclaimed) onOpenProfile(it.handle) },
        onLike = { if (user == null) snack("Sign in to like posts") else vm.like(it) },
        onBookmark = { if (user == null) snack("Sign in to bookmark") else vm.bookmark(it) },
        onReply = { if (user == null) snack("Sign in to reply") else onReply(it) },
        onShare = { shareText(context, it) },
        onSignal = { signalFor = it },
        onCase = onOpenCase,
    )

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text("Post") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.Outlined.ArrowBack, contentDescription = "Back") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        LazyColumn(Modifier.fillMaxSize()) {
            s.parent?.let { p -> item { PostCard(p, actions) } }
            val post = s.post
            if (post != null) {
                item { PostCard(post, actions, expanded = true) }
                if (post.origin != Origin.CLOUD) {
                    item {
                        Banner(
                            when (post.origin) {
                                Origin.MESH_RECEIVED -> "Received from a nearby phone (${post.hopCount} hop${if (post.hopCount == 1) "" else "s"}). " +
                                    if (post.signature == "SIGNED_INTACT") "Its signature matches — the text wasn't changed on the way." else "It isn't signed, so treat it with care."
                                else -> "Written on this phone. " + if (post.syncState == "PENDING") "It will upload when you're online and signed in." else ""
                            },
                            Nx.Violet,
                        )
                    }
                }
                if (post.origin == Origin.CLOUD && user != null && post.authorId == user?.id) {
                    item {
                        PillButton("Delete post", modifier = Modifier.padding(16.dp), filled = false) { vm.delete(post, onBack) }
                    }
                }
                if (post.origin == Origin.CLOUD) {
                    item { Text("Replies", style = MaterialTheme.typography.titleMedium, modifier = Modifier.fillMaxWidth().padding(16.dp)) }
                    items(s.replies, key = { it.id }) { PostCard(it, actions) }
                    if (s.replies.isEmpty() && !s.loading) item { Text("No replies yet.", color = Nx.Muted, modifier = Modifier.padding(horizontal = 16.dp)) }
                }
            }
            if (s.loading) item { LoadingRow() }
            if (s.missing) item { EmptyState("Post unavailable", "It may have been deleted, or you're offline.", action = "Retry") { vm.load() } }
        }
    }

    signalFor?.let { item ->
        SignalSheet(item, ownPost = locator.isMine(item), onDismiss = { signalFor = null }) { draft ->
            signalFor = null
            vm.report(draft)
        }
    }
}

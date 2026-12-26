package com.nexa.app.presentation.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.data.remote.ProfileDto
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Avatar
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.FeedItem
import com.nexa.app.presentation.components.Line
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.PostActions
import com.nexa.app.presentation.components.PostCard
import com.nexa.app.presentation.components.Tag
import com.nexa.app.presentation.components.VerifiedBadge
import com.nexa.app.presentation.components.parseTime
import com.nexa.app.presentation.components.pretty
import com.nexa.app.presentation.components.toItem
import com.nexa.app.presentation.shareText
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class ProfileState(val profile: ProfileDto? = null, val posts: List<FeedItem> = emptyList(), val loading: Boolean = true, val failed: Boolean = false)

class ProfileViewModel(private val locator: ServiceLocator, private val handle: String) : NxViewModel() {
    val state = MutableStateFlow(ProfileState())

    fun load() = launchSafe({ state.value = state.value.copy(loading = false, failed = state.value.profile == null) }) {
        val p = locator.cloud.profile(handle)
        state.value = state.value.copy(profile = p)
        val posts = locator.cloud.userPosts(handle).items.map { it.toItem() }
        state.value = ProfileState(p, posts, loading = false)
    }

    fun follow() = launchSafe {
        val p = state.value.profile ?: return@launchSafe
        val on = !p.followedByMe
        state.value = state.value.copy(profile = p.copy(followedByMe = on, stats = p.stats.copy(followers = p.stats.followers + if (on) 1 else -1)))
        locator.cloud.follow(p.id, on)
    }

    fun block() = launchSafe {
        val p = state.value.profile ?: return@launchSafe
        locator.cloud.block(p.id)
        say("Blocked @${p.handle}. You won't see each other's posts.")
    }
}

@Composable
fun ProfileScreen(handle: String, onBack: () -> Unit, onOpenPost: (FeedItem) -> Unit, onOpenCase: (String) -> Unit, onEdit: () -> Unit) {
    val locator = LocalLocator.current
    val vm: ProfileViewModel = viewModel(key = "profile-$handle") { ProfileViewModel(locator, handle) }
    Messages(vm)
    val me by locator.session.user.collectAsState()
    val s by vm.state.collectAsState()
    val context = LocalContext.current
    var menu by remember { mutableStateOf(false) }
    LaunchedEffect(handle) { vm.load() }
    val isMe = me?.handle == handle
    val actions = PostActions(onOpen = onOpenPost, onShare = { shareText(context, it) }, onCase = onOpenCase)

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text(s.profile?.name ?: "@$handle") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.Outlined.ArrowBack, contentDescription = "Back") } },
            actions = {
                if (!isMe && me != null && s.profile != null) {
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, contentDescription = "More") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text("Block @$handle") }, onClick = { menu = false; vm.block() })
                        }
                    }
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        LazyColumn(Modifier.fillMaxSize()) {
            val p = s.profile
            if (p != null) {
                item {
                    Box(Modifier.fillMaxWidth().height(96.dp).background(Brush.horizontalGradient(listOf(Nx.VioletSoft, Nx.Black))))
                    Column(Modifier.padding(horizontal = 16.dp).offset(y = (-28).dp)) {
                        Row(verticalAlignment = Alignment.Bottom) {
                            Avatar(p.name, p.id, size = 72.dp)
                            Spacer(Modifier.weight(1f))
                            when {
                                isMe -> PillButton("Edit profile", filled = false, onClick = onEdit)
                                me != null -> PillButton(if (p.followedByMe) "Following" else "Follow", filled = !p.followedByMe) { vm.follow() }
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(p.name, style = MaterialTheme.typography.headlineSmall)
                            if (p.verified) { Spacer(Modifier.width(6.dp)); VerifiedBadge(20.dp) }
                        }
                        Text("@${p.handle}", color = Nx.Muted)
                        if (p.entity != null) {
                            Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Tag("VERIFIED ORGANISATION", Nx.Violet, Nx.VioletSoft)
                                Tag(pretty(p.entity.industry))
                            }
                            Text(p.entity.name, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 2.dp))
                        }
                        if (p.role == "ADMIN") Tag("NEXA TEAM", Nx.Violet, Nx.VioletSoft, Modifier.padding(top = 6.dp))
                        if (p.bio.isNotBlank()) Text(p.bio, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = 8.dp))
                        p.createdAt?.let {
                            Text("Joined " + SimpleDateFormat("MMMM yyyy", Locale.getDefault()).format(Date(parseTime(it))), color = Nx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp))
                        }
                        Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                            Stat(p.stats.following, "Following")
                            Stat(p.stats.followers, "Followers")
                            Stat(p.stats.signals, "Reports")
                        }
                    }
                    Line()
                }
                items(s.posts, key = { it.id }) { PostCard(it, actions) }
                if (!s.loading && s.posts.isEmpty()) item { EmptyState("No posts yet", if (isMe) "Your posts will show up here." else "When @${p.handle} posts, it'll show up here.") }
            }
            if (s.loading) item { LoadingRow() }
            if (s.failed) item { EmptyState("Couldn't load profile", "You may be offline.", action = "Retry") { vm.load() } }
        }
    }
}

@Composable
private fun Stat(n: Int, label: String) {
    Row {
        Text(n.toString(), style = MaterialTheme.typography.titleSmall)
        Spacer(Modifier.width(4.dp))
        Text(label, color = Nx.Muted, style = MaterialTheme.typography.bodyMedium)
    }
}

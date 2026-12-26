package com.nexa.app.presentation.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.data.remote.OfflineException
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.LocalSnack
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Avatar
import com.nexa.app.presentation.components.Banner
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.FeedItem
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.NexaMark
import com.nexa.app.presentation.components.NxIcons
import com.nexa.app.presentation.components.Origin
import com.nexa.app.presentation.components.PostActions
import com.nexa.app.presentation.components.PostCard
import com.nexa.app.presentation.components.SignalSheet
import com.nexa.app.presentation.components.relativeTime
import com.nexa.app.presentation.components.toItem
import com.nexa.app.presentation.isMine
import com.nexa.app.presentation.shareText
import com.nexa.app.presentation.submitSignal
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

enum class FeedTab(val key: String, val label: String) {
    FOR_YOU("for_you", "For you"),
    FOLLOWING("following", "Following"),
    NEARBY("mesh", "Nearby"),
    ISSUES("issues", "Issues"),
}

data class FeedState(
    val items: List<FeedItem> = emptyList(),
    val cursor: String? = null,
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val offline: Boolean = false,
    val cachedAt: Long? = null,
)

class HomeViewModel(private val locator: ServiceLocator) : NxViewModel() {
    private val states = FeedTab.entries.associateWith { MutableStateFlow(FeedState()) }
    fun state(tab: FeedTab): StateFlow<FeedState> = states.getValue(tab)

    /** Posts held on this phone: own posts (incl. queued) and posts received over the mesh. */
    val local: StateFlow<List<FeedItem>> = combine(locator.repository.observeLocalFeed(), locator.session.user) { list, user ->
        list.map { it.toItem(user?.handle) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun refresh(tab: FeedTab) = load(tab, reset = true)

    fun loadMore(tab: FeedTab) {
        val s = states.getValue(tab).value
        if (s.loading || s.cursor == null) return
        load(tab, reset = false)
    }

    private fun load(tab: FeedTab, reset: Boolean) {
        val flow = states.getValue(tab)
        if (flow.value.loading) return
        if (tab == FeedTab.FOLLOWING && !locator.session.isSignedIn) {
            flow.value = FeedState(loaded = true)
            return
        }
        flow.value = flow.value.copy(loading = true)
        launchSafe({ e -> flow.value = flow.value.copy(loading = false, loaded = true, offline = e is OfflineException) }) {
            val page = locator.cloud.feed(tab.key, if (reset) null else flow.value.cursor)
            val items = page.value.items.map { it.toItem() }
            flow.value = FeedState(
                items = if (reset) items else (flow.value.items + items).distinctBy { it.id },
                cursor = page.value.nextCursor,
                loaded = true,
                offline = page.fromCache,
                cachedAt = page.cachedAt,
            )
        }
    }

    fun toggleLike(item: FeedItem) = mutate(item) { it.copy(liked = !it.liked, likes = it.likes + if (it.liked) -1 else 1) }.also {
        launchSafe { locator.cloud.toggle(item.id, "like", !item.liked) }
    }

    fun toggleBookmark(item: FeedItem) = mutate(item) { it.copy(bookmarked = !it.bookmarked) }.also {
        launchSafe { locator.cloud.toggle(item.id, "bookmark", !item.bookmarked) }
    }

    private fun mutate(item: FeedItem, f: (FeedItem) -> FeedItem) {
        states.values.forEach { flow -> flow.value = flow.value.copy(items = flow.value.items.map { if (it.id == item.id) f(it) else it }) }
    }

    fun report(draft: com.nexa.app.presentation.components.SignalDraft) = launchSafe { say(locator.submitSignal(draft)) }

    fun syncNow() {
        locator.requestSync()
        refresh(FeedTab.FOR_YOU)
    }
}

@Composable
fun HomeScreen(
    onOpenPost: (FeedItem) -> Unit,
    onOpenProfile: (String) -> Unit,
    onOpenCase: (String) -> Unit,
    onReply: (FeedItem) -> Unit,
    onOpenSettings: () -> Unit,
    onOpenMesh: () -> Unit,
) {
    val locator = LocalLocator.current
    val vm: HomeViewModel = viewModel { HomeViewModel(locator) }
    Messages(vm)
    val context = LocalContext.current
    val snack = LocalSnack.current
    val user by locator.session.user.collectAsState()
    val demoData by locator.session.demoData.collectAsState()
    val online by locator.online.collectAsState()
    val pending by locator.repository.observePendingUploads().collectAsState(initial = 0)
    val peers by locator.nearbyManager.peers.collectAsState()
    val local by vm.local.collectAsState()
    var tab by remember { mutableStateOf(FeedTab.FOR_YOU) }
    val state by vm.state(tab).collectAsState()
    var signalFor by remember { mutableStateOf<FeedItem?>(null) }
    val listState = rememberLazyListState()

    LaunchedEffect(tab) { if (!state.loaded) vm.refresh(tab) }
    val nearEnd by remember { derivedStateOf { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= listState.layoutInfo.totalItemsCount - 4 } ?: false } }
    LaunchedEffect(nearEnd, tab) { if (nearEnd) vm.loadMore(tab) }

    val actions = PostActions(
        onOpen = onOpenPost,
        onAuthor = { if (it.origin == Origin.CLOUD && !it.unclaimed) onOpenProfile(it.handle) },
        onLike = { if (user == null) snack("Sign in to like posts") else vm.toggleLike(it) },
        onBookmark = { if (user == null) snack("Sign in to bookmark") else vm.toggleBookmark(it) },
        onReply = { if (user == null) snack("Sign in to reply") else onReply(it) },
        onShare = { shareText(context, it) },
        onSignal = { signalFor = it },
        onCase = onOpenCase,
    )

    // What each tab shows. Nearby is 100% local: it works with no Internet at all.
    val rows: List<FeedItem> = when (tab) {
        FeedTab.NEARBY -> local
        // Anything on this phone the cloud doesn't have yet (own posts and posts received over the mesh).
        FeedTab.FOR_YOU -> local.filter { it.syncState != "SYNCED" } + state.items
        FeedTab.ISSUES -> local.filter { it.signalSuggested && it.syncState != "SYNCED" } + state.items
        FeedTab.FOLLOWING -> state.items
    }

    Column(Modifier.fillMaxSize()) {
        CenterAlignedTopAppBar(
            title = { NexaMark(30.dp) },
            navigationIcon = {
                Box(Modifier.padding(start = 12.dp).clickable { user?.let { onOpenProfile(it.handle) } ?: onOpenSettings() }) {
                    Avatar(user?.name ?: "Offline", user?.id ?: "offline", size = 32.dp, mesh = user == null)
                }
            },
            actions = {
                IconButton(onClick = onOpenMesh) { Icon(NxIcons.Mesh, contentDescription = "Mesh network", tint = if (peers.isNotEmpty()) Nx.Violet else Nx.Text) }
                IconButton(onClick = onOpenSettings) { Icon(Icons.Outlined.Settings, contentDescription = "Settings") }
            },
            colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = Nx.Black),
        )
        TabRow(
            selectedTabIndex = tab.ordinal,
            containerColor = Nx.Black,
            contentColor = Nx.Text,
            indicator = { positions ->
                TabRowDefaults.Indicator(Modifier.tabIndicatorOffset(positions[tab.ordinal]), color = Nx.Violet, height = 3.dp)
            },
            divider = { com.nexa.app.presentation.components.Line() },
        ) {
            FeedTab.entries.forEach { t ->
                Tab(selected = t == tab, onClick = { tab = t }, text = {
                    Text(t.label, fontWeight = if (t == tab) FontWeight.Bold else FontWeight.Medium, color = if (t == tab) Nx.Text else Nx.Muted)
                })
            }
        }
        when {
            demoData -> Banner("Sample data on this phone — no server needed. Post, report and use the mesh as usual.", Nx.Violet, "Settings", onOpenSettings)
            !online && pending > 0 -> Banner("Offline · $pending post${if (pending == 1) "" else "s"} waiting to upload. Nearby phones still receive them.", Nx.Warn)
            !online -> Banner("Offline · showing what's on this phone and nearby", Nx.Warn)
            user == null && pending > 0 -> Banner("$pending post${if (pending == 1) "" else "s"} saved on this phone. Sign in to upload.", Nx.Info, "Sign in", onOpenSettings)
            pending > 0 -> Banner("Uploading $pending queued post${if (pending == 1) "" else "s"}…", Nx.Info, "Sync", vm::syncNow)
            state.offline && tab != FeedTab.NEARBY -> Banner("Showing saved copy from ${relativeTime(state.cachedAt ?: 0)} ago", Nx.Muted, "Retry") { vm.refresh(tab) }
        }
        LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
            if (tab == FeedTab.NEARBY) {
                item {
                    Banner(
                        if (peers.isEmpty()) "No phones connected right now. Posts you write are stored and passed on when someone comes in range."
                        else "${peers.size} phone${if (peers.size == 1) "" else "s"} in range · posts travel phone-to-phone (REAL Bluetooth / Wi-Fi Direct)",
                        Nx.Violet, "Details", onOpenMesh,
                    )
                }
            }
            items(rows, key = { it.origin.name + it.id }) { PostCard(it, actions) }
            if (tab != FeedTab.NEARBY && state.loading) item { LoadingRow() }
            if (rows.isEmpty() && (state.loaded || tab == FeedTab.NEARBY) && !state.loading) {
                item {
                    when (tab) {
                        FeedTab.NEARBY -> EmptyState("Nothing nearby yet", "When phones running NEXA meet, their posts appear here — no Internet needed.", NxIcons.Mesh)
                        FeedTab.FOLLOWING -> if (user == null) EmptyState("Sign in to follow people", "Following is part of the cloud layer.", action = "Sign in", onAction = onOpenSettings)
                        else EmptyState("Your timeline is quiet", "Follow people and organisations to see them here.")
                        else -> if (state.offline || !online) EmptyState("You're offline", "Open Nearby to see posts from phones around you.", Icons.Outlined.Refresh, "Retry") { vm.refresh(tab) }
                        else EmptyState("Nothing here yet", "Be the first to post.")
                    }
                }
            }
        }
    }

    signalFor?.let { item ->
        SignalSheet(item, ownPost = locator.isMine(item), onDismiss = { signalFor = null }) { draft ->
            signalFor = null
            vm.report(draft)
        }
    }
}

